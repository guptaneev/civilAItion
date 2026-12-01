import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { World, WorldEvent } from '../packages/contracts/index.ts';
import type { Place, PlaceSummary, SettlementProject, Thread } from '../packages/contracts/settlement.ts';
import { displayName, neverStood, placeHistory, placesAt } from '../packages/sim/settlement-history.ts';
import { codexAt, eraHighlights, erasAt, forkOptions, momentEvents } from '../packages/sim/settlement-read.ts';
import { mergeRepeats } from '../packages/sim/settlement-beats-read.ts';
import type { BeatView } from '../packages/sim/settlement-beats-read.ts';
import { generationDiff, labelOrder, unbuiltSince, visibleLabels } from '../apps/viewer/play.ts';

// Read-side fixes found by browsing a real 25-year live run (viewer QA, wave 4): dozens of plans abandoned before they
// stood, first-person place names, repeated beats and moments, and ids in reader-facing text.

const place = (id: string, over: Partial<Place>): Place => ({ id, name: id, purpose: '', archetype: 'dwelling', zone: 'clearing', position: [0, 0], capacity: 4, condition: 1,
  status: 'in_use', exposure: 1, owners: [{ kind: 'household', id: 'h-cato' }], builders: ['cato'], maintainers: [], access: null, holdings: {}, yield: {}, built: 3,
  project: 'project:' + id, history: [], ...over } as unknown as Place);

function liveWorld(): World {
  const places: Record<string, Place> = {
    'place:camp': place('place:camp', { name: 'Riverside camp of Cato\'s household', built: 0, project: null, builders: [], kind: 'river-camp',
      history: [{ year: 0, season: 0, kind: 'built', text: 'A founding condition', threads: [] }] } as Partial<Place>),
    'place:hut': place('place:hut', { name: 'Drier place for our household to sleep', built: 6, kind: 'river-camp',
      history: [{ year: 6, season: 1, kind: 'built', text: 'Built', threads: [] }],
      maintainers: [{ by: { kind: 'household', id: 'h-cato' }, from: 6, to: null, agreement: null }] } as Partial<Place>),
    'place:ruin': place('place:ruin', { name: 'Wood store', archetype: 'store', built: 2, status: 'abandoned', condition: 0,
      history: [{ year: 2, season: 0, kind: 'built', text: 'Built', threads: [] }, { year: 9, season: 2, kind: 'abandoned', text: 'Fell into ruin', threads: [] }],
      maintainers: [{ by: { kind: 'household', id: 'h-cato' }, from: 2, to: null, agreement: null }] }),
    ...Object.fromEntries([1, 2, 3].map(n => ['place:plan' + n, place('place:plan' + n, { name: 'More shelter for our household', archetype: 'workshop', built: null, status: 'abandoned', condition: 0, capacity: 0,
      kind: 'river-camp', history: [{ year: n, season: 0, kind: 'planned', text: 'Planned', threads: [] }, { year: n + 2, season: 0, kind: 'abandoned', text: 'Abandoned: untouched for 2 years', threads: [] }] } as Partial<Place>)])),
  };
  const project = (id: string, over: Partial<SettlementProject>) => ({ id, verb: 'build', object: 'real shelter on the high ground', sponsor: 'cato', people: ['cato'], thread: null,
    status: 'stalled', ruling: null, place: null, started: null, ...over }) as unknown as SettlementProject;
  return {
    minute: 40, horizon: 100,
    settlement: { clock: { year: 10, season: 0 }, settings: { years: 25 }, seats: {}, narrations: {} },
    people: { cato: { id: 'cato', name: 'Cato', household: 'h-cato', alive: true, born: -40, died: null, skills: {} } },
    households: { 'h-cato': { id: 'h-cato', name: 'Cato\'s household', members: ['cato'], stocks: {}, unmet: 0 } },
    places,
    threads: { 'thread:5:1': { id: 'thread:5:1', topic: 'build real shelter', opened: { year: 5, season: 1 }, status: 'open', tier: 'routine', parties: ['cato'], places: [], produced: {}, rounds: 1, reopenings: { count: 0 }, charge: 0, kind: 'action' } as unknown as Thread },
    settlementProjects: {
      'project:a': project('project:a', { thread: 'thread:5:1' }),
      'project:b': project('project:b', { started: { year: 7, season: 0 } }),
      'project:c': project('project:c', { place: 'place:plan1' }),
    },
    settlementRules: {}, settlementEvents: {},
    codexKinds: { 'river-camp': { id: 'river-camp', name: 'Riverside camp', renderFamily: 'dwelling', createdBy: 'founding' } },
  } as unknown as World;
}

test('a plan abandoned before it stood is marked, and residents\' "our household" names read as the owner\'s', () => {
  const world = liveWorld();
  const views = placesAt(world);
  assert.deepEqual(views.filter(view => view.neverStood).map(view => view.id), ['place:plan1', 'place:plan2', 'place:plan3']);
  assert.equal(views.find(view => view.id === 'place:ruin')!.neverStood, false, 'a ruin that once stood is still a place');
  assert.equal(views.find(view => view.id === 'place:hut')!.name, 'Drier place for Cato\'s household to sleep');
  assert.equal(displayName(world, { name: 'Winter windbreak for our shelter', owners: [{ kind: 'household', id: 'h-cato' }] }), 'Winter windbreak for Cato\'s household\'s shelter');
  assert.equal(displayName(world, { name: 'Shared hall for our households', owners: [{ kind: 'household', id: 'h-cato' }, { kind: 'household', id: 'h-ari' }] }),
    'Shared hall for our households', 'a place with several owners keeps its recorded name');
  assert.equal(world.places!['place:hut'].name, 'Drier place for our household to sleep', 'the stored record is unchanged');
  const line = (kind: string) => ({ year: 1, season: 0, kind, text: kind, threads: [] }) as unknown as Place['history'][number];
  assert.ok(neverStood({ built: null, status: 'abandoned', history: [line('planned'), line('abandoned')] }));
  assert.ok(!neverStood({ built: null, status: 'planned', history: [line('planned')] }));
  assert.ok(!neverStood({ built: null, status: 'abandoned', history: [line('built'), line('abandoned')] }), 'an old save with no build year that once stood is a ruin');
  assert.ok(neverStood({ built: 0, status: 'abandoned', history: [], neverStood: true }), 'the wave 4 flag is read when set');
});

test('place history names owners and ends the upkeep of an abandoned place when it fell', () => {
  const world = liveWorld();
  const ruin = placeHistory(world, 'place:ruin')!;
  assert.deepEqual(ruin.ownerNames, ['Cato\'s household']);
  assert.match(ruin.maintenance[0].text, /^Kept up from year 2 to 9 by Cato's household \(abandoned in year 9\)$/);
  assert.match(placeHistory(world, 'place:hut')!.maintenance[0].text, /to now \(year 10\)/);
  assert.equal(placeHistory(world, 'place:plan1')!.neverStood, true);
});

test('eras do not count or tell never-built plans as abandoned places, and titles keep names capitalised', () => {
  const world = liveWorld();
  const { counts, highlights } = eraHighlights(world, 0);
  assert.equal(counts.abandoned, 1, 'only the ruin that stood');
  assert.ok(!highlights.some(item => item.record.startsWith('place:plan')));
  const [era] = erasAt(world);
  assert.doesNotMatch(era.summary, /place:|thread:/);
  assert.match(era.title, /^Years 0 to 24: [A-Z]/);
  // Polish: highlights read as sentences about people, with no record-speak tags.
  assert.match(era.summary, /^The settlement (began|grew|shrank|held)/);
  assert.ok(era.highlights.every(item => !/\((agreed|parked|refused)[,)]|seat-\d/.test(item.text)), 'no "(agreed, routine)" or seat ids');
  assert.ok(highlights.some(item => item.text.startsWith('Drier place for Cato\'s household')));
});

test('codex place counts skip never-built plans', () => {
  const kind = codexAt(liveWorld()).kinds.find(item => item.id === 'river-camp')!;
  assert.equal(kind.places, 2);
  assert.equal(kind.standing, 2);
});

test('fork options drop projects on abandoned sites and tell retries apart by sponsor and year', () => {
  const projects = forkOptions(liveWorld()).projects;
  assert.deepEqual(projects.map(item => item.id), ['project:a', 'project:b']);
  assert.deepEqual(projects.map(item => item.object), ['real shelter on the high ground (Cato, year 5)', 'real shelter on the high ground (Cato, year 7)']);
});

test('two events in one scene for one record give one moment marker', () => {
  const event = (seq: number, record: string, scene = 102) => ({ id: 's' + scene + ':e' + seq, scene, minute: 48, category: 'world', title: 'Abandoned site', detail: '', causes: [],
    change: {}, moment: { kind: 'abandon', record } }) as unknown as WorldEvent;
  const kept = momentEvents([event(5, 'place:camp'), event(6, 'place:camp'), event(7, 'place:hut'), event(1, 'place:camp', 103), { ...event(8, 'x'), moment: undefined } as WorldEvent]);
  assert.deepEqual(kept.map(item => item.id), ['s102:e5', 's102:e7', 's103:e1']);
});

test('a beat told several times in one year is one beat with all its records', () => {
  const beat = (id: string, year: number, summary = 'A custom was founded as Lio died.'): BeatView => ({ id, kind: 'ritual_death', category: 'culture', year, season: 3, records: [id], people: ['lio', id], summary });
  const merged = mergeRepeats([beat('thread:185:2', 22), beat('thread:186:2', 22), beat('thread:190:2', 23), beat('thread:190:3', 23), beat('thread:191:1', 23, 'Another summary.')]);
  assert.deepEqual(merged.map(item => item.id), ['thread:185:2', 'thread:190:2', 'thread:191:1']);
  assert.deepEqual(merged[0].records, ['thread:185:2', 'thread:186:2']);
  assert.deepEqual(merged[1].people, ['lio', 'thread:190:2', 'thread:190:3']);
});

const summary = (id: string, over: Partial<PlaceSummary>): PlaceSummary => ({ id, name: id, archetype: 'dwelling', zone: 'clearing', position: [0, 0], status: 'in_use', condition: 1,
  capacity: 4, owners: [], access: null, built: 1, threads: 0, ...over });

test('the generation diff counts plans given up before they stood instead of listing each', () => {
  const before = [summary('camp', { built: 0 }), { ...summary('old-plan', { status: 'abandoned', built: null }), neverStood: true }];
  const after = [summary('camp', { built: 0 }), summary('hut', { built: 7 }), { ...summary('old-plan', { status: 'abandoned', built: null }), neverStood: true },
    ...[1, 2, 3].map(n => ({ ...summary('plan' + n, { status: 'abandoned', built: null, condition: 0 }), neverStood: true })), summary('ruin', { status: 'abandoned', built: 3, condition: 0 })];
  const diff = generationDiff(before, after);
  assert.deepEqual(diff.map(entry => entry.id + ':' + entry.kind), ['hut:new', 'ruin:abandoned']);
  assert.equal(unbuiltSince(before, after), 3);
});

test('map labels: selected first, standing before founding camps before ruins, and overlapping labels are hidden', () => {
  const places = [summary('ruin', { status: 'abandoned', built: 2 }), { ...summary('camp', { built: 0 }), founding: true }, summary('hall', { capacity: 12 }), summary('hut', { capacity: 3 })];
  assert.deepEqual(labelOrder(places).map(item => item.id), ['hall', 'hut', 'camp', 'ruin']);
  assert.deepEqual(labelOrder(places, 'ruin').map(item => item.id), ['ruin', 'hall', 'hut', 'camp']);
  const box = (id: string, x: number, y: number, inView = true) => ({ id, inView, x, y, w: 100, h: 16 });
  const shown = visibleLabels([box('hall', 0, 0), box('hut', 50, 8), box('camp', 0, 40), box('ruin', 300, 0, false)]);
  assert.deepEqual([...shown], ['hall', 'camp']);
});
