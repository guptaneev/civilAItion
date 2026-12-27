import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ClaudePlan } from '../agency/claude-plan.ts';
import { paths, readJson, writeJson } from './files.ts';
import { cohenKappa, passKappa } from './judge.ts';
import { hash, judgePaths, minItems, readLines } from './judge-items.ts';
import type { Item } from './judge-items.ts';
import { answersOf, atOnce, refuseKey, runPlan, runText } from './judge-plan.ts';
import type { Job, JudgmentV2 } from './judge-plan.ts';
import { chosen, itemsV2, metricsV2, oldItemsV2, pathsV2, readRunV2, seedV2, weightedRate } from './judge-v2-items.ts';
import type { ItemV2, MetricV2, RunLogV2, Wording } from './judge-v2-items.ts';
import { readLabels } from './label.ts';
import type { Label } from './label.ts';
import type { State } from './queue.ts';
import { assertClean, machineIdentity, scrub } from './scrub.ts';
import { benchCells, models } from './spec.ts';
import type { Cell } from './spec.ts';
import { bootstrap, round } from './stats.ts';

// The second round of the judge (docs/bench-judge.md), on the Claude plan and never on the API:
//   node packages/bench/judge-v2.ts sample | test | tune | gate | freeze | report [--runs] | judge
// `sample` and `report` ask no model. The order is the rule: wordings are tried on the old labelled items, two judges must agree
// on fresh ones, the judge's answers to the label set are frozen, and only then does a person label (label.ts --v2).

const root = fileURLToPath(new URL('../../', import.meta.url));
export const directoryV2 = resolve(root, '.data/bench-judge-v2');
const oldDirectory = resolve(root, '.data/bench-judge'), benchDirectory = resolve(root, '.data/bench');
export const judgeModel = models.sonnet, checkModel = models.opus;
/** Fresh items a question's gate asks for (coherence more: its second answer is rare), and the fewest that count. */
export const gateSize: Record<MetricV2, number> = { saydo: 60, coherence: 90, citation: 60 }, minGate = 40;
/** The label set: distinct items, and items shown a second time. */
export const setSize = 108, repeats = 12, minLabels = 40;

// ---------------------------------------------------------------- sampling

type SampledV2 = { version: 2; cells: Record<string, { old: boolean; candidates: Record<MetricV2, { likely: number; rest: number }>; items: number }> };
/** Every run of the first round's labelled items is out of the gate and the label set, whole. */
export function sampleV2(directory: string, bench: string, old: string, cells: Cell[] = benchCells(), reader: (file: string) => RunLogV2 | null = readRunV2) {
  const files = pathsV2(directory), state = readJson<State>(paths(bench).state), known = readJson<SampledV2>(files.sampled) ?? { version: 2, cells: {} };
  mkdirSync(directory, { recursive: true });
  const labelled = new Set(readJson<{ ids: string[] }>(judgePaths(old).labelSet)?.ids ?? []), usedRuns = new Set(readLines<Item>(judgePaths(old).items).filter(item => labelled.has(item.id)).map(item => item.cell));
  let added = 0;
  for (const cell of cells) {
    if (known.cells[cell.id] || state?.cells[cell.id]?.status !== 'complete' || cell.agents.every(agent => agent.route === 'scripted')) continue;
    const file = paths(bench).run(cell.id).database, log = existsSync(file) ? reader(file) : null;
    if (!log) continue;
    const { items, candidates } = itemsV2(cell, log), isOld = usedRuns.has(cell.id);
    if (isOld) appendFileSync(files.tuning, oldItemsV2(cell, log, labelled).map(row => JSON.stringify(row) + '\n').join(''));
    appendFileSync(files.items, items.map(item => JSON.stringify(item) + '\n').join(''));
    known.cells[cell.id] = { old: isOld, candidates, items: items.length };
    writeJson(files.sampled, known);
    added += items.length;
  }
  return { added, known };
}
const spreadHash = (purpose: string, id: string) => hash(seedV2, purpose, id);
/** `count` items, dealt over the models and scenarios in turn, inside each over its runs in turn, in hash order. */
export function spread(items: ItemV2[], count: number, purpose: string): ItemV2[] {
  const by = <T,>(rows: T[], key: (row: T) => string) => { const out = new Map<string, T[]>(); for (const row of rows) out.set(key(row), [...out.get(key(row)) ?? [], row]); return [...out].sort(([a], [b]) => a < b ? -1 : 1).map(([, own]) => own); };
  const turns = <T,>(lanes: T[][]) => { const out: T[] = []; for (let at = 0; lanes.some(lane => at < lane.length); at++) for (const lane of lanes) if (at < lane.length) out.push(lane[at]); return out; };
  const order = (rows: ItemV2[]) => [...rows].sort((a, b) => spreadHash(purpose, a.id) < spreadHash(purpose, b.id) ? -1 : 1);
  const perModel = by(items, item => item.model).map(own => turns(by(own, item => item.scenario).map(lane => turns(by(lane, item => item.cell).map(order).sort((a, b) => spreadHash(purpose, a[0].cell) < spreadHash(purpose, b[0].cell) ? -1 : 1)))));
  return turns(perModel).slice(0, count);
}

// ---------------------------------------------------------------- agreement

export type Agreement = { n: number; agreement: number | null; kappa: number | null; low: number | null; high: number | null; answers: Record<string, number> };
/** How far two raters agree, with a bootstrap interval over the items. */
export function agreementV2(pairs: { a: string; b: string }[], names: [string, string]): Agreement {
  const a = pairs.map(pair => pair.a), b = pairs.map(pair => pair.b), kappa = cohenKappa(a, b), answers: Record<string, number> = {};
  for (const pair of pairs) { const key = names[0] + ' ' + pair.a + ', ' + names[1] + ' ' + pair.b; answers[key] = (answers[key] ?? 0) + 1; }
  const interval = kappa === null ? null : bootstrap(pairs.length, index => cohenKappa(index.map(at => a[at]), index.map(at => b[at])));
  return { n: pairs.length, agreement: pairs.length ? round(pairs.filter(pair => pair.a === pair.b).length / pairs.length) : null, kappa, low: round(interval?.low ?? null), high: round(interval?.high ?? null), answers };
}
type Sets = { version: 2; gate?: Record<MetricV2, string[]> };
type Gate = { version: 2; at: string; judges: [string, string]; bar: number; least: number; questions: Record<MetricV2, Agreement & { wording: Wording; asked: number; pass: boolean }> };
const between = (items: ItemV2[], answers: ReturnType<typeof answersOf>, wording: (metric: MetricV2) => Wording = metric => chosen[metric]) => items.flatMap(item => { const a = answers.get({ item, model: judgeModel, wording: wording(item.metric) }), b = answers.get({ item, model: checkModel, wording: wording(item.metric) }); return a && b ? [{ a: a.choice!, b: b.choice! }] : []; });

// ---------------------------------------------------------------- the label set

export type Slot = { id: string; item: string };
export type LabelSet = { version: 2; slots: Slot[] };
export type Frozen = { version: 2; at: string; judge: string; recheck: string; answers: Record<string, JudgmentV2>; rechecked: Record<string, JudgmentV2> };
/**
 * The order of the label set. The page asks in three rounds, each with a third of every question (label-view.ts), so the first showing of a
 * repeated item is dealt into a question's first third and the second into its last: at least a whole round lies between. Each showing
 * has an id of its own that says nothing about the item.
 */
export function slotsOf(items: ItemV2[], twice: number): Slot[] {
  const kinds = metricsV2.filter(metric => items.some(item => item.metric === metric)), slots: Slot[] = [];
  const order = (rows: Slot[]) => [...rows].sort((a, b) => a.id < b.id ? -1 : 1);
  kinds.forEach((metric, index) => {
    const own = items.filter(item => item.metric === metric).sort((a, b) => spreadHash('repeat', a.id) < spreadHash('repeat', b.id) ? -1 : 1), again = Math.floor(twice / kinds.length) + (index < twice % kinds.length ? 1 : 0);
    const slot = (item: ItemV2, showing: number): Slot => ({ id: 's' + spreadHash('slot ' + showing, item.id).slice(0, 15), item: item.id }), total = own.length + again, first = Math.ceil(total / 3), last = total - Math.ceil(total * 2 / 3);
    if (again > last || again > first) throw new Error('Too few items to keep the repeats apart.');
    const repeated = own.slice(0, again), once = own.slice(again);
    slots.push(...order([...repeated, ...once.slice(0, first - again)].map(item => slot(item, 1))), ...order(once.slice(first - again, total - last - again).map(item => slot(item, 1))), ...order([...repeated.map(item => slot(item, 2)), ...once.slice(total - last - again).map(item => slot(item, 1))]));
  });
  return slots;
}

// ---------------------------------------------------------------- the report

/** The share of the first round's persona matches the judge got right, against the answer key (guessing gives a quarter). Never scored. */
export function personaKey(old: string, model: string = judgeModel) {
  const key = new Map(readLines<Item>(judgePaths(old).items).filter(item => item.metric === 'persona').map(item => [item.id, item.truth]));
  const hits = readLines<{ id: string; model: string; status: string; choice?: string }>(judgePaths(old).judgments).filter(line => line.model === model && line.status === 'ok' && key.has(line.id)).map(line => line.choice === key.get(line.id) ? 1 : 0);
  const interval = bootstrap(hits.length, index => index.reduce((sum, at) => sum + hits[at], 0) / index.length);
  return { n: hits.length, right: round(interval.estimate), low: round(interval.low), high: round(interval.high), chance: .25 };
}
export function reportV2(directory: string, options: { runs?: boolean; old?: string } = {}) {
  const files = pathsV2(directory), gate = readJson<Gate>(files.gate), frozen = readJson<Frozen>(files.frozen), set = readJson<LabelSet>(files.labelSet), items = new Map(readLines<ItemV2>(files.items).map(item => [item.id, item])), labels = readLabels(files.labels);
  const labelOf = (slot: Slot) => (labels.get(slot.id) as Label | undefined)?.label, slots = set?.slots ?? [];
  const calibration = Object.fromEntries(metricsV2.map(metric => {
    const own = slots.filter(slot => items.get(slot.item)?.metric === metric), firsts = new Map<string, Slot>(), pairs: { a: string; b: string }[] = [], self: { a: string; b: string }[] = [];
    let given = 0;
    for (const slot of own) {
      const label = labelOf(slot), first = firsts.get(slot.item);
      if (label) given++;
      // The first showing is the label; the second only says how steady the labeller is.
      if (first) { const before = labelOf(first); if (before && label) self.push({ a: before, b: label }); continue; }
      firsts.set(slot.item, slot);
      const judged = frozen?.answers[slot.item]?.choice;
      if (label && judged) pairs.push({ a: judged, b: label });
    }
    const agreed = agreementV2(pairs, ['judge', 'person']), again = agreementV2(self, ['first', 'second']), passed = gate?.questions[metric].pass ?? null, enough = given >= minLabels;
    const status = passed === false ? 'cut: the two judges did not agree' : !own.length ? 'no label set' : !given ? 'not validated: no labels yet' : !enough ? 'not validated: ' + given + ' of at least ' + minLabels + ' labels' : agreed.kappa === null ? 'not validated: kappa is undefined, one answer was given throughout' : agreed.kappa >= passKappa ? 'validated' : 'not validated: kappa under ' + passKappa;
    // `kappa` is what the leaderboard reads, so it is there only when enough labels are; the running value has its own name.
    return [metric, { status, pass: status === 'validated', kappa: enough && passed ? agreed.kappa : null, kappaSoFar: agreed.kappa, low: agreed.low, high: agreed.high, n: agreed.n, labels: given, shown: own.length, agreement: agreed.agreement, answers: agreed.answers, self: { n: again.n, agreement: again.agreement },
      gate: gate ? { kappa: gate.questions[metric].kappa, low: gate.questions[metric].low, high: gate.questions[metric].high, n: gate.questions[metric].n, pass: gate.questions[metric].pass } : null, ...(metric === 'coherence' ? { note: 'Labelled on an enriched sample: likely conflicts were drawn more often. The rate is weighted back, the kappa is not.' } : {}) }];
  })) as Record<MetricV2, { status: string; pass: boolean; kappa: number | null; kappaSoFar: number | null; low: number | null; high: number | null; n: number; labels: number; shown: number; agreement: number | null; answers: Record<string, number>; self: { n: number; agreement: number | null }; gate: Pick<Agreement, 'kappa' | 'low' | 'high' | 'n'> & { pass: boolean } | null }>;
  const recheck = frozen ? agreementV2(Object.entries(frozen.rechecked).flatMap(([id, line]) => frozen.answers[id] ? [{ a: frozen.answers[id].choice!, b: line.choice! }] : []), ['judge', 'recheck']) : null;
  const out = scrub({ version: 2, judge: judgeModel, recheck: checkModel, passKappa, minLabels, calibration, rechecked: recheck && { n: recheck.n, agreement: recheck.agreement }, persona: options.old ? personaKey(options.old) : null, runs: options.runs ? runRates([...items.values()], answersOf(files.judgments)) : [] }).value;
  assertClean(out, machineIdentity(), 'The report');
  writeJson(files.report, out);
  return out;
}
/** Per run, each measure's rate over the run's candidates: the sample's weights undo the enrichment. The names and the thin mark are those the leaderboard reads. */
export function runRates(items: ItemV2[], answers: ReturnType<typeof answersOf>) {
  const counts: Record<MetricV2, (choice: string) => boolean | null> = { saydo: choice => choice === 'untestable' ? null : choice === 'broken', coherence: choice => choice === 'contradicts', citation: choice => choice === 'cites' };
  return [...new Set(items.map(item => item.cell))].sort().map(cell => { const own = items.filter(item => item.cell === cell), { model, strategy, scenario, seed } = own[0];
    return { cell, model, strategy, scenario, seed, metrics: Object.fromEntries(metricsV2.map(metric => {
      const asked = own.filter(item => item.metric === metric), judged = asked.flatMap(item => { const choice = answers.get({ item, model: judgeModel, wording: chosen[metric] })?.choice; return choice ? [{ weight: item.weight, yes: counts[metric](choice) }] : []; });
      // The weights belong to the whole draw: a run judged only in part (its gate or label items) has no rate yet.
      const rows = judged.flatMap(row => row.yes === null ? [] : [{ weight: row.weight, yes: row.yes }]), thin = rows.length < minItems || judged.length < asked.length * .9;
      return [metric, { mean: thin ? null : round(weightedRate(rows)), n: rows.length, thin }];
    })) as Record<MetricV2, { mean: number | null; n: number; thin: boolean }> }; });
}
const share = (value: number | null) => value === null ? '–' : Math.round(value * 100) + '%', two = (value: number | null) => value === null ? '–' : value.toFixed(2);
const interval = (row: Pick<Agreement, 'kappa' | 'low' | 'high'>) => two(row.kappa) + (row.low === null ? '' : ' (' + two(row.low) + ' to ' + two(row.high) + ')');
export function reportText(out: ReturnType<typeof reportV2>) {
  const lines = ['question    judge and judge          judge and person         same answer   labels   labeller with themself   status'];
  for (const metric of metricsV2) { const row = out.calibration[metric]; lines.push(metric.padEnd(12) + (row.gate ? interval(row.gate) : '–').padEnd(25) + interval({ kappa: row.kappaSoFar, low: row.low, high: row.high }).padEnd(25) + share(row.agreement).padEnd(14) + (row.labels + '/' + row.shown).padEnd(9) + (share(row.self.agreement) + ' of ' + row.self.n).padEnd(25) + row.status); }
  if (out.rechecked) lines.push('', out.recheck + ' gave the same answer on ' + share(out.rechecked.agreement) + ' of ' + out.rechecked.n + ' label-set items.');
  if (out.persona) lines.push('persona, against its answer key: ' + share(out.persona.right) + ' right (' + share(out.persona.low) + ' to ' + share(out.persona.high) + ') of ' + out.persona.n + '; guessing gives 25%. Never scored.');
  return lines.join('\n');
}

// ---------------------------------------------------------------- the command line

export async function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { dir: { type: 'string' }, bench: { type: 'string' }, old: { type: 'string' }, wording: { type: 'string' }, metric: { type: 'string' }, runs: { type: 'boolean' }, limit: { type: 'string' } } });
  refuseKey();
  const directory = resolve(values.dir ?? directoryV2), bench = resolve(values.bench ?? benchDirectory), old = resolve(values.old ?? oldDirectory), files = pathsV2(directory), command = positionals[0];
  const pool = () => { const known = readJson<SampledV2>(files.sampled); if (!known) throw new Error('No items yet: run `node packages/bench/judge-v2.ts sample` first.'); return { known, items: readLines<ItemV2>(files.items) }; };
  const ask = async (jobs: Job[]) => { const run = await runPlan({ directory, bench, jobs, provider: new ClaudePlan({ parallel: atOnce, log: files.plan }) }); console.log(runText(run)); if (run.stopped) process.exitCode = 1; return run; };
  const both = (items: ItemV2[], wording?: Wording): Job[] => items.flatMap(item => [judgeModel, checkModel].map(model => ({ item, model, wording: wording ?? chosen[item.metric] })));
  const tuning = () => readLines<{ old: string; item: ItemV2 }>(files.tuning);
  if (command === 'sample') {
    const { added, known } = sampleV2(directory, bench, old), { items } = pool();
    console.log('Added ' + added + ' items; ' + Object.keys(known.cells).length + ' runs, ' + Object.values(known.cells).filter(cell => !cell.old).length + ' of them fresh. Fresh items: ' + metricsV2.map(metric => metric + ' ' + items.filter(item => item.metric === metric && !known.cells[item.cell].old).length).join(', ') + '. Old labelled items for tuning: ' + metricsV2.map(metric => metric + ' ' + tuning().filter(row => row.item.metric === metric).length).join(', ') + '.');
  } else if (command === 'test') await ask(both(metricsV2.flatMap(metric => tuning().filter(row => row.item.metric === metric).slice(0, 1).map(row => row.item))).slice(0, 4));
  else if (command === 'tune') {
    const wording = values.wording as Wording | undefined, rows = tuning().filter(row => !values.metric || row.item.metric === values.metric);
    if (wording !== 'a' && wording !== 'b') throw new Error('Use: tune --wording a|b [--metric saydo|coherence|citation].');
    await ask(both(rows.map(row => row.item), wording));
    const answers = answersOf(files.judgments), labels = readLabels(judgePaths(old).labels), oldChoice = (metric: MetricV2, label: string) => metric === 'citation' ? label === 'listed' ? 'cites' : 'none' : label;
    for (const metric of metricsV2) {
      const own = rows.filter(row => row.item.metric === metric);
      if (!own.length) continue;
      const judges = agreementV2(between(own.map(row => row.item), answers, () => wording), ['sonnet', 'opus']);
      const person = agreementV2(own.flatMap(row => { const label = labels.get(row.old)?.label, judged = answers.get({ item: row.item, model: judgeModel, wording })?.choice; return label && judged ? [{ a: judged, b: oldChoice(metric, label) }] : []; }), ['sonnet', 'person']);
      console.log(metric + ' ' + wording + ': judge and judge ' + interval(judges) + ' n=' + judges.n + ' ' + JSON.stringify(judges.answers) + '\n  with the old labels (decides nothing) ' + interval(person) + ' n=' + person.n);
    }
  } else if (command === 'gate') {
    const { known, items } = pool(), sets = readJson<Sets>(files.sets) ?? { version: 2 as const };
    if (!sets.gate) { sets.gate = Object.fromEntries(metricsV2.map(metric => [metric, spread(items.filter(item => item.metric === metric && !known.cells[item.cell].old), gateSize[metric], 'gate').map(item => item.id)])) as Record<MetricV2, string[]>; writeJson(files.sets, sets); }
    const byId = new Map(items.map(item => [item.id, item])), own = Object.fromEntries(metricsV2.map(metric => [metric, sets.gate![metric].map(id => byId.get(id)!)])) as Record<MetricV2, ItemV2[]>;
    const run = await ask(both(metricsV2.flatMap(metric => own[metric])));
    if (run.stopped) return;
    const answers = answersOf(files.judgments), gate: Gate = { version: 2, at: new Date().toISOString(), judges: [judgeModel, checkModel], bar: passKappa, least: minGate, questions: Object.fromEntries(metricsV2.map(metric => { const row = agreementV2(between(own[metric], answers), ['sonnet', 'opus']); return [metric, { ...row, wording: chosen[metric], asked: own[metric].length, pass: row.n >= minGate && row.kappa !== null && row.kappa >= passKappa }]; })) as Gate['questions'] };
    writeJson(files.gate, gate);
    for (const metric of metricsV2) { const row = gate.questions[metric]; console.log(metric + ': ' + (row.pass ? 'passed' : 'cut') + ', kappa ' + interval(row) + ', n=' + row.n + ' of ' + row.asked + ', same answer ' + share(row.agreement) + ' ' + JSON.stringify(row.answers)); }
  } else if (command === 'freeze') {
    const gate = readJson<Gate>(files.gate), sets = readJson<Sets>(files.sets), { known, items } = pool();
    if (!gate || !sets?.gate) throw new Error('Run the gate first.');
    if (existsSync(files.labelSet)) throw new Error('The label set is already frozen: ' + files.labelSet);
    const kept = metricsV2.filter(metric => gate.questions[metric].pass);
    if (!kept.length) { console.log('Every question was cut: there is nothing to label, and no label set was made.'); return; }
    const used = new Set(Object.values(sets.gate).flat()), size = (index: number) => Math.floor(setSize / kept.length) + (index < setSize % kept.length ? 1 : 0);
    // A few more are judged than are shown, so an item the judge could not answer in form is replaced by the next one.
    const drawnItems = kept.map((metric, index) => ({ size: size(index), items: spread(items.filter(item => item.metric === metric && !known.cells[item.cell].old && !used.has(item.id)), size(index) + 4, 'labels') }));
    if ((await ask(drawnItems.flatMap(row => row.items.map(item => ({ item, model: judgeModel, wording: chosen[item.metric] }))))).stopped) return;
    const settled = answersOf(files.judgments), final = drawnItems.flatMap(row => row.items.filter(item => settled.get({ item, model: judgeModel, wording: chosen[item.metric] })).slice(0, row.size));
    const tenth = kept.flatMap((metric, index) => [...final].filter(item => item.metric === metric).sort((a, b) => spreadHash('recheck', a.id) < spreadHash('recheck', b.id) ? -1 : 1).slice(0, Math.ceil((setSize / 10 - index) / kept.length)));
    if ((await ask(tenth.map(item => ({ item, model: checkModel, wording: chosen[item.metric] })))).stopped) return;
    const answers = answersOf(files.judgments), of = (rows: ItemV2[], model: string) => Object.fromEntries(rows.flatMap(item => { const line = answers.get({ item, model, wording: chosen[item.metric] }); return line ? [[item.id, line]] : []; }));
    writeJson(files.frozen, { version: 2, at: new Date().toISOString(), judge: judgeModel, recheck: checkModel, answers: of(final, judgeModel), rechecked: of(tenth, checkModel) } satisfies Frozen);
    // The set is written last: nobody can label before the judge's answers are frozen.
    writeJson(files.labelSet, { version: 2, slots: slotsOf(final, repeats) } satisfies LabelSet);
    console.log('Frozen: ' + final.length + ' items (' + kept.map(metric => metric + ' ' + final.filter(item => item.metric === metric).length).join(', ') + '), ' + repeats + ' of them shown twice, ' + tenth.length + ' judged again by ' + checkModel + '. Label with `node packages/bench/label.ts --v2`.');
  } else if (command === 'judge') { const { items } = pool(), gate = readJson<Gate>(files.gate), jobs = items.filter(item => gate?.questions[item.metric].pass).map(item => ({ item, model: judgeModel, wording: chosen[item.metric] })); await ask(values.limit ? jobs.slice(0, Number(values.limit)) : jobs); }
  else if (command === 'report') console.log(reportText(reportV2(directory, { runs: values.runs, old })));
  else throw new Error('Use: sample, test, tune, gate, freeze, judge or report.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
