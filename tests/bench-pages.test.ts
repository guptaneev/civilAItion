import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import { finishedCells, partnersOf, sameWorld } from '../packages/bench/compare.ts';
import { paths, writeJson } from '../packages/bench/files.ts';
import { models as benchModels } from '../packages/bench/spec.ts';
import type { Identity } from '../packages/bench/scrub.ts';
import { Store } from '../packages/store/index.ts';
import { offlineSetup, playOffline, saveOffline } from './fixtures/bench-offline.ts';

// The bench pages' server side: off unless asked for, never in the public mode, only finished runs of one world, never a path, always scrubbed.
const who: Identity = { user: 'zquill', home: '/Users/zquill', host: 'Zadies-Laptop.local', account: { email: 'zadie.quill@example.com' } };
const origin = 'https://civil.example.com';

/** A bench directory with finished runs (two of one world, one of another), one still running, and one marked complete with no file. */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'bench-pages-')), bench = join(directory, 'bench'), site = join(directory, 'site');
  mkdirSync(site, { recursive: true });
  const cells: Record<string, { status: string }> = {}, files = paths(bench);
  const play = (cell: string, years: number, status: string, progress = true) => {
    const file = files.run(cell), setup = offlineSetup('random-legal', years), store = new Store(file.database);
    const run = saveOffline(store, 'pages', setup, playOffline('pages', setup));
    store.close();
    cells[cell] = { status };
    if (progress) writeJson(file.progress, { cell, status, year: years, years, run: run.id });
  };
  play('core-haiku-riverbank-1', 2, 'complete');
  play('core-sonnet-riverbank-1', 1, 'complete');
  play('core-haiku-divided-founders-1', 1, 'complete');
  play('core-opus-riverbank-1', 1, 'running');
  cells['core-opus-divided-founders-1'] = { status: 'complete' };
  writeJson(files.state, { version: 1, status: 'running', cells });
  return { directory, bench, site };
}
/** A local server with the bench pages on; requests carry the local host the server accepts. */
function open(bench: string, site: string) {
  const { app } = buildServer({ database: ':memory:', port: 4310, bench: { directory: bench, site, identity: who } });
  return { app: { inject: (url: string) => app.inject({ url, headers: { host: 'localhost:4310' } }), close: () => app.close() } };
}

test('the bench pages are off by default and never in the public mode', async () => {
  const plain = buildServer({ database: ':memory:', port: 4310 }), local = (url: string) => plain.app.inject({ url, headers: { host: 'localhost:4310' } });
  assert.equal((await local('/api/v1/bench/cells')).statusCode, 404);
  assert.equal((await local('/api/v1/bench/status')).statusCode, 404);
  await plain.app.close();
  assert.throws(() => buildServer({ database: ':memory:', public: { origin }, bench: {} }), /public server never serves the bench/);
  const hosted = buildServer({ database: ':memory:', public: { origin } });
  const answer = await hosted.app.inject({ url: '/api/v1/bench/cells', headers: { host: new URL(origin).host } });
  assert.notEqual(answer.statusCode, 200);
  assert.doesNotMatch(answer.body, /"cells"/);
  await hosted.app.close();
});

test('the static build neither routes to the bench pages nor copies bench files', () => {
  const site = readFileSync('apps/server/static-site.ts', 'utf8'), main = readFileSync('apps/viewer/main.tsx', 'utf8');
  assert.doesNotMatch(site, /bench/i);
  const staticRoot = main.slice(main.indexOf('function StaticRoot'), main.indexOf('function FullRoot'));
  assert.doesNotMatch(staticRoot, /bench/i);
  assert.match(readFileSync('package.json', 'utf8'), /"build:static": "VITE_STATIC=1 vite build/);
});

test('only finished runs are listed, only from the spec, and a pair must share a world', async () => {
  const { directory, bench, site } = fixture(), { app } = open(bench, site);
  try {
    const cells = (await app.inject('/api/v1/bench/cells')).json().cells as { id: string; endYear: number }[];
    assert.deepEqual(cells.map(cell => cell.id).sort(), ['core-haiku-divided-founders-1', 'core-haiku-riverbank-1', 'core-sonnet-riverbank-1']);
    assert.equal(JSON.stringify(cells).includes(directory), false);
    const finished = finishedCells(bench), [first] = finished.filter(cell => cell.id === 'core-haiku-riverbank-1');
    assert.deepEqual(partnersOf(first, finished).map(cell => cell.id), ['core-sonnet-riverbank-1']);
    assert.equal(sameWorld(first, first), false);
    const pair = (a: string, b: string) => app.inject('/api/v1/bench/pair?a=' + a + '&b=' + b);
    assert.equal((await pair('core-haiku-riverbank-1', 'core-sonnet-riverbank-1')).statusCode, 200);
    assert.equal((await pair('core-haiku-riverbank-1', 'core-haiku-divided-founders-1')).statusCode, 409);
    for (const other of ['core-opus-riverbank-1', 'core-opus-divided-founders-1', 'core-haiku-riverbank-2', 'nope']) assert.equal((await pair('core-haiku-riverbank-1', other)).statusCode, 404, other);
  } finally { await app.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a cell id is checked against the list, never used as a path', async () => {
  const { directory, bench, site } = fixture(), { app } = open(bench, site);
  try {
    for (const bad of ['..%2F..%2Fetc%2Fpasswd', '..', '%2e%2e%2fstate', 'core-haiku-riverbank-1.sqlite', 'core-haiku-riverbank-1%2F..%2Fx', 'CORE', 'a'.repeat(200)]) {
      const answer = await app.inject('/api/v1/bench/cells/' + bad + '/frame');
      assert.ok([400, 404].includes(answer.statusCode), bad + ' → ' + answer.statusCode);
      assert.doesNotMatch(answer.body, /passwd|root:/);
    }
    assert.equal((await app.inject('/api/v1/bench/cells/core-opus-riverbank-1/frame')).statusCode, 404);
    assert.equal((await app.inject('/api/v1/bench/cells/core-haiku-riverbank-1/frame?year=abc')).statusCode, 400);
  } finally { await app.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a year is read without touching the run, and after a shorter run ends the answer says so', async () => {
  const { directory, bench, site } = fixture(), { app } = open(bench, site);
  const file = paths(bench).run('core-haiku-riverbank-1').database, before = statSync(file), running = paths(bench).run('core-opus-riverbank-1').database, runningBefore = statSync(running);
  try {
    const frame = async (cell: string, year?: number) => (await app.inject('/api/v1/bench/cells/' + cell + '/frame' + (year === undefined ? '' : '?year=' + year))).json() as { year: number; ended: boolean; endYear: number; places: { places: unknown[] }; people: { people: unknown[] } };
    const inside = await frame('core-haiku-riverbank-1', 1), shorter = await frame('core-sonnet-riverbank-1', 2), whole = await frame('core-haiku-riverbank-1');
    assert.deepEqual([inside.ended, inside.year], [false, 1]);
    assert.deepEqual([shorter.ended, shorter.endYear, shorter.year], [true, 1, 1]);
    assert.deepEqual([whole.ended, whole.year], [false, 2]);
    assert.ok(inside.places.places.length > 0 && inside.people.people.length > 0);
    for (const [name, then] of [[file, before], [running, runningBefore]] as const) { const now = statSync(name); assert.deepEqual([now.size, now.mtimeMs], [then.size, then.mtimeMs]); }
  } finally { await app.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('everything the pages receive is scrubbed, and a missing leaderboard says so', async () => {
  const { directory, bench, site } = fixture(), { app } = open(bench, site);
  try {
    assert.equal((await app.inject('/api/v1/bench/leaderboard')).statusCode, 404);
    writeFileSync(join(site, 'leaderboard.json'), JSON.stringify({ schema: 1, note: 'Written by zquill at /Users/zquill/Projects/x, write to zadie.quill@example.com', models: [] }));
    const answer = await app.inject('/api/v1/bench/leaderboard');
    assert.equal(answer.statusCode, 200);
    assert.doesNotMatch(answer.body, /zquill|zadie|Zadies/i);
    assert.match(answer.body, /\[user\]|~\/Projects/);
    const frame = (await app.inject('/api/v1/bench/cells/core-haiku-riverbank-1/frame')).body;
    assert.doesNotMatch(frame, /zquill|zadie\.quill|\/Users\//i);
  } finally { await app.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a model is found by its short name, its id or its display name, and the file\'s code words are put into plain language', async () => {
  const { findModel, shortName, plain, measureName } = await import('../apps/viewer/bench-text.ts');
  const models = [{ model: benchModels.sonnet, label: 'Sonnet 5.5' }, { model: benchModels.opus, label: 'Opus 5.5' }, { model: benchModels.haiku, label: 'Haiku 5.5' }];
  for (const name of ['opus', 'Opus', benchModels.opus, 'Opus 5.5', 'opus 5.5', ' OPUS ']) assert.equal(findModel(models, name)?.model, benchModels.opus, name);
  assert.equal(findModel(models, 'fable'), null);
  assert.equal(findModel(models, ''), null);
  assert.equal(findModel(models, 'op'), null);
  assert.deepEqual(models.map(model => shortName(model.model)), ['sonnet', 'opus', 'haiku']);
  assert.equal(plain('`validity` shows it (hypotheses.ts, stats.ts); see sayDoGap (no .data/x/report.json)'), 'the validity check shows it; see say do gap');
  assert.equal(measureName('populationAt20'), 'Population at year 20');
  assert.equal(measureName('somethingNewAt5'), 'Something new at5');
});
