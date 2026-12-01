import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../../packages/store/index.ts';
import { scenarioById } from '../../packages/scenarios/settlement-scenarios.ts';
import { duplicateAgreements, echo, failedGates, fallbackShares, populationOf, readablePopulation, societyGates, softFailures, treadmill } from './settlement-gates.ts';
import { readableWallClock, speedProjections, targetResidentCalls, tokenColumns, tokenUse, wallClock } from './settlement-latency.ts';
import { settlementConcurrency } from '../../apps/server/settlement.ts';
import type { GateRun } from './settlement-gates.ts';
import { gateHistory } from './settlement-study.ts';

// Stream G (wave 2): re-score a saved study database with the current society gates, without running anything.
// The database is opened read-only (no migration, no writes), so the original is only read; old (version 1) study
// databases score as they are, a century in a default heap.
//
//   node tests/evals/settlement-regate.ts --database <study.sqlite> [--json]

export function regate(database: string, options: { scenario?: string; label?: RegExp } = {}) {
  if (!existsSync(database)) throw new Error('No database at ' + database);
  const store = new Store(database, { readOnly: true });
  try {
    const scenario = scenarioById(options.scenario ?? 'riverbank');
    const corpus = scenario ? [scenario.title, scenario.description] : [];
    const latency = new Map<string, ReturnType<typeof wallClock>>();
    const speed = new Map<string, { tokens: ReturnType<typeof tokenUse>; projections: ReturnType<typeof speedProjections> }>();
    const runs: GateRun[] = store.list().filter(run => run.engine === 'settlement-v1' && (options.label ? options.label.test(run.label) : /^Study: /.test(run.label))).reverse().map(run => {
      const head = store.scene(run.id, run.head)!;
      // As the study runner reads it: streamed, past scenes without threads and events without changes.
      const scenes = gateHistory(store, run.id, head.number);
      const label = run.label.replace(/^Study: /, '');
      // Wave 3: where the run's wall clock went (attempts ledger), as the study reports it.
      const clock = head.state.settlement!.clock, years = clock.year + clock.season / 4;
      const rows = store.attemptsForRun(run.id).map(row => ({ purpose: String(row.purpose), binding: String(row.binding), status: String(row.status), elapsed: row.elapsed === null ? null : Number(row.elapsed), ...tokenColumns(row) }));
      latency.set(label, wallClock(rows, years, { world: head.state, seasons: head.state.minute, parallel: settlementConcurrency, targetResidentCalls: targetResidentCalls }));
      speed.set(label, { tokens: tokenUse(rows), projections: speedProjections(rows, years, settlementConcurrency) });
      return { label, seed: run.seed, arm: label.startsWith('variant') ? 'variant' as const : 'baseline' as const, world: head.state, scenes, corpus };
    });
    const gates = societyGates(runs);
    const details = runs.map(run => ({ label: run.label, year: run.world.settlement?.clock.year, treadmill: treadmill(run), echo: echo(run), fallbacks: fallbackShares(run.world),
      duplicates: duplicateAgreements(run.world), population: populationOf(run), latency: latency.get(run.label)!, speed: speed.get(run.label)! }));
    return { database, runs: runs.length, gates, details, failed: failedGates(gates), soft: softFailures(gates) };
  } finally { store.close(); }
}

export function readableRegate(result: ReturnType<typeof regate>) {
  const lines = ['Re-gated ' + result.database + ' (' + result.runs + ' runs)', ''];
  for (const [name, gate] of Object.entries(result.gates))
    lines.push('  ' + (gate.pass === null ? 'NOT MEASURED' : gate.pass ? 'PASS' : gate.severity === 'soft' ? 'FAIL (soft)' : 'FAIL') + ' ' + name + ' (' + gate.target + ')' + (gate.note ? ' — ' + gate.note : ''));
  lines.push('');
  for (const item of result.details) {
    lines.push(item.label + ' (year ' + item.year + '):');
    lines.push(...readablePopulation(item.population, null).map(line => '  ' + line));
    lines.push(...readableWallClock(item.latency, item.speed.tokens, item.speed.projections));
    lines.push('  agreements: ' + item.duplicates.agreements + ', ' + item.duplicates.duplicates + ' restating an earlier one among the same households, ' + item.duplicates.emptyCompiled + ' compiled to nothing enforceable' +
      (item.duplicates.examples.length ? ' (' + item.duplicates.examples.map(example => example.rule + ' ≈ ' + example.of + ' ' + example.similarity).join(', ') + ')' : ''));
    if (item.treadmill?.worst) lines.push('  worst window: ' + item.treadmill.worst.cluster + ' ' + item.treadmill.worst.count + ' of ' + item.treadmill.worst.of + ' initiatives from year ' + item.treadmill.worst.from + ' (' + Math.round(item.treadmill.worst.share * 100) + '%)');
    lines.push('  echo: prompt ' + item.echo.promptEchoed + ', codex ' + item.echo.codexEchoed + ', either ' + item.echo.echoed + ' of ' + item.echo.initiatives + ' (' + Math.round((item.echo.share ?? 0) * 100) + '%)');
    if (item.echo.codexTop.length) lines.push('    codex: ' + item.echo.codexTop.join(', '));
    if (item.echo.promptTop.length) lines.push('    prompt: ' + item.echo.promptTop.join(', '));
    lines.push('  fallbacks: ' + (item.fallbacks ? Object.entries(item.fallbacks).map(([row, value]) => row + ' ' + value.fired + '/' + value.outcomes).join(', ') : 'not recorded (run predates settlement.fallbacks)'));
  }
  lines.push('', result.failed.length ? 'FAIL: ' + result.failed.join(', ') : 'All hard gates pass.', result.soft.length ? 'Soft failures: ' + result.soft.join(', ') : '');
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { database: { type: 'string' }, scenario: { type: 'string' }, json: { type: 'boolean', default: false } } });
  if (!values.database) throw new Error('Pass --database <study.sqlite>.');
  const result = regate(values.database, { scenario: values.scenario });
  console.log(values.json ? JSON.stringify(result, null, 2) : readableRegate(result));
  if (result.failed.length) process.exitCode = 1;
}
