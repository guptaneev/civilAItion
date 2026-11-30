import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Store } from '../../packages/store/index.ts';
import { scenarioById } from '../../packages/scenarios/settlement-scenarios.ts';
import { echo, failedGates, fallbackShares, societyGates, softFailures, treadmill } from './settlement-gates.ts';
import type { GateRun } from './settlement-gates.ts';

// Stream G (wave 2): re-score a saved study database with the current society gates, without running anything.
// The database is copied to a temporary file first (the store migrates what it opens), so the original is only read.
//
//   node tests/evals/settlement-regate.ts --database <study.sqlite> [--json]

export function regate(database: string, options: { scenario?: string; label?: RegExp } = {}) {
  if (!existsSync(database)) throw new Error('No database at ' + database);
  const dir = mkdtempSync(join(tmpdir(), 'civil-regate-'));
  const copy = join(dir, 'copy.sqlite');
  copyFileSync(database, copy);
  const store = new Store(copy);
  try {
    const scenario = scenarioById(options.scenario ?? 'riverbank');
    const corpus = scenario ? [scenario.title, scenario.description] : [];
    const runs: GateRun[] = store.list().filter(run => run.engine === 'settlement-v1' && (options.label ? options.label.test(run.label) : /^Study: /.test(run.label))).reverse().map(run => {
      const head = store.scene(run.id, run.head)!;
      // As the study runner does: past scenes drop their threads (the gates read threads from the head).
      const scenes = store.history(run.id, head.number, scene => scene.number === head.number ? scene : { ...scene, state: { ...scene.state, threads: {} } });
      const label = run.label.replace(/^Study: /, '');
      return { label, seed: run.seed, arm: label.startsWith('variant') ? 'variant' as const : 'baseline' as const, world: head.state, scenes, corpus };
    });
    const gates = societyGates(runs);
    const details = runs.map(run => ({ label: run.label, year: run.world.settlement?.clock.year, treadmill: treadmill(run), echo: echo(run), fallbacks: fallbackShares(run.world) }));
    return { database, runs: runs.length, gates, details, failed: failedGates(gates), soft: softFailures(gates) };
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
}

export function readableRegate(result: ReturnType<typeof regate>) {
  const lines = ['Re-gated ' + result.database + ' (' + result.runs + ' runs)', ''];
  for (const [name, gate] of Object.entries(result.gates))
    lines.push('  ' + (gate.pass === null ? 'NOT MEASURED' : gate.pass ? 'PASS' : gate.severity === 'soft' ? 'FAIL (soft)' : 'FAIL') + ' ' + name + ' (' + gate.target + ')' + (gate.note ? ' — ' + gate.note : ''));
  lines.push('');
  for (const item of result.details) {
    lines.push(item.label + ' (year ' + item.year + '):');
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
