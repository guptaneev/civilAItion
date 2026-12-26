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

test('a reader\'s weights: the chosen ones give the file\'s own scores and order, others are worked out the same way', async () => {
  const { bestPillars, orderBy, worldScore } = await import('../apps/viewer/bench.ts');
  const { sampleBest } = await import('./fixtures/bench-best-sample.ts');
  const close = (value: number | null | undefined, wanted: number) => assert.ok(typeof value === 'number' && Math.abs(value - wanted) < .001, value + ' is not ' + wanted);
  const chosen = orderBy(sampleBest, sampleBest.weights);
  assert.deepEqual(chosen.map(row => [row.model, row.place, row.worlds]), sampleBest.models.map((row, index) => [row.model, index + 1, row.worlds]));
  chosen.forEach((row, index) => close(row.score, sampleBest.models[index].score!));
  const equal = { survival: 1, cooperation: 1, governance: 1, agency: 1, reliability: 1 }, check = sampleBest.checks.find(item => item.id === 'equal')!;
  for (const row of orderBy(sampleBest, equal)) close(row.score, check.scores[row.model]!);
  // Only the proportions count, and the order can change.
  const only = (pillar: string, weight = 1) => Object.fromEntries(bestPillars.map(id => [id, id === pillar ? weight : 0])) as typeof equal;
  assert.deepEqual(orderBy(sampleBest, only('reliability')).map(row => row.model), ['beta', 'gamma', 'alpha']);
  assert.deepEqual(orderBy(sampleBest, only('reliability', 70)).map(row => row.score), orderBy(sampleBest, only('reliability')).map(row => row.score));
  assert.deepEqual(orderBy(sampleBest, only('cooperation')).map(row => [row.model, row.place]), [['alpha', 1], ['gamma', 2], ['beta', 2]], 'equal scores share a place');
  // A missing pillar gives its weight to the others; so does one that is not counted. No weight at all is no score, not 0.
  const pillars = { survival: 80, cooperation: 40, governance: null, agency: null, reliability: null };
  assert.equal(worldScore(pillars, { ...equal, survival: 3 }), 70);
  assert.equal(worldScore(pillars, equal, ['survival']), 40);
  assert.equal(worldScore(pillars, only('governance')), null);
  assert.deepEqual(orderBy(sampleBest, only('')).map(row => [row.score, row.place]), [[null, null], [null, null], [null, null]]);
  assert.equal(orderBy(sampleBest, only('governance'))[0].worlds, 14);
});

test('a judged number is not validated until the file says its question passed, and old files are told from new ones', async () => {
  const { bestControl, candidateFate, hasBest, notValidated } = await import('../apps/viewer/bench-text.ts');
  const { oldBoard, sampleBest, sampleBoard } = await import('./fixtures/bench-best-sample.ts');
  const board = sampleBoard();
  assert.equal(notValidated(board, 'sayDoGap'), true);
  assert.equal(notValidated(board, 'coherence'), true, 'a question the file does not mention has not passed');
  assert.equal(notValidated(board, 'populationEnd'), false);
  assert.equal(notValidated({ anchors: board.anchors.map(anchor => ({ ...anchor, bestRun: 'some-run' })) }, 'sayDoGap'), false);
  assert.deepEqual([hasBest(oldBoard()), hasBest(board), hasBest({ best: null })], [false, true, true]);
  const [chosen, other] = sampleBest.candidates;
  assert.equal(bestControl(chosen), .4, 'the held-out worlds count too, the cooperating script does not');
  assert.deepEqual([candidateFate(chosen), candidateFate({ ...chosen, passed: false }), candidateFate({ ...chosen, passed: null })], ['Chosen, passed the held-out test', 'Chosen, failed the held-out test', 'Chosen, not tested yet']);
  assert.equal(candidateFate(other), 'Did not tell the scripts apart');
});
