import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../apps/server/index.ts';
import { Provider } from '../packages/agency/provider.ts';
import { Simulation } from '../apps/server/simulation.ts';
import { Store } from '../packages/store/index.ts';
import type { Projection, Run } from '../packages/contracts/index.ts';
import { fakeResponses, sentinel } from './fixtures/responses.ts';

const host = '127.0.0.1:4310';
const viewer = randomUUID();
const saveInput = { label: 'Test settlement', seed: 'test-101', mode: 'scripted', variant: 'terraced', policy: 'selective', cap: 100 } as const;
test('the installation accepts the larger documented request and spend ceilings', async () => {
  const { app } = buildServer({ database: ':memory:', transport: fakeResponses });
  try {
    const session = await app.inject({ url: '/api/v1/session', headers: { host } });
    const headers = { host, origin: 'http://' + host, 'x-civil-session': session.json().token };
    const allowance = (limit: number, spendLimit: number) => app.inject({ method: 'POST',
      url: '/api/v1/usage/periods', headers, payload: { commandId: randomUUID(), limit, spendLimit } });
    const maximum = await allowance(20_000, 100_000_000);
    assert.equal(maximum.statusCode, 200);
    assert.equal(maximum.json().result.limit, 20_000);
    assert.equal(maximum.json().result.spendLimit, 100_000_000);
    assert.equal((await allowance(20_001, 100_000_000)).statusCode, 400);
    assert.equal((await allowance(20_000, 100_000_001)).statusCode, 400);
  } finally { await app.close(); }
});

test('local session authorization, durable duplicate commands, replay, exports, and fork', async () => {
  const root = mkdtempSync(join(tmpdir(), 'civil-store-')), path = join(root, 'world.sqlite');
  let instance = buildServer({ database: path, transport: fakeResponses });
  try {
    const hostile = await instance.app.inject({ method: 'GET', url: '/api/v1/session', headers: { host: 'some-host.example:4310' } });
    assert.equal(hostile.statusCode, 403);
    const session = await instance.app.inject({ url: '/api/v1/session', headers: { host } });
    const sessionToken = session.json().token;
    const headers = { host, origin: 'http://' + host, 'x-civil-session': sessionToken };
    assert.equal((await instance.app.inject({ method: 'POST', url: '/api/v1/provider/test', headers: { ...headers, origin: 'https://foreign.example' }, payload: { commandId: randomUUID() } })).statusCode, 403);
    const createId = randomUUID();
    const create = () => instance.app.inject({ method: 'POST', url: '/api/v1/saves', headers, payload: { commandId: createId, ...saveInput } });
    const original = await create();
    assert.equal(original.statusCode, 200);
    const run = original.json().result as Run;
    assert.equal((await create()).json().disposition, 'duplicate');
    const command = () => instance.app.inject({ method: 'POST', url: '/api/v1/saves/' + run.id + '/scenes/next', headers,
      payload: { commandId: nextId, viewer, generation: 1, expected: 0, visible: true } });
    const nextId = randomUUID();
    const [a, b] = await Promise.all([command(), command()]);
    assert.deepEqual([a.json().disposition, b.json().disposition].sort(), ['accepted', 'duplicate']);
    const first = instance.simulation.projection(run.id) as Projection;
    assert.equal(first.revision, 1);
    const connect = await instance.app.inject({ method: 'POST', url: '/api/v1/provider/connect', headers,
      payload: { commandId: randomUUID(), secret: sentinel, verify: true } });
    assert.equal(connect.json().result.state, 'metadata_verified');
    const serialized = JSON.stringify(instance.simulation.export(run.id));
    assert.equal(serialized.includes(sentinel), false);
    await instance.app.close();
    assert.equal(readFileSync(path).includes(Buffer.from(sentinel)), false);
    instance = buildServer({ database: path, transport: fakeResponses });
    const reopened = instance.simulation.projection(run.id);
    assert.equal(reopened.hash, first.hash);
    assert.equal(reopened.playing, false);
    assert.equal(instance.provider.status().state, 'disconnected');
    assert.equal(instance.simulation.replay(run.id).valid, true);
    const fork = instance.store.fork(run.id, 0, 'Earlier scene', 'live');
    assert.equal(fork.lineage, run.lineage);
    assert.equal(fork.head, 0);
    instance.store.reserve(run.id, 'resident', 'accounted', 0);
    assert.equal(instance.store.usage(fork.id).run?.attempted, 1);
    assert.equal(instance.store.usage(fork.id).attempted, 2);
  } finally { await instance.app.close(); rmSync(root, { recursive: true, force: true }); }
});

test('pause preserves in-flight decisions, denies later starts, and resumes in stable order', async () => {
  const storage = new Store(':memory:');
  let held = false;
  let released = () => {};
  const gate = new Promise<void>(resolve => { released = resolve; });
  let received = () => {};
  const ready = new Promise<void>(resolve => { received = resolve; });
  let residentRequests = 0;
  const provider = new Provider(storage, { envKey: sentinel, transport: async (url, init) => {
    if (String(init?.body).includes('civil_resident_v1')) {
      residentRequests++;
      if (held) { if (residentRequests === 2) received(); await gate; }
    }
    return fakeResponses(url, init);
  } });
  try {
    const simulation = new Simulation(storage, provider);
    const run = simulation.create({ ...saveInput, mode: 'live', rules: [] });
    await provider.test('probe');
    held = true;
    const pending = simulation.step(run.id, viewer, 1, 0, false);
    await ready;
    simulation.pause(run.id, viewer, 2);
    released();
    assert.equal((await pending).blocked, true);
    assert.equal(residentRequests, 2);
    assert.equal(simulation.projection(run.id).revision, 0);
    assert.equal(simulation.projection(run.id).frontier?.opportunities.filter(turn => turn.state === 'accepted').length, 2);
    await assert.rejects(async () => simulation.renew(run.id, viewer, 1), /no active playback lease/i);
    held = false;
    assert.equal((await simulation.step(run.id, viewer, 3, 0, false)).revision, 1);
    assert.equal(residentRequests, 4);
    assert.equal(Object.keys(simulation.projection(run.id).world.messages).length, 1);
    assert.equal(simulation.replay(run.id).valid, true);
  } finally { storage.close(); }
});

test('implicit lease expiry and stale renewal stop later outbound requests', async () => {
  const storage = new Store(':memory:');
  let now = 0, calls = 0;
  let allow = () => {};
  const gate = new Promise<void>(resolve => { allow = resolve; });
  let launched = () => {};
  const start = new Promise<void>(resolve => { launched = resolve; });
  const provider = new Provider(storage, { envKey: sentinel, transport: async (url, init) => {
    if (String(init?.body).includes('civil_resident_v1')) {
      calls++;
      if (calls === 2) launched();
      await gate;
    }
    return fakeResponses(url, init);
  } });
  try {
    const simulation = new Simulation(storage, provider, () => now);
    await provider.test('probe');
    const run = simulation.create({ ...saveInput, mode: 'live', rules: [] });
    simulation.play(run.id, viewer, 1, 500);
    await start;
    now = 10_001;
    assert.throws(() => simulation.renew(run.id, viewer, 1), /no active/);
    allow();
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(calls, 2);
    assert.equal(simulation.projection(run.id).playing, false);
    assert.equal(simulation.projection(run.id).revision, 0);
    simulation.stopAll();
  } finally { storage.close(); }
});

test('restart recovers accepted outputs, retains unseen attempt reserves, and never repeats effects', async () => {
  const root = mkdtempSync(join(tmpdir(), 'civil-recovery-')), path = join(root, 'world.sqlite');
  let store = new Store(path);
  try {
    const firstProvider = new Provider(store, { envKey: sentinel, transport: fakeResponses });
    const firstProcess = new Simulation(store, firstProvider);
    const run = firstProcess.create({ ...saveInput, mode: 'live', rules: [] });
    const { prepareScene } = await import('../packages/sim/index.ts');
    const { decision, operation } = await import('../packages/scenarios/scripted.ts');
    const prepared = prepareScene(store.scene(run.id, 0)!.state, 1);
    store.pending(run.id, { scene: 1, minute: 0, stage: 'decisions-pending', turns: prepared.turns, rulings: {} });
    const ari = prepared.turns.find(turn => turn.actor === 'ari')!;
    const bryn = prepared.turns.find(turn => turn.actor === 'bryn')!;
    const accepted = store.reserve(run.id, 'resident', ari.id, 8500);
    store.settle(accepted, { status: 'accepted', cost: 7650, result: decision('Recovered message.', [
      operation('m', 'communicate', 'inbox', { to: ['bryn'], text: 'Saved before the process stopped.' }),
    ]) });
    store.reserve(run.id, 'resident', bryn.id, 8500);
    store.close();

    store = new Store(path);
    const newActors: string[] = [];
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.text.format.name === 'civil_resident_v1') newActors.push(JSON.parse(body.input).actor);
      return fakeResponses(url, init);
    } });
    const processAfterRestart = new Simulation(store, provider);
    assert.equal((await provider.test('after-restart')).state, 'ready');
    assert.equal(processAfterRestart.projection(run.id).playing, false);
    assert.equal((await processAfterRestart.step(run.id, viewer, 1, 0, false)).revision, 1);
    assert.deepEqual(newActors.sort(), ['cato', 'dara']);
    const world = processAfterRestart.projection(run.id).world;
    assert.equal(Object.values(world.messages).length, 1);
    assert.equal(Object.values(world.messages)[0].text, 'Saved before the process stopped.');
    assert.equal(store.frontier(run.id), null);
    assert.equal(store.usage(run.id).reserved, 8500);
    assert.equal(processAfterRestart.replay(run.id).valid, true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a saved scene-37 demo resumes through the full observation window without provider requests', async () => {
  const store = new Store(':memory:');
  let calls = 0;
  const provider = new Provider(store, { transport: async () => { calls++; throw new Error('Recorded playback reached the provider.'); } });
  try {
    const initial = new Simulation(store, provider);
    const id = 'riverbank-demo';
    for (let revision = initial.run(id).head; revision < 37; revision++) {
      await initial.step(id, viewer, revision + 1, revision, false);
    }
    const saved = initial.projection(id);
    assert.equal(saved.revision, 37);
    assert.equal(saved.world.minute, 2547);

    const upgraded = new Simulation(store, provider);
    assert.equal(upgraded.projection(id).hash, saved.hash);
    assert.equal(upgraded.status(id).completionReason, null);
    await upgraded.step(id, viewer, 1, 37, false);
    assert.equal(upgraded.projection(id).revision, 38);
    let generation = 1;
    while (!upgraded.status(id).complete) {
      const { revision } = upgraded.status(id);
      await upgraded.step(id, viewer, ++generation, revision, false);
    }
    assert.equal(upgraded.status(id).completionReason, 'horizon');
    assert.equal(upgraded.projection(id).world.minute, saved.world.horizon);
    assert.equal(upgraded.replay(id).valid, true);
    assert.equal(calls, 0);
  } finally { store.close(); }
});

test('provider smoke uses a separate save and its three counted attempts replay', async () => {
  const instance = buildServer({ database: ':memory:', transport: fakeResponses, envKey: sentinel });
  try {
    const { token } = (await instance.app.inject({ url: '/api/v1/session', headers: { host } })).json();
    const headers = { host, origin: 'http://' + host, 'x-civil-session': token };
    const commandId = randomUUID();
    const smoke = () => instance.app.inject({ method: 'POST', url: '/api/v1/provider/smoke', headers, payload: { commandId } });
    const report = (await smoke()).json().result;
    assert.equal(report.passed, true);
    assert.equal(report.attempts, 3);
    assert.equal(report.usage.purposes.probe, 1);
    assert.equal(report.usage.purposes.resident, 2);
    assert.equal(instance.simulation.replay(report.run).valid, true);
    assert.equal(instance.simulation.run('riverbank-demo').head, 13);
    assert.equal((await smoke()).json().disposition, 'duplicate');
    assert.equal(instance.store.usage(null).attempted, 3);
  } finally { await instance.app.close(); }
});

test('portable import replays v1 input instead of trusting exported world state or usage', async () => {
  const store = new Store(':memory:');
  try {
    const { importRecording } = await import('../packages/store/portable.ts');
    const simulation = new Simulation(store, new Provider(store, { transport: fakeResponses }));
    const original = simulation.export('riverbank-demo');
    const imported = importRecording(store, { ...original, world: { forged: true }, events: [] });
    assert.equal(imported.mode, 'scripted');
    assert.equal(imported.head, original.run.head);
    assert.equal(simulation.projection(imported.id).hash, original.scenes.at(-1)!.hash);
    assert.equal(store.usage(imported.id).attempted, 0);
    const damaged = structuredClone(original);
    damaged.scenes[1].hash = '0'.repeat(64);
    assert.throws(() => importRecording(store, damaged), /Replay does not reproduce scene 1/);
    assert.equal(store.list().filter(run => !run.id.startsWith('starter-')).length, 2);
  } finally { store.close(); }
});

test('replay detects edited journal descriptions and stored scene state independently', () => {
  const store = new Store(':memory:');
  try {
    const simulation = new Simulation(store, new Provider(store));
    const run = store.fork('riverbank-demo', 1, 'Replay evidence', 'scripted');
    assert.equal(simulation.replay(run.id).valid, true);

    const writeEvent = store.db.prepare('UPDATE journal SET data=? WHERE run=? AND scene=1 AND seq=0');
    const event = store.sceneEvents(run.id, 1)[0];
    writeEvent.run(JSON.stringify({ ...event, detail: 'Edited detail' }), run.id);
    const edited = simulation.replay(run.id);
    assert.equal(edited.valid, false);
    assert.equal(edited.scenes[1].eventMatch, false);
    assert.equal(edited.scenes[1].journal, edited.scenes[1].expected);

    writeEvent.run(JSON.stringify(event), run.id);
    const scene = store.scene(run.id, 1)!;
    scene.state.actors.ari.name = 'Edited actor';
    store.db.prepare('UPDATE scenes SET data=? WHERE run=? AND number=1').run(JSON.stringify(scene), run.id);
    const altered = simulation.replay(run.id);
    assert.equal(altered.valid, false);
    assert.notEqual(altered.scenes[1].stored, altered.scenes[1].expected);
    assert.equal(altered.scenes[1].actual, altered.scenes[1].expected);
  } finally { store.close(); }
});

test('equivalent renamed trials reuse one counted referee ruling through the live scheduler', async () => {
  const store = new Store(':memory:');
  try {
    const { baseline } = await import('../packages/sim/index.ts');
    const { initialWorld } = await import('../packages/scenarios/index.ts');
    const { decision, operation } = await import('../packages/scenarios/scripted.ts');
    const { structured } = await import('./fixtures/responses.ts');
    let referee = 0;
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.text.format.name === 'civil_referee_v1') { referee++; return fakeResponses(url, init); }
      if (body.text.format.name !== 'civil_resident_v1') return fakeResponses(url, init);
      const view = JSON.parse(body.input);
      if (view.actor !== 'bryn' || view.minute > 28) return structured(decision('Observe.'));
      return structured(decision('Try this material combination.', [
        operation('trial', 'propose', 'bank', { kind: 'wattle_trial', material: 'reeds', text: view.minute ? 'Renamed weir screen' : 'First screen' }),
      ]));
    } });
    const simulation = new Simulation(store, provider);
    const world = initialWorld('river-042');
    world.actors.bryn.carrying.clay = 2;
    world.lots['clay:clay'].quantity -= 2;
    const run = store.create({ ...saveInput, mode: 'live', seed: world.seed, variant: world.variant, rules: [] }, [baseline(world)]);
    await provider.test('precedent-probe');
    for (let revision = 0; revision < 2; revision++) await simulation.step(run.id, viewer, revision + 1, revision, false);
    const projection = simulation.projection(run.id);
    assert.equal(referee, 1);
    assert.equal(store.usage(run.id).purposes.referee, 1);
    assert.deepEqual(Object.values(projection.world.projects).map(project => project.name), ['First screen', 'Renamed weir screen']);
    assert.equal(new Set(Object.values(projection.world.projects).map(project => project.ruling)).size, 1);
    assert.ok(projection.events.some(event => event.title === 'Reused a precedent'));
    assert.equal(simulation.replay(run.id).valid, true);
  } finally { store.close(); }
});

test('journal write failure rolls back the scene, revision, and frontier together', async () => {
  const store = new Store(':memory:');
  try {
    const simulation = new Simulation(store, new Provider(store, { transport: fakeResponses }));
    const run = simulation.create({ ...saveInput, rules: [] });
    store.db.exec("CREATE TRIGGER fail_test_journal BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT, 'injected journal failure'); END");
    await assert.rejects(simulation.step(run.id, viewer, 1, 0, false), /injected journal failure/);
    assert.equal(simulation.run(run.id).head, 0);
    assert.equal(store.scene(run.id, 1), null);
    assert.equal(store.events(run.id, 1).length, 0);
    store.db.exec('DROP TRIGGER fail_test_journal');
    assert.equal((await simulation.step(run.id, viewer, 2, 0, false)).revision, 1);
    assert.equal(simulation.replay(run.id).valid, true);
  } finally { store.close(); }
});
