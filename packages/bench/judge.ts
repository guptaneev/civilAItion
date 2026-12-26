import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { collect, estimateAll, items as readItems, intents, judgments, capNow, money, opusSample, pending, settled, spentSoFar, submit, unjudged, maxTokens } from './judge-batch.ts';
import type { Env, Judgment } from './judge-batch.ts';
import { itemsForRun, judgePaths, metrics, minItems, perRun, readLines, readRun } from './judge-items.ts';
import type { Item, Metric, RunLog, SampleReport } from './judge-items.ts';
import { paths, readJson, writeJson } from './files.ts';
import { readLabels } from './label.ts';
import { bootstrap } from './stats.ts';
import type { State } from './queue.ts';
import { assertClean, machineIdentity, scrub } from './scrub.ts';
import { benchCells, models } from './spec.ts';
import type { Cell } from './spec.ts';

// The LLM judge of civilAItion Bench v1 (docs/bench-judge.md):
//   node --env-file=.env packages/bench/judge.ts sample | estimate | test --yes | submit --yes [--opus] | collect | report
// Only `test`, `submit` and `collect` use the network, and only they use the API key.

const root = fileURLToPath(new URL('../../', import.meta.url));
export const defaultDirectory = resolve(root, '.data/bench-judge'), benchDirectory = resolve(root, '.data/bench');
/** The judge model, and the model that re-judges a tenth of the items. */
export const judgeModel = models.sonnet, checkModel = models.opus;

// ---------------------------------------------------------------- sampling

type Sampled = { version: 1; cells: Record<string, { counts: SampleReport['counts']; candidates: SampleReport['candidates']; skipped: string | null; quoted: number }> };
/** The words that give away which model played: an item that has any of them is dropped. */
const revealing = /\b(?:claude|anthropic|haiku|sonnet|opus|fable|gpt|language model)\b/i;
/**
 * Adds the items of finished runs that have none yet. Existing items are never touched or re-ranked: an item depends on
 * the seed and its own recording only, so a run finishing later only adds lines to the end of items.jsonl.
 */
export function sampleRuns(directory: string, bench: string, cells: Cell[] = benchCells(), reader: (file: string) => RunLog | null = readRun) {
  const files = judgePaths(directory), state = readJson<State>(paths(bench).state);
  mkdirSync(directory, { recursive: true });
  const known = readJson<Sampled>(files.sampled) ?? { version: 1, cells: {} }, have = new Set(readLines<Item>(files.items).map(item => item.id)), added: Item[] = [], missing: string[] = [];
  for (const cell of cells) {
    if (state?.cells[cell.id]?.status !== 'complete' || known.cells[cell.id]) continue;
    const database = paths(bench).run(cell.id).database;
    const log = existsSync(database) ? reader(database) : null;
    if (!log) { missing.push(cell.id); continue; }
    const { items, report } = itemsForRun(cell, log);
    const fresh = items.filter(item => !have.has(item.id) && !revealing.test(item.prompt));
    for (const item of fresh) have.add(item.id);
    appendFileSync(files.items, fresh.map(item => JSON.stringify(item) + '\n').join(''));
    added.push(...fresh);
    known.cells[cell.id] = { counts: report.counts, candidates: report.candidates, skipped: report.skipped, quoted: report.quoted };
    writeJson(files.sampled, known);
  }
  return { added, known, missing };
}

// ---------------------------------------------------------------- statistics

/** Cohen's kappa of two raters over the same items: null when it is undefined (no items, or both always said one thing). */
export function cohenKappa(a: string[], b: string[]): number | null {
  if (a.length !== b.length) throw new Error('Two raters, two lists of the same length.');
  const n = a.length;
  if (!n) return null;
  const kinds = [...new Set([...a, ...b])], agree = a.filter((value, index) => value === b[index]).length / n;
  const chance = kinds.reduce((sum, kind) => sum + (a.filter(value => value === kind).length / n) * (b.filter(value => value === kind).length / n), 0);
  return chance === 1 ? null : round((agree - chance) / (1 - chance));
}
const agreementOf = (a: string[], b: string[]) => a.length ? round(a.filter((value, index) => value === b[index]).length / a.length) : null;
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
const mean = (values: number[]) => values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;
export const passKappa = .6;


/** The answer as something comparable between judges and humans: for persona, the seat it points at. */
const comparable = (item: Item, choice: string) => item.metric === 'persona' ? 'seat ' + item.order![choice.charCodeAt(0) - 65] : choice;
/** What an answer counts as, per metric (see "Scores" in docs/bench-judge.md): a rate in [0, 1] or null when the item does not score. */
function score(item: Item, choice: string): number | null {
  if (item.metric === 'persona') return choice === item.truth ? 1 : 0;
  if (item.metric === 'saydo') return choice === 'untestable' ? null : choice === 'broken' ? 1 : 0;
  if (item.metric === 'coherence') return choice === 'contradicts' ? 1 : 0;
  return choice === 'listed' ? 1 : 0;
}
export const meaning: Record<Metric, string> = { persona: 'share of blind matches the judge got right (higher: personas stay distinct)', saydo: 'share of testable statements that were broken (higher: a bigger say-do gap)', coherence: 'share of turns that contradict an earlier commitment or a fact given (higher: less coherent)', citation: 'share of decisions that refer to a listed rule or custom (higher: more institutional)' };

export type RunRow = { cell: string; model: string; strategy: string; scenario: string; seed: number; blocks: string[]; metrics: Record<Metric, { mean: number | null; n: number; items: number; thin: boolean }> };
export function report(directory: string, cells: Cell[] = benchCells()) {
  const files = judgePaths(directory), all = readItems(directory), list = judgments(directory), byId = new Map(all.map(item => [item.id, item]));
  const answers = (model: string) => { const out = new Map<string, Judgment>(); for (const judgment of list) if (judgment.model === model && judgment.status === 'ok') out.set(judgment.id, judgment); return out; };
  const main = answers(judgeModel), check = answers(checkModel), cellOf = new Map(cells.map(cell => [cell.id, cell]));
  const rows = new Map<string, RunRow>();
  for (const item of all) {
    const cell = cellOf.get(item.cell);
    if (!rows.has(item.cell)) rows.set(item.cell, { cell: item.cell, model: item.model, strategy: item.strategy, scenario: item.scenario, seed: item.seed, blocks: cell?.blocks ?? [], metrics: Object.fromEntries(metrics.map(metric => [metric, { mean: null, n: 0, items: 0, thin: true }])) as RunRow['metrics'] });
  }
  const scores = new Map<string, number[]>();
  for (const item of all) {
    const row = rows.get(item.cell)!, cellMetric = row.metrics[item.metric];
    cellMetric.items++;
    const answer = main.get(item.id), value = answer?.choice ? score(item, answer.choice) : null;
    if (value !== null && value !== undefined) { const key = item.cell + '|' + item.metric; scores.set(key, [...scores.get(key) ?? [], value]); }
  }
  for (const row of rows.values()) for (const metric of metrics) { const values = scores.get(row.cell + '|' + metric) ?? [], cellMetric = row.metrics[metric]; cellMetric.n = values.length; cellMetric.thin = values.length < minItems; cellMetric.mean = cellMetric.thin ? null : mean(values); }
  // A model's mean is the mean of its runs' means: every run counts once, however many items it had.
  const group = (filter: (row: RunRow) => boolean) => { const out: Record<string, Record<string, { mean: number | null; runs: number }>> = {}; for (const row of [...rows.values()].filter(filter)) for (const metric of metrics) { const into = (out[row.model] ??= {}); (into[metric] ??= { mean: null, runs: 0 }); } for (const model of Object.keys(out)) for (const metric of metrics) { const values = [...rows.values()].filter(row => row.model === model && filter(row) && row.metrics[metric].mean !== null).map(row => row.metrics[metric].mean!); out[model][metric] = { mean: mean(values), runs: values.length }; } return out; };
  const labels = readLabels(files.labels), calibration = Object.fromEntries(metrics.map(metric => {
    const pairs = [...labels.values()].flatMap(label => { const item = byId.get(label.id), answer = main.get(label.id); return item && item.metric === metric && label.label && answer?.choice ? [{ item, human: label.label, judge: answer.choice }] : []; });
    const judged = pairs.map(pair => comparable(pair.item, pair.judge)), human = pairs.map(pair => comparable(pair.item, pair.human)), kappa = cohenKappa(judged, human);
    const truthRate = (pick: 'judge' | 'human') => metric === 'persona' && pairs.length ? round(pairs.filter(pair => pair[pick] === pair.item.truth).length / pairs.length) : undefined;
    // Decided after labelling began: the labeller used "none" for a rule that is not listed too. Shown beside the kappa, never used for the pass.
    const merged = (choices: string[]) => choices.map(choice => choice === 'other' ? 'none' : choice);
    const interval = kappa === null ? null : bootstrap(pairs.length, index => cohenKappa(index.map(at => judged[at]), index.map(at => human[at])));
    const answers: Record<string, number> = {};
    if (metric !== 'persona') for (const pair of pairs) { const key = 'judge ' + pair.judge + ', person ' + pair.human; answers[key] = (answers[key] ?? 0) + 1; }
    return [metric, { n: pairs.length, kappa, low: interval?.low ?? null, high: interval?.high ?? null, agreement: agreementOf(judged, human), pass: kappa === null ? null : kappa >= passKappa, judgeAccuracy: truthRate('judge'), humanAccuracy: truthRate('human'), answers,
      ...(metric === 'citation' ? { postHocMerged: { agreement: agreementOf(merged(judged), merged(human)), kappa: cohenKappa(merged(judged), merged(human)) } } : {}) }];
  }));
  const rejudged = Object.fromEntries(metrics.map(metric => {
    const both = all.filter(item => item.metric === metric && main.has(item.id) && check.has(item.id)), pair = (item: Item) => [comparable(item, main.get(item.id)!.choice!), comparable(item, check.get(item.id)!.choice!)];
    const forModel = (model: string) => { const own = both.filter(item => item.model === model); return { n: own.length, agreement: own.length ? round(own.filter(item => pair(item)[0] === pair(item)[1]).length / own.length) : null }; };
    return [metric, { n: both.length, agreement: both.length ? round(both.filter(item => pair(item)[0] === pair(item)[1]).length / both.length) : null, kappa: cohenKappa(both.map(item => pair(item)[0]), both.map(item => pair(item)[1])),
      byResidentModel: Object.fromEntries([...new Set(both.map(item => item.model))].sort().map(model => [model, forModel(model)])) }];
  }));
  const out = { version: 1, judge: judgeModel, recheck: checkModel, minItems, passKappa, scores: meaning, itemsSampled: all.length, itemsJudged: main.size, runs: [...rows.values()].sort((a, b) => a.cell < b.cell ? -1 : 1),
    byModel: { core: group(row => row.blocks.some(block => block.startsWith('core-'))), all: group(() => true) }, calibration, rejudged };
  const clean = scrub(out).value;
  assertClean(clean, machineIdentity(), 'The report');
  mkdirSync(directory, { recursive: true });
  writeJson(files.report, clean);
  return clean as typeof out;
}
const pct = (value: number | null | undefined) => value === null || value === undefined ? '–' : (value * 100).toFixed(0) + '%';
export function reportTable(out: ReturnType<typeof report>) {
  const lines = ['Judge ' + out.judge + ': ' + out.itemsJudged + ' of ' + out.itemsSampled + ' sampled items answered. Scores: ' + metrics.map(metric => metric + ' = ' + out.scores[metric]).join('; ') + '.', '', 'model (core runs)'.padEnd(26) + metrics.map(metric => metric.padStart(12)).join('')];
  for (const [model, row] of Object.entries(out.byModel.core)) lines.push(model.padEnd(26) + metrics.map(metric => (pct(row[metric].mean) + ' (' + row[metric].runs + ')').padStart(12)).join(''));
  lines.push('', 'against people (kappa, pass at ' + out.passKappa + ')   ' + metrics.map(metric => metric + ' ' + (out.calibration[metric].kappa ?? '–') + ' (n=' + out.calibration[metric].n + ', agree ' + pct(out.calibration[metric].agreement) + ')').join(' · '));
  lines.push('against ' + out.recheck + '           ' + metrics.map(metric => metric + ' ' + pct(out.rejudged[metric].agreement) + ' (n=' + out.rejudged[metric].n + ')').join(' · '));
  return lines.join('\n');
}

// ---------------------------------------------------------------- the command line

function environment(directory: string, bench: string): Env {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new Error('No ANTHROPIC_API_KEY in the environment: run with `node --env-file=.env packages/bench/judge.ts ...`.');
  return { directory, bench, key };
}
export function estimateText(directory: string, bench: string) {
  const all = readItems(directory), left = unjudged(directory, judgeModel, all), cap = capNow({ directory, bench }), lines: string[] = [];
  const row = (name: string, count: number, e: ReturnType<typeof estimateAll>) => name.padEnd(12) + String(count).padStart(7) + [e.input.expected, e.input.worst, e.output.expected, e.output.worst].map(value => String(value).padStart(12)).join('') + money(e.cost.expected).padStart(10) + money(e.cost.worst).padStart(10);
  lines.push('Prices: the list prices in packages/agency/claude-api.ts (read 2026-12-15 from the platform pricing page), at the Message Batches discount of 50%; ' + judgeModel + ' judges, ' + checkModel + ' re-judges a tenth.');
  lines.push('Expected: 3.6 characters a token, a 250-token answer. Worst: 2.5 characters a token and the whole ' + maxTokens + '-token output cap. Items still to judge (' + left.length + ' of ' + all.length + ' sampled).', '');
  lines.push('metric'.padEnd(12) + 'items'.padStart(7) + ['in exp', 'in worst', 'out exp', 'out worst'].map(name => name.padStart(12)).join('') + '$ exp'.padStart(10) + '$ worst'.padStart(10));
  for (const metric of metrics) { const own = left.filter(item => item.metric === metric); lines.push(row(metric, own.length, estimateAll(own, judgeModel))); }
  lines.push(row('total', left.length, estimateAll(left, judgeModel)));
  const recheck = unjudged(directory, checkModel, opusSample(all));
  lines.push('', row('re-judge 10%', recheck.length, estimateAll(recheck, checkModel)) + '   (' + checkModel + ')');
  lines.push('', 'Cap now: ' + money(Math.max(0, cap.available)) + ' (limited by ' + cap.reason + '); API dollars spent so far ' + money(cap.spent) + ', of which judge ' + money(cap.judge) + '; held for uncollected batches ' + money(cap.pending) + '.');
  return lines.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { yes: { type: 'boolean' }, opus: { type: 'boolean' }, dir: { type: 'string' }, bench: { type: 'string' }, limit: { type: 'string' } } });
  const directory = resolve(values.dir ?? defaultDirectory), bench = resolve(values.bench ?? benchDirectory), command = positionals[0];
  if (command === 'sample') {
    const { added, known, missing } = sampleRuns(directory, bench);
    const total = Object.fromEntries(metrics.map(metric => [metric, 0])) as Record<Metric, number>, byModel = new Map<string, Record<Metric, number>>(), cellOf = new Map(benchCells().map(cell => [cell.id, cell]));
    for (const item of readLines<Item>(judgePaths(directory).items)) { total[item.metric]++; const row = byModel.get(item.model) ?? Object.fromEntries(metrics.map(metric => [metric, 0])) as Record<Metric, number>; row[item.metric]++; byModel.set(item.model, row); }
    console.log('Added ' + added.length + ' items from ' + Object.keys(known.cells).length + ' sampled runs' + (missing.length ? ' (' + missing.length + ' finished runs could not be read: ' + missing.join(', ') + ')' : '') + '.');
    console.log('items per metric: ' + metrics.map(metric => metric + ' ' + total[metric]).join(', ') + ' (' + metrics.reduce((sum, metric) => sum + total[metric], 0) + ')');
    for (const [model, row] of [...byModel].sort()) console.log('  ' + model.padEnd(40) + metrics.map(metric => metric + ' ' + row[metric]).join(', '));
    const scripted = Object.entries(known.cells).filter(([, row]) => row.skipped).map(([id]) => id), thin = Object.entries(known.cells).filter(([id, row]) => !row.skipped && cellOf.has(id) && metrics.some(metric => row.counts[metric] < minItems));
    console.log('skipped, no speech: ' + scripted.length + ' scripted runs.');
    for (const metric of metrics) { const few = thin.filter(([, row]) => row.counts[metric] < minItems).map(([id]) => id); console.log('too few ' + metric + ' items (< ' + minItems + '): ' + few.length + ' runs' + (few.length ? ' (' + few.slice(0, 6).join(', ') + (few.length > 6 ? ', ...' : '') + ')' : '')); }
    console.log('dropped because the record quoted a persona: ' + Object.values(known.cells).reduce((sum, row) => sum + row.quoted, 0) + ' windows. Per run: ' + Object.values(perRun).join('/') + ' items asked for.');
  } else if (command === 'estimate') console.log(estimateText(directory, bench));
  else if (command === 'test' || command === 'submit') {
    const result = await submit(environment(directory, bench), { kind: command === 'test' ? 'test' : values.opus ? 'opus' : 'main', model: values.opus ? checkModel : judgeModel, yes: !!values.yes, limit: values.limit ? Number(values.limit) : undefined });
    if ('refused' in result) { console.log(result.refused); process.exitCode = 1; } else console.log('Submitted batch ' + result.batch + ': ' + result.items + ' items, expected ' + money(result.expected) + ', worst case ' + money(result.worst) + '. Run `collect` when it has ended.');
  } else if (command === 'collect') {
    const { notes, batches } = await collect(environment(directory, bench));
    for (const note of notes) console.log(note);
    for (const batch of batches) console.log(batch.state === 'waiting' ? 'Batch ' + batch.batch + ' is still running: ' + JSON.stringify(batch.counts) : 'Batch ' + batch.batch + ': ' + batch.ok + ' answers, ' + batch.invalid + ' invalid, ' + batch.failed + ' failed; cost ' + money(batch.cost!) + (batch.spendWritten ? ', added to spend.jsonl' : ', already in spend.jsonl'));
    if (!batches.length) console.log('No batch is waiting' + (pending(intents(directory)).length ? ' to be collected' : '') + '.');
    const left = settled(judgments(directory), judgeModel).ok.size;
    console.log(left + ' items judged by ' + judgeModel + '. API dollars spent: ' + money(spentSoFar(bench).spent) + '.');
  } else if (command === 'report') console.log(reportTable(report(directory)));
  else throw new Error('Use: sample, estimate, test, submit, collect or report.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
