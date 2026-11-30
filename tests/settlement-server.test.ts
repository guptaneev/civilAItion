import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { PlaceDetail, PlacesResponse, ThreadDetail } from '../packages/contracts/settlement.ts';
import { grainStoreSeed, grainStoreSetup, playScripted } from '../packages/scenarios/grain-store.ts';
import { placeHistory } from '../packages/sim/settlement-history.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import type { Recorded } from './fixtures/settlement.ts';

const host = '127.0.0.1:4310';
async function harness(log?: Recorded[]) {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(undefined, { log }), fixtures: true });
  const { app } = built;
  const get = async <T>(url: string) => { const response = await app.inject({ url: '/api/v1' + url, headers: { host } }); assert.equal(response.statusCode, 200, response.body); return response.json() as T; };
  const session = await get<{ token: string }>('/session');
  const headers = { host, origin: 'http://' + host, 'x-civil-session': session.token, 'content-type': 'application/json' };
  const post = (route: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1' + route, headers, payload: { ...payload, commandId: randomUUID() } });
  return { ...built, get, post };
}
const settings = (mode: 'scripted' | 'live') => ({ label: 'Grain store', seed: grainStoreSeed, mode, variant: 'riverbank', policy: 'selective', cap: 2000,
  engine: 'settlement-v1', settlement: grainStoreSetup });

test('the server runs the scripted grain-store scenario and exposes place history and linked threads', async () => {
  const { app, get, post, simulation } = await harness();
  try {
    assert.equal((await post('/saves', { ...settings('scripted'), setup: { days: 3, residents: {} } })).statusCode, 409, 'a settlement run takes no legacy setup');
    const created = await post('/saves', settings('scripted'));
    assert.equal(created.statusCode, 200, created.body);
    const run = created.json().result;
    assert.equal(run.engine, 'settlement-v1');
    assert.equal(run.settlement.founders[3].name, 'Ilse');
    const founders = await get<{ founders: unknown[] }>('/settlement/founders');
    assert.equal(founders.founders.length, 4);
    let generation = 1, expected = 0;
    while (!simulation.status(run.id).complete) {
      const result = await simulation.step(run.id, randomUUID(), generation++, expected, false);
      assert.equal(result.blocked, false);
      expected = result.revision;
    }
    assert.equal((await get<{ valid: boolean }>('/saves/' + run.id + '/replay')).valid, true);
    const places = await get<PlacesResponse>('/saves/' + run.id + '/places');
    const store = places.places.find(place => place.archetype === 'store')!;
    assert.ok(store.threads >= 2);
    const early = await get<PlacesResponse>('/saves/' + run.id + '/places?year=1');
    assert.ok(early.year <= 1, 'a year resolves to the last scene at or before it');
    assert.equal(early.places.filter(place => place.archetype === 'field').length, 0, 'the fields are not there yet in year 1');
    const detail = await get<PlaceDetail>('/saves/' + run.id + '/places/' + encodeURIComponent(store.id));
    const built = detail.history.find(line => line.kind === 'built')!;
    const changed = detail.history.find(line => line.kind === 'rule' && /changed/.test(line.text))!;
    assert.match(built.text, /rolled success/);
    assert.ok(detail.threads.some(item => item.id === built.threads[0] && item.role === 'built'));
    assert.ok(detail.threads.some(item => item.id === changed.threads[0] && item.role === 'rule'));
    const thread = await get<ThreadDetail>('/saves/' + run.id + '/threads/' + encodeURIComponent(changed.threads[0]));
    assert.equal(thread.thread.status, 'agreed');
    assert.ok(thread.messages.every(message => Number.isInteger(message.scene)));
    assert.ok(thread.revisions.every(revision => typeof revision.text === 'string'));
    assert.equal(thread.people.cato, 'Cato');
    const missing = await app.inject({ url: '/api/v1/saves/' + run.id + '/places/nowhere', headers: { host } });
    assert.equal(missing.statusCode, 404);
    const compared = await get<{ metrics: { places: number } }[]>('/saves/' + run.id + '/compare?other=' + run.id);
    assert.ok(compared[0].metrics.places >= 3);
  } finally { await app.close(); }
});

test('a live settlement run through the fake provider matches the offline story, records spend buckets and parallelizes rounds', async () => {
  const log: Recorded[] = [];
  const { app, post, simulation, store, provider } = await harness(log);
  try {
    await provider.connect(sentinel, false, 'connect');
    assert.equal((await provider.test('probe')).state, 'ready');
    const created = await post('/saves', settings('live'));
    assert.equal(created.statusCode, 200, created.body);
    const run = created.json().result;
    assert.equal(run.spendCap, 25_000_000);
    assert.equal(store.usage(null).spendLimit >= 25_000_000, true, 'the installation allowance was raised to cover the run cap');
    let generation = 1, expected = 0;
    while (!simulation.status(run.id).complete) {
      const result = await simulation.step(run.id, randomUUID(), generation++, expected, false);
      assert.equal(result.blocked, false, result.reason);
      expected = result.revision;
    }
    assert.equal(simulation.replay(run.id).valid, true);
    const live = store.scene(run.id, store.run(run.id)!.head)!.state;
    const offline = playScripted(grainStoreSeed, grainStoreSetup).at(-1)!.state;
    const lines = (world: typeof live) => placeHistory(world, Object.values(world.places!).find(place => place.archetype === 'store')!.id)!.history.map(line => line.kind + ':' + line.text);
    assert.deepEqual(lines(live), lines(offline), 'the provider path tells the same story as the scripted path');
    const names = new Set(log.map(entry => entry.name));
    assert.ok(names.has('civil_resident_turn_v1') && names.has('civil_world_ruling_v1') && names.has('civil_world_turn_v1'));
    assert.ok(provider.peak >= 3 && provider.peak <= 4, 'a four-resident round ran in parallel (peak ' + provider.peak + ')');
    const buckets = store.bucketSpend(store.run(run.id)!.lineage);
    assert.ok(buckets['era-0'].calls > 20);
    const attempts = store.attemptsForRun(run.id);
    assert.ok(attempts.every(attempt => attempt.reasoning === 300 && ['era-0', 'exempt'].includes(String(attempt.bucket))), 'era spend, plus the exempt pool for coming of age and handovers');
    assert.equal(store.usage(null).purposes.world, attempts.filter(attempt => attempt.purpose === 'world').length);
  } finally { await app.close(); }
});
