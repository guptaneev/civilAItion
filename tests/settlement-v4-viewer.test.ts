import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { BeatsResponse, CodexResponse, FeedResponse, LawsResponse, PlacesView, SettlementOptions } from '../apps/server/settlement.ts';
import type { World, WorldEvent } from '../packages/contracts/index.ts';
import type { PersonSummary, Thread, ThreadMessage } from '../packages/contracts/settlement.ts';
import { placesAt, threadTranscript } from '../packages/sim/settlement-history.ts';
import { codexAt, parseHardcodedRules, statusKey } from '../packages/sim/settlement-read.ts';
import type { MomentView } from '../packages/sim/settlement-read.ts';
import { beatsAt, syntheticMoment } from '../packages/sim/settlement-beats-read.ts';
import { beatCategoryLabels, familyTemplate, filterBeats, kindVariation, momentTemplate, momentTemplates, peopleDiff, placeVariation, villagerLayout } from '../apps/viewer/play.ts';
import { defaultSave } from '../apps/viewer/runs.ts';
import { buildSettlementSetup, draftFrom, parseTraits, traitsText } from '../apps/viewer/settlement.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { fixtureKinds, fixtureScenes, fixtureSeed, fixtureWorld } from './fixtures/settlement-v4-viewer.ts';
import { settlementTransport } from './fixtures/settlement.ts';

// ---------------------------------------------------------------- transcript dedupe

const message = (id: string, from: string, kind: ThreadMessage['kind'], text: string, season = 0): ThreadMessage => ({ id, from, kind, text, year: 1, season, revision: 1 });
const journal = (scene: number, thread: string, recent: ThreadMessage[]): WorldEvent => ({ id: 'e' + scene + recent.at(-1)!.id, scene, minute: scene, category: 'message', title: 'message', detail: '',
  causes: [], subject: thread, change: { threads: { [thread]: { recent } } } } as unknown as WorldEvent);

test('thread transcripts keep each message once and fold word-for-word restatements', () => {
  const thread = { id: 'thread:1:1', topic: 'who draws from the store', parties: ['cato', 'bryn', 'ari'], revisions: [], produced: {} } as unknown as Thread;
  const world = { threads: { [thread.id]: thread }, people: {} } as unknown as World;
  const m1 = message('thread:1:1:m1', 'cato', 'open', 'May my household draw some grain?');
  const m2 = message('thread:1:1:m2', 'bryn', 'decline', 'The grain belongs to those who built the store.');
  const m3 = message('thread:1:1:m3', 'ari', 'counter', 'Some, if you give timber for upkeep.');
  const m4 = message('thread:1:1:m4', 'bryn', 'decline', 'The grain belongs to those who built the store.', 2);
  const m5 = message('thread:1:1:m5', 'bryn', 'accept', 'Some, repaid at harvest.', 3);
  // The same message appears in several journal events (every later event carries the recent list).
  const events = [journal(1, thread.id, [m1]), journal(2, thread.id, [m1, m2]), journal(2, thread.id, [m1, m2, m3]), journal(3, thread.id, [m2, m3, m4]),
    journal(4, thread.id, [m3, m4, m5]), journal(4, thread.id, [m3, m4, m5])];
  const transcript = threadTranscript(world, thread.id, events)!;
  assert.deepEqual(transcript.messages.map(item => item.id), ['thread:1:1:m1', 'thread:1:1:m2', 'thread:1:1:m3', 'thread:1:1:m5']);
  assert.equal(transcript.messages[1].restated, 1, 'the repeated decline is folded into the first');
  assert.equal(new Set(transcript.messages.map(item => item.id)).size, transcript.messages.length);
});

// ---------------------------------------------------------------- read side on the fixture world

test('places carry their codex kind and stall state; the codex lists kinds with the action that made them', () => {
  const { late } = fixtureWorld();
  const places = placesAt(late);
  const kinded = places.filter(place => place.kind);
  assert.equal(kinded.length, fixtureKinds.length);
  assert.ok(new Set(kinded.map(place => place.kind!.family)).size >= 4, 'at least four render families');
  const stalled = places.filter(place => place.stalled);
  assert.equal(stalled.length, 1);
  assert.match(stalled[0].stalled!.reason, /Not enough stone/);
  const codex = codexAt(late);
  assert.equal(codex.kinds.length, fixtureKinds.length);
  const smokehouse = codex.kinds.find(kind => kind.id === 'smokehouse')!;
  assert.deepEqual(smokehouse.outputs, [{ resource: 'smoked-fish', amount: 2 }]);
  assert.match(smokehouse.createdByText, /build smokehouse/);
  assert.equal(smokehouse.standing, 1);
  assert.equal(codex.revisions.length, fixtureKinds.length);
  assert.ok(codex.revisions.every(revision => revision.byText && revision.name));
  assert.equal(codex.techniques[0].name, 'Smoking');
});

test('codex kinds, rules and beats get synthetic moments with a template; beats tolerate a stub detector', () => {
  const { late } = fixtureWorld();
  const kindMoment = syntheticMoment(late, 'smokehouse', 1)!;
  assert.equal(kindMoment.source, 'codex');
  assert.equal(kindMoment.family, 'workshop');
  assert.equal(kindMoment.places.length, 1);
  assert.equal(momentTemplate(kindMoment), 'build');
  assert.equal(momentTemplate({ ...syntheticMoment(late, 'memorial-stone', 1)!, places: [] }), 'invention', 'a kind with no standing place yet plays invention');
  assert.equal(momentTemplate(syntheticMoment(late, 'memorial-stone', 1)!), 'ceremony', 'a shrine-family kind plays a ceremony');
  const rule = syntheticMoment(late, 'rule:fish-share', 1)!;
  assert.equal(momentTemplate(rule), 'ceremony');
  assert.equal(syntheticMoment(late, 'nothing-like-this', 1), null);
  assert.ok(Array.isArray(beatsAt(late)));
});

test('every template is reachable, and new things always get one', () => {
  const reached = new Set<string>();
  const base = { lines: [], places: [{}] } as unknown as MomentView;
  for (const kind of ['build', 'repair', 'damage', 'flood', 'abandon', 'gathering', 'dispute', 'succession', 'arrival', 'departure', 'birth', 'death', 'teaching'] as const) reached.add(momentTemplate({ ...base, kind }));
  for (const family of Object.keys(familyTemplate)) reached.add(momentTemplate({ ...base, kind: 'build', source: 'codex', family }));
  reached.add(momentTemplate({ ...base, kind: 'build', source: 'codex', places: [] }));
  for (const category of Object.keys(beatCategoryLabels)) reached.add(momentTemplate({ ...base, kind: 'gathering', source: 'beat', beatCategory: category }));
  // An open-ended world event the templates never heard of plays the generic event template; a known hazard keeps damage.
  assert.equal(momentTemplate({ ...base, kind: 'damage', eventKind: 'locust swarm' }), 'event');
  assert.equal(momentTemplate({ ...base, kind: 'flood', eventKind: 'flood' }), 'damage');
  assert.equal(momentTemplate({ ...base, kind: 'unknown-kind' as never, places: [] }), 'event');
  assert.deepEqual([...reached].sort(), [...momentTemplates].sort());
});

test('kind variation is deterministic, differs between kinds in one family, and falls back to the place name', () => {
  assert.deepEqual(kindVariation('Longhouse', 'A long timber house'), kindVariation('Longhouse', 'A long timber house'));
  const [longhouse, hut] = fixtureKinds;
  const a = kindVariation(longhouse.name, longhouse.description), b = kindVariation(hut.name, hut.description);
  assert.notDeepEqual([a.width, a.height, a.roof, a.hue, a.decoration], [b.width, b.height, b.roof, b.hue, b.decoration]);
  for (const value of [a, b]) { assert.ok(value.width >= .8 && value.width <= 1.25); assert.ok(value.height >= .8 && value.height <= 1.3); }
  assert.deepEqual(placeVariation({ name: 'Old mill', purpose: 'grinds', kind: null }), kindVariation('Old mill', 'grinds'));
});

test('generation diff lists people born and died since the last era; villagers are aged', () => {
  const person = (id: string, born: number, died: number | null, generation: number): PersonSummary => ({ id, name: id, born, age: (died ?? 30) - born, alive: died === null, died, generation,
    household: 'h', householdName: 'H', seat: null, roles: [], values: [], temperament: '', skills: [], parents: [], children: [], heirTo: [] });
  const people = [person('old', -40, 22, 1), person('kid', 6, null, 2), person('baby', 27, null, 3), person('gone', -30, 3, 1), person('elder', -45, null, 1)];
  const diff = peopleDiff(people, 25, 30);
  assert.deepEqual(diff.born.map(item => item.id), ['baby']);
  assert.deepEqual(diff.died.map(item => item.id), []);
  assert.deepEqual(peopleDiff(people, 0, 25).died.map(item => item.id).sort(), ['gone', 'old']);
  const villagers = villagerLayout(people, [{ id: 'h', name: 'H', zone: 'z', home: null, members: [], living: 3, seat: null, food: 1, short: false }], [], { z: { center: [0, 0] } });
  assert.equal(villagers.length, 3);
  assert.ok(villagers.find(item => item.id === 'baby')!.child);
  assert.ok(villagers.find(item => item.id === 'elder')!.elder);
});

test('beat filters hide categories; the laws inventory parses Law and Plumbing rows from the doc', () => {
  const beats = [{ category: 'politics' }, { category: 'culture' }, { category: 'unusual' }];
  assert.equal(filterBeats(beats, new Set(['politics'])).length, 2);
  const { rows, counts } = parseHardcodedRules(readFileSync(new URL('../docs/hardcoded-rules.md', import.meta.url), 'utf8'));
  assert.ok(rows.length >= 40, 'every inventory row');
  assert.ok((counts.law ?? 0) > 0 && (counts.plumbing ?? 0) > 0);
  assert.ok(rows.some(row => row.id === 'A4' && statusKey(row.status) === 'plumbing'));
  assert.ok(rows.every(row => row.section.length > 0));
});

// ---------------------------------------------------------------- viewer helpers

test('the viewer opens the newest settlement run, not a legacy save', () => {
  const saves = [
    { id: 'legacy-new', engine: 'emergent-v1' as const, created: '2026-11-30T10:00:00Z' },
    { id: 'settle-old', engine: 'settlement-v1' as const, created: '2026-11-28T10:00:00Z' },
    { id: 'settle-new', engine: 'settlement-v1' as const, created: '2026-11-29T10:00:00Z' },
    { id: 'riverbank-demo', engine: 'settlement-v1' as const, created: '2026-11-30T11:00:00Z' },
  ];
  assert.equal(defaultSave(saves, null, 'riverbank-demo'), 'settle-new');
  assert.equal(defaultSave(saves, 'legacy-new', 'riverbank-demo'), 'legacy-new', 'the tab keeps what it had open');
  assert.equal(defaultSave(saves, 'deleted', null), 'riverbank-demo');
  assert.equal(defaultSave([{ id: 'only-legacy', engine: undefined, created: '2026-11-30T10:00:00Z' }], null, null), 'only-legacy');
  assert.equal(defaultSave([], null, null), '');
});

test('custom scenarios carry traits, terrain and profile; starter scenario text names no object to build', () => {
  const draft = draftFrom(scenarios[0].setup.founders, scenarios[0].setup);
  draft.terrain = 'open-plain';
  draft.profile = 'default@1';
  draft.founders[0] = { ...draft.founders[0], traits: parseTraits('risk: will gamble on a hunch\ntrust: slow to trust strangers\nbad line') } as typeof draft.founders[0];
  assert.equal(traitsText((draft.founders[0] as { traits?: Record<string, string> }).traits), 'risk: will gamble on a hunch\ntrust: slow to trust strangers');
  const setup = buildSettlementSetup(draft, 'live');
  assert.equal(setup.terrain, 'open-plain');
  assert.deepEqual(setup.profile, { id: 'default', version: '1' });
  assert.deepEqual((setup.founders[0] as { traits?: Record<string, string> }).traits, { risk: 'will gamble on a hunch', trust: 'slow to trust strangers' });
  // Founder values and temperaments are values, never a thing to build (no prompt anchoring).
  const objects = /\b(store|granary|grain store|house|hall|shrine|wall|well|mill|workshop|dock|field|barn)\b/i;
  for (const scenario of scenarios) for (const founder of scenario.setup.founders) {
    for (const text of [...founder.values, founder.temperament]) assert.doesNotMatch(text, objects, scenario.id + ': ' + text);
  }
});

// ---------------------------------------------------------------- routes

const host = '127.0.0.1:4310';
async function harness() {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(), fixtures: true });
  const get = async <T>(url: string) => { const response = await built.app.inject({ url: '/api/v1' + url, headers: { host } }); assert.equal(response.statusCode, 200, url + ': ' + response.body); return response.json() as T; };
  const run = built.store.create({ label: 'v4 viewer fixture', seed: fixtureSeed, mode: 'recorded', variant: 'riverbank', policy: 'selective', rules: [], cap: 100, engine: 'settlement-v1',
    settlement: { ...scenarios[0].setup, years: 50 } }, fixtureScenes());
  return { ...built, get, run };
}

test('read routes: places with kinds, codex, beats, synthetic moments, laws and scenario options', async () => {
  const { app, get, run } = await harness();
  try {
    const places = await get<PlacesView>('/saves/' + run.id + '/places');
    assert.equal(places.year, 30);
    assert.ok(new Set(places.places.filter(place => place.kind).map(place => place.archetype)).size >= 4);
    assert.equal(places.places.filter(place => place.stalled).length, 1);
    const early = await get<PlacesView>('/saves/' + run.id + '/places?year=0');
    assert.ok(early.places.every(place => !place.kind));
    const codex = await get<CodexResponse>('/saves/' + run.id + '/codex');
    assert.equal(codex.kinds.length, fixtureKinds.length);
    assert.ok(codex.resources.some(resource => resource.id === 'smoked-fish'));
    const beats = await get<BeatsResponse>('/saves/' + run.id + '/beats');
    assert.ok(Array.isArray(beats.beats));
    const kindMoments = await get<{ moments: MomentView[] }>('/saves/' + run.id + '/moments?record=smokehouse');
    assert.equal(kindMoments.moments[0].source, 'codex');
    const placeId = codex.kinds.find(kind => kind.id === 'smokehouse') && places.places.find(place => place.kind?.id === 'smokehouse')!.id;
    const journalMoments = await get<{ moments: MomentView[] }>('/saves/' + run.id + '/moments?record=' + encodeURIComponent(placeId!));
    assert.equal(journalMoments.moments[0].source, 'journal');
    assert.equal(journalMoments.moments[0].codexKind, 'smokehouse');
    assert.equal(journalMoments.moments[0].family, 'workshop');
    const laws = await get<LawsResponse>('/settlement/laws');
    assert.ok(laws.rows.length > 0 && (laws.counts.law ?? 0) > 0);
    const options = await get<SettlementOptions>('/settlement/options');
    assert.ok(options.terrains.some(terrain => terrain.id === 'river-bend'));
    assert.ok(options.profiles.some(profile => profile.id === 'default'));
  } finally { await app.close(); }
});

test('the live feed returns scenes after a revision, oldest first, with their moment markers', async () => {
  const { app, get, run } = await harness();
  try {
    const feed = await get<FeedResponse>('/saves/' + run.id + '/feed?after=0');
    assert.equal(feed.after, 0);
    assert.equal(feed.through, 1);
    assert.equal(feed.more, false);
    assert.deepEqual(feed.scenes.map(scene => scene.number), [1]);
    assert.equal(feed.scenes[0].markers.length, 1);
    const caughtUp = await get<FeedResponse>('/saves/' + run.id + '/feed?after=1');
    assert.equal(caughtUp.scenes.length, 0);
    assert.equal(caughtUp.through, 1);
    const bad = await app.inject({ url: '/api/v1/saves/' + run.id + '/feed?after=x', headers: { host } });
    assert.equal(bad.statusCode, 400);
  } finally { await app.close(); }
});

test('the feed follows a run as it generates (scripted steps, fake transport)', async () => {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(), fixtures: true });
  const { app, store, simulation } = built;
  try {
    const session = (await app.inject({ url: '/api/v1/session', headers: { host } })).json() as { token: string };
    const created = await app.inject({ method: 'POST', url: '/api/v1/saves', headers: { host, origin: 'http://' + host, 'x-civil-session': session.token, 'content-type': 'application/json' },
      payload: { commandId: randomUUID(), label: 'Feed', seed: 'feed-1', mode: 'scripted', variant: 'riverbank', policy: 'selective', cap: 200, engine: 'settlement-v1',
        settlement: { years: 4, hazard: 'normal', founders: scenarios[0].setup.founders, script: 'quiet' } } });
    if (created.statusCode !== 200) { assert.fail('run creation failed (engine under change by another stream?): ' + created.body); }
    const id = created.json().result.id as string;
    let seen = 0;
    for (let step = 0; step < 3; step++) {
      await simulation.step(id, randomUUID(), step + 1, store.run(id)!.head, false);
      const feed = (await app.inject({ url: '/api/v1/saves/' + id + '/feed?after=' + seen, headers: { host } })).json() as FeedResponse;
      assert.equal(feed.scenes.length, 1, 'one new scene per step');
      assert.equal(feed.scenes[0].number, seen + 1);
      seen = feed.through;
    }
  } finally { await app.close(); }
});

test('a paced live export (budget notes with allowance and exhausted) imports and replays', async () => {
  const { importSettlement } = await import('../packages/store/portable.ts');
  const { baseline, runScene } = await import('../packages/sim/index.ts');
  const { currentEngine } = await import('../packages/sim/settlement-engine.ts');
  const { scriptedSettlementInput, scripts } = await import('../packages/scenarios/grain-store.ts');
  const { digest } = await import('../packages/scenarios/index.ts');
  const built = buildServer({ database: ':memory:', transport: settlementTransport(), fixtures: true });
  try {
    const setup = { ...scenarios[0].setup, years: 2, script: 'quiet' as const };
    const scenes = [baseline(currentEngine.initialSettlement('paced-1', setup))];
    for (let number = 1; number <= 4; number++) {
      const input = { ...scriptedSettlementInput(scenes.at(-1)!.state, number, scripts.quiet), budget: { thrift: number > 2, era: 0, allowance: 5 - number, exhausted: number === 4 } };
      scenes.push(runScene(scenes.at(-1)!.state, number, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    }
    const document = { format: 'civilAItion/1', run: { engine: 'settlement-v1', settlement: setup, label: 'Paced', seed: 'paced-1', variant: 'riverbank', policy: 'selective', cap: 100, head: scenes.length - 1 },
      scenes: scenes.map(scene => ({ number: scene.number, minute: scene.minute, hash: scene.hash, input: scene.input, inputHash: digest(scene.input), journalHash: digest(scene.events) })) };
    const run = importSettlement(built.store, document);
    assert.equal(run.head, 4);
    assert.equal(built.store.scene(run.id, 4)!.hash, scenes[4].hash);
  } finally { await built.app.close(); }
});
