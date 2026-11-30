import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { ErasResponse, ForkOptions, MomentIndexResponse, MomentsResponse, PeopleResponse, PlacesResponse, ScenariosResponse } from '../packages/contracts/settlement.ts';
import { grainStoreSeed, grainStoreSetup } from '../packages/scenarios/grain-store.ts';
import { settlementTransport } from './fixtures/settlement.ts';

const host = '127.0.0.1:4310';
async function harness() {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(), fixtures: true });
  const { app } = built;
  const get = async <T>(url: string) => { const response = await app.inject({ url: '/api/v1' + url, headers: { host } }); assert.equal(response.statusCode, 200, url + ': ' + response.body); return response.json() as T; };
  const session = await get<{ token: string }>('/session');
  const headers = { host, origin: 'http://' + host, 'x-civil-session': session.token, 'content-type': 'application/json' };
  const post = (route: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1' + route, headers, payload: { ...payload, commandId: randomUUID() } });
  const finish = async (id: string) => {
    let generation = 1, expected = built.store.run(id)!.head;
    while (!built.simulation.status(id).complete) {
      const result = await built.simulation.step(id, randomUUID(), generation++, expected, false);
      assert.equal(result.blocked, false, result.reason);
      expected = result.revision;
    }
  };
  return { ...built, get, post, finish };
}
const settings = { label: 'Grain store', seed: grainStoreSeed, mode: 'scripted', variant: 'riverbank', policy: 'selective', cap: 2000, engine: 'settlement-v1',
  settlement: { ...grainStoreSetup, narrator: true } };

test('people, eras, moments and the moment index read a finished scripted run', async () => {
  const { app, get, post, finish } = await harness();
  try {
    const run = (await post('/saves', settings)).json().result;
    await finish(run.id);
    const people = await get<PeopleResponse>('/saves/' + run.id + '/people');
    const ari = people.people.find(person => person.id === 'ari')!;
    assert.equal(ari.generation, 1);
    assert.equal(ari.householdName, "Ari's household");
    assert.ok(ari.skills.some(skill => skill.name === 'carpentry'));
    assert.equal(people.seats.length, 4);
    assert.ok(people.seats.every(seat => seat.history.length >= 1));
    assert.ok(people.households.every(house => 'home' in house));
    assert.equal(people.defaults[0].id, 'rule:succession');
    const early = await get<PeopleResponse>('/saves/' + run.id + '/people?year=0');
    assert.equal(early.year, 0);
    assert.ok(early.people.every(person => person.born <= 0));
    const eras = await get<ErasResponse>('/saves/' + run.id + '/eras');
    assert.equal(eras.eras.length, 1);
    const era = eras.eras[0];
    assert.equal(era.complete, true);
    assert.ok(era.highlights.length >= 3 && era.highlights.every(item => item.record));
    assert.ok(era.highlights.some(item => item.kind === 'place' && item.decided), 'a resident decision is among the highlights');
    // The prose dates each highlight; the record ids live on the highlights (the viewer links them), not in the text.
    assert.match(era.summary, /\(year \d+\)\./);
    assert.doesNotMatch(era.summary, /place:|thread:/);
    assert.ok(era.narration, 'the optional narrator text is recorded at the horizon');
    assert.ok(era.narration!.cites.length > 0);
    const places = await get<PlacesResponse>('/saves/' + run.id + '/places');
    const store = places.places.find(place => place.archetype === 'store')!;
    assert.equal(typeof store.built, 'number');
    const flood = await get<MomentsResponse>('/saves/' + run.id + '/moments?year=4');
    const moment = flood.moments.find(item => item.kind === 'flood')!;
    assert.ok(moment, flood.moments.map(item => item.kind).join(','));
    assert.ok(moment.places.some(place => place.before?.status === 'in_use' && place.after?.status === 'damaged'), 'the flooded field before and after');
    assert.ok(moment.people.some(person => person.id === 'cato'));
    assert.ok(moment.durationMs >= 3000 && moment.durationMs <= 8000);
    const forStore = await get<MomentsResponse>('/saves/' + run.id + '/moments?record=' + encodeURIComponent(store.id));
    assert.ok(forStore.moments.some(item => item.kind === 'build'));
    const dispute = forStore.moments.find(item => item.kind === 'dispute' || item.kind === 'gathering');
    assert.ok(dispute && dispute.lines.length >= 2, 'a thread moment carries the recorded lines');
    assert.ok(dispute!.lines.every(line => line.name && line.text && line.thread));
    const index = await get<MomentIndexResponse>('/saves/' + run.id + '/moments/index');
    assert.ok(index.markers.length >= 5);
    assert.ok(index.markers.every(marker => marker.scene <= index.revision && marker.id.includes('@')));
    const all = await get<MomentsResponse>('/saves/' + run.id + '/moments');
    assert.equal(all.moments.length, index.markers.length);
  } finally { await app.close(); }
});

test('fork from here: fix an outcome, change a founder or the hazard; each fork replays exactly', async () => {
  const { app, get, post, finish, store } = await harness();
  try {
    const run = (await post('/saves', { ...settings, settlement: grainStoreSetup })).json().result;
    await finish(run.id);
    const scenes = store.sceneIndex(run.id, store.run(run.id)!.head);
    let at = -1, project = '';
    for (const scene of scenes) {
      const options = await get<ForkOptions>('/saves/' + run.id + '/fork-options?at=' + scene.number);
      const building = options.projects.find(item => /grain store/.test(item.object));
      if (building) { at = scene.number; project = building.id; break; }
    }
    assert.ok(at > 0, 'the store is awaiting its ruling or building at some scene');
    const forked = await post('/saves/' + run.id + '/forks/settlement', { at, label: 'What if the store failed', mode: 'scripted', change: { kind: 'outcome', project, outcome: 'failure' } });
    assert.equal(forked.statusCode, 200, forked.body);
    const fork = forked.json().result;
    assert.deepEqual(fork.fork, { parent: run.id, at, change: { kind: 'outcome', project, outcome: 'failure' } });
    await finish(fork.id);
    assert.equal((await get<{ valid: boolean }>('/saves/' + fork.id + '/replay')).valid, true);
    const first = store.scene(fork.id, at + 1)!;
    assert.equal(first.input.settlement!.fork!.kind, 'outcome');
    assert.ok(store.sceneEvents(fork.id, at + 1).some(event => /^Fork change/.test(event.title)));
    const forkStore = (await get<PlacesResponse>('/saves/' + fork.id + '/places')).places.find(place => /grain store/i.test(place.name))!;
    assert.equal(forkStore.status, 'abandoned');
    const founder = await post('/saves/' + run.id + '/forks/settlement', { at: 0, label: 'A gentler Cato', mode: 'scripted', change: { kind: 'founder', person: 'cato', temperament: 'gentle and patient', values: ['peace with the neighbours'] } });
    assert.equal(founder.statusCode, 200, founder.body);
    assert.equal(founder.json().result.settlement.founders[2].temperament, 'gentle and patient');
    await finish(founder.json().result.id);
    assert.equal(store.scene(founder.json().result.id, 1)!.state.people!.cato.temperament, 'gentle and patient');
    const hazard = await post('/saves/' + run.id + '/forks/settlement', { at: 2, label: 'Harsh', mode: 'scripted', change: { kind: 'hazard', hazard: 'harsh' } });
    assert.equal(hazard.statusCode, 200, hazard.body);
    await finish(hazard.json().result.id);
    assert.equal(store.scene(hazard.json().result.id, 3)!.state.settlement!.settings.hazard, 'harsh');
    const bad = await post('/saves/' + run.id + '/forks/settlement', { at: 1, label: 'Bad', mode: 'scripted', change: { kind: 'outcome', project: 'project:999:1', outcome: 'success' } });
    assert.equal(bad.statusCode, 409);
    assert.equal(bad.json().code, 'invalid_fork');
    const plain = await post('/saves/' + run.id + '/forks', { at: 3, label: 'Plain copy', mode: 'scripted' });
    assert.equal(plain.statusCode, 200, plain.body);
    assert.equal(plain.json().result.fork, undefined, 'a plain fork of a settlement run copies history with no change');
    await finish(plain.json().result.id);
    assert.equal((await get<{ valid: boolean }>('/saves/' + plain.json().result.id + '/replay')).valid, true);
  } finally { await app.close(); }
});

test('starter scenarios are served as starting conditions', async () => {
  const { app, get, post } = await harness();
  try {
    const { scenarios } = await get<ScenariosResponse>('/settlement/scenarios');
    assert.deepEqual(scenarios.map(item => item.id), ['riverbank', 'terraced-bank', 'divided-founders']);
    const created = await post('/saves', { ...settings, settlement: { ...scenarios[1].setup, years: 2 } });
    assert.equal(created.statusCode, 200, created.body);
    const bad = await post('/saves', { ...settings, settlement: { ...scenarios[1].setup, terrain: 'nowhere' } });
    assert.equal(bad.statusCode, 409);
  } finally { await app.close(); }
});

test('a settlement export imports after replay, and recorded starters load for players with no key', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { importSettlement } = await import('../packages/store/portable.ts');
  const { loadSettlementRecordings } = await import('../apps/server/simulation.ts');
  const { app, post, finish, simulation, store } = await harness();
  try {
    const run = (await post('/saves', settings)).json().result;
    await finish(run.id);
    const exported = simulation.export(run.id) as { run: Record<string, unknown>; scenes: { input: { settlement?: { turns: Record<string, { value?: { note: unknown } }> } } }[] };
    const imported = importSettlement(store, exported);
    assert.equal(imported.mode, 'recorded');
    assert.equal(store.scene(imported.id, imported.head)!.hash, store.scene(run.id, store.run(run.id)!.head)!.hash);
    const tampered = structuredClone(exported);
    const turn = Object.values(tampered.scenes[1].input.settlement!.turns)[0];
    turn.value!.note = { kind: 'hope', text: 'forged', about: null };
    assert.throws(() => importSettlement(store, tampered), /Replay does not reproduce|Recorded input differs/);
    const directory = mkdtempSync(join(tmpdir(), 'civil-recordings-'));
    writeFileSync(join(directory, 'riverbank.json'), JSON.stringify({ ...exported, run: { ...exported.run, label: 'Riverbank (recorded)' } }));
    const fresh = buildServer({ database: ':memory:', fixtures: false });
    try {
      assert.deepEqual(loadSettlementRecordings(fresh.store, directory + '/'), ['starter-riverbank']);
      const listed = fresh.store.run('starter-riverbank')!;
      assert.equal(listed.label, 'Riverbank (recorded)');
      assert.equal(fresh.simulation.status('starter-riverbank').complete, true);
    } finally { await fresh.app.close(); }
  } finally { await app.close(); }
});
