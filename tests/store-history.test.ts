import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import fc from 'fast-check';
import { requestLimits } from '../packages/contracts/index.ts';
import { Provider } from '../packages/agency/provider.ts';
import { compareReplays } from '../packages/sim/index.ts';
import { worldHash } from '../packages/sim/journal.ts';
import { apply, diff, share } from '../packages/store/delta.ts';
import { keyframeInterval, Store } from '../packages/store/index.ts';
import { compareReplayStream, Simulation } from '../apps/server/simulation.ts';
import { runSettlementStudy } from './evals/settlement-study.ts';
import { regate } from './evals/settlement-regate.ts';

// Wave 7 storage: scene states are stored as keyframes plus per-scene patches, scene and journal rows are deflated, and
// history is read as a stream. Every state must read back exactly as written (key order included), replay must verify,
// and version 1 databases (whole JSON states in every row) must still load, verify and re-score.

const roundTrip = (a: unknown, b: unknown) => {
  const before = JSON.parse(JSON.stringify(a)) as unknown;
  const patch = diff(a, b);
  const stored = patch === undefined ? undefined : JSON.parse(JSON.stringify(patch)) as Parameters<typeof apply>[1];
  return JSON.stringify(apply(before, stored));
};

test('a stored patch rebuilds the next value exactly, key order included', () => {
  fc.assert(fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => roundTrip(a, b) === JSON.stringify(b)), { numRuns: 400 });
  // Edits of one tree: changed, added, removed and reordered keys, at depth.
  const tree = fc.dictionary(fc.string({ maxLength: 3 }), fc.dictionary(fc.string({ maxLength: 3 }), fc.jsonValue(), { maxKeys: 4 }), { maxKeys: 6 });
  fc.assert(fc.property(tree, fc.array(fc.tuple(fc.nat(), fc.nat(), fc.jsonValue()), { maxLength: 6 }), fc.boolean(), (a, edits, reorder) => {
    const b = structuredClone(a) as Record<string, Record<string, unknown>>;
    const keys = Object.keys(b);
    for (const [i, j, value] of edits) {
      if (!keys.length) break;
      const inner = b[keys[i % keys.length]], innerKeys = Object.keys(inner);
      if (j % 3 === 0 && innerKeys.length) delete inner[innerKeys[j % innerKeys.length]];
      else inner['k' + (j % 5)] = value;
    }
    const out = reorder ? Object.fromEntries(Object.entries(b).reverse()) : b;
    return roundTrip(a, out) === JSON.stringify(out);
  }), { numRuns: 400 });
  // Undefined values are dropped as JSON drops them; integer-like keys keep JavaScript's order.
  assert.equal(roundTrip({ a: 1, b: undefined }, { b: 2, a: 1 }), JSON.stringify({ b: 2, a: 1 }));
  assert.equal(roundTrip({ x: 1, 5: 2 }, { x: 1, 3: 0, 5: 2 }), JSON.stringify({ x: 1, 3: 0, 5: 2 }));
  assert.equal(diff({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), undefined);
});

test('sharing a freshly read state with the one before keeps its JSON and reuses unchanged parts', () => {
  fc.assert(fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => JSON.stringify(share(a, JSON.parse(JSON.stringify(b)))) === JSON.stringify(b)), { numRuns: 300 });
  const a = { people: { ari: { name: 'Ari' } }, threads: { t1: { topic: 'x' } } };
  const b = share(a, JSON.parse('{"people":{"ari":{"name":"Ari"}},"threads":{"t1":{"topic":"y"}}}') as typeof a);
  assert.equal(b.people, a.people);
  assert.notEqual(b.threads, a.threads);
});

/** Copies a run into a version 1 database: whole JSON state in every scene row, JSON journal rows, no keyframe column. */
function writeVersion1(store: Store, path: string) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE scenes (run TEXT NOT NULL REFERENCES runs(id), number INTEGER NOT NULL, minute INTEGER NOT NULL,
      hash TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,number));
    CREATE TABLE journal (run TEXT NOT NULL, scene INTEGER NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(run,scene,seq), FOREIGN KEY(run,scene) REFERENCES scenes(run,number));
    CREATE TABLE frontiers (run TEXT PRIMARY KEY REFERENCES runs(id), data TEXT NOT NULL);
    CREATE TABLE commands (id TEXT PRIMARY KEY, binding TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE budgets (id INTEGER PRIMARY KEY, request_limit INTEGER NOT NULL, spend_limit INTEGER NOT NULL, created TEXT NOT NULL);
    CREATE TABLE attempts (id INTEGER PRIMARY KEY, period INTEGER NOT NULL REFERENCES budgets(id), run TEXT REFERENCES runs(id),
      purpose TEXT NOT NULL, binding TEXT NOT NULL, model TEXT NOT NULL, reserve INTEGER NOT NULL, status TEXT NOT NULL,
      request_id TEXT, input INTEGER, cached INTEGER, output INTEGER, cost INTEGER, elapsed INTEGER, result TEXT, reasoning INTEGER, bucket TEXT);
    INSERT INTO budgets(request_limit,spend_limit,created) VALUES (${requestLimits.installation},${requestLimits.spend},datetime('now'));
    PRAGMA user_version=1;`);
  for (const run of store.list()) {
    db.prepare('INSERT INTO runs VALUES (?,?)').run(run.id, JSON.stringify(run));
    for (const scene of store.scenes(run.id, 0, run.head)) {
      const { events, ...record } = scene;
      db.prepare('INSERT INTO scenes VALUES (?,?,?,?,?)').run(run.id, scene.number, scene.minute, scene.hash, JSON.stringify({ ...record, events: [] }));
      for (const [seq, event] of events.entries()) db.prepare('INSERT INTO journal VALUES (?,?,?,?)').run(run.id, scene.number, seq, JSON.stringify(event));
    }
  }
  db.close();
}

test('a run stores keyframes and patches, reads back every scene exactly, verifies as a stream, and an old database still loads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'civil-store-'));
  try {
    const database = join(root, 'study.sqlite');
    const result = await runSettlementStudy({ seeds: ['store'], years: 12, maxDollars: 2, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: false,
      agents: 'chatty', database });
    assert.equal(result.runs[0].verified, true);
    const store = new Store(database);
    const run = store.list().find(item => item.engine === 'settlement-v1')!;
    assert.ok(run.head > keyframeInterval * 2, 'the run crosses several keyframes: ' + run.head);
    const rows = store.db.prepare('SELECT number,keyframe,typeof(data) AS type FROM scenes WHERE run=? ORDER BY number').all(run.id) as { number: number; keyframe: number; type: string }[];
    assert.deepEqual(rows.filter(row => row.keyframe).map(row => row.number), rows.map(row => row.number).filter(number => number % keyframeInterval === 0));
    assert.ok(rows.every(row => row.type === 'blob'), 'rows are deflated');
    assert.equal(store.db.prepare('PRAGMA user_version').get()!.user_version, 2);

    // Every scene read alone matches the streamed read and its recorded hash; the streamed replay matches compareReplays.
    const streamed = [...store.scenes(run.id, 0, run.head)];
    for (const scene of streamed) {
      const alone = store.scene(run.id, scene.number)!;
      assert.equal(JSON.stringify(alone.state), JSON.stringify(scene.state), 'scene ' + scene.number);
      assert.equal(worldHash(alone.state), scene.hash, 'scene ' + scene.number + ' hashes as recorded');
      assert.deepEqual(store.sceneEvents(run.id, scene.number), scene.events);
    }
    assert.deepEqual(store.events(run.id, run.head), streamed.flatMap(scene => scene.events));
    const whole = compareReplays(store.history(run.id, run.head));
    const { first, last, ...stream } = compareReplayStream(store.scenes(run.id, 0, run.head));
    assert.deepEqual(stream, whole);
    assert.equal(stream.valid, true);
    assert.deepEqual([first, last], [0, run.head]);
    const titles = store.sceneIndex(run.id, run.head);
    assert.equal(titles.length, run.head + 1);
    assert.ok(titles.some(item => item.title !== 'Initial state'));
    // A read from the middle starts at its keyframe; the gates' history drops event changes.
    const middle = [...store.scenes(run.id, keyframeInterval + 3, keyframeInterval + 5)];
    assert.deepEqual(middle.map(scene => scene.number), [keyframeInterval + 3, keyframeInterval + 4, keyframeInterval + 5]);
    assert.equal(JSON.stringify(middle[0].state), JSON.stringify(streamed[keyframeInterval + 3].state));
    assert.ok([...store.scenes(run.id, 1, 3, { changes: false })].every(scene => scene.events.every(event => !Object.keys(event.change).length)));

    // A fork copies the stored rows and replays.
    const simulation = new Simulation(store, new Provider(store), Date.now, false);
    const fork = store.fork(run.id, keyframeInterval + 7, 'Fork', 'scripted');
    assert.equal(simulation.replay(fork.id).valid, true);
    assert.equal(JSON.stringify(store.scene(fork.id, keyframeInterval + 7)!.state), JSON.stringify(streamed[keyframeInterval + 7].state));

    // Version 1: whole JSON rows. Read-only it re-scores as it is; opened for writing it migrates and still verifies.
    const old = join(root, 'old.sqlite');
    writeVersion1(store, old);
    const gated = regate(old), fresh = regate(database);
    assert.equal(gated.runs, 1);
    assert.deepEqual(gated.gates, fresh.gates);
    const migrated = new Store(old);
    try {
      assert.equal(migrated.db.prepare('PRAGMA user_version').get()!.user_version, 2);
      for (const number of [0, 1, keyframeInterval + 1, run.head]) assert.equal(JSON.stringify(migrated.scene(run.id, number)!.state), JSON.stringify(streamed[number].state));
      assert.deepEqual(migrated.sceneIndex(run.id, run.head), titles);
      assert.equal(new Simulation(migrated, new Provider(migrated), Date.now, false).replay(run.id).valid, true);
      // New scenes after old rows are written as patches against the old whole state.
      const branch = migrated.fork(run.id, 3, 'Old fork', 'scripted');
      for (const number of [4, 5]) migrated.commit(branch.id, streamed[number]);
      const kinds = migrated.db.prepare('SELECT keyframe,typeof(data) AS type FROM scenes WHERE run=? AND number>=3 ORDER BY number').all(branch.id) as { keyframe: number; type: string }[];
      assert.deepEqual(kinds.map(row => [row.keyframe, row.type]), [[1, 'text'], [0, 'blob'], [0, 'blob']]);
      assert.equal(JSON.stringify(migrated.scene(branch.id, 5)!.state), JSON.stringify(streamed[5].state));
      assert.equal(new Simulation(migrated, new Provider(migrated), Date.now, false).replay(branch.id).valid, true);
    } finally { migrated.close(); }
    store.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
