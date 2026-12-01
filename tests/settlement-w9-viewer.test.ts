import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { World, WorldEvent } from '../packages/contracts/index.ts';
import type { EraHighlight, PersonSummary, HouseholdSummary } from '../packages/contracts/settlement.ts';
import { eraHighlights, markerOf, shownMomentKind, spreadAcross, teachingTitle } from '../packages/sim/settlement-read.ts';
import { kindOf } from '../packages/sim/settlement-history.ts';
import {
  beatsUpTo, buildingStyle, compareYear, fieldPlots, firstOfKinds, householdMarkers, kindRoofs, momentCaption, momentFocus, momentLabel, momentPhase, momentSpots,
  momentTemplate, roofColors, settlementPaths, villagerLayout,
} from '../apps/viewer/play.ts';

// Wave 9 viewer: the map shows what changed between generations, moments play on the map, era summaries cover the
// whole era, and the beat list follows the year slider.

// ---------------------------------------------------------------- era highlights cover the era

const highlight = (year: number, significance: number, record = 'r' + year): EraHighlight => ({ record, kind: 'thread', year, season: 0, text: 't' + year, significance, decided: true });

test('era highlights break near-ties toward years not yet told, so years 50 to 74 are not told only through 50 to 56', () => {
  // Eight equally ranked early threads and three later ones a little lower: the old ranking (ties to the earliest) kept
  // only years 50 to 56 in the top five.
  const items = [50, 51, 52, 53, 54, 55, 56, 56].map(year => highlight(year, 7)).concat([highlight(67, 6.5), highlight(70, 6.2), highlight(74, 6.1)]);
  const top = spreadAcross(items, 5);
  assert.equal(top[0].year, 50, 'the most significant (earliest of the tied) still leads');
  assert.ok(top.some(item => item.year >= 67), 'a late highlight within the tie band is told');
  assert.ok(Math.max(...top.map(item => item.year)) - Math.min(...top.map(item => item.year)) >= 17, 'the five span the era');
  // A clearly more significant highlight still wins over spread.
  const clear = spreadAcross([highlight(50, 12), highlight(51, 11), highlight(70, 6)], 2);
  assert.deepEqual(clear.map(item => item.year), [50, 51]);
});

/** A small world: era 2 (years 50 to 74) has routine early builds and, in year 67, the first workshop with a new resource. */
function eraWorld(): World {
  const place = (id: string, built: number, kind: string, name: string, project: string | null = 'project:' + id) => ({ id, name, archetype: kind === 'basic-workshop' ? 'workshop' : 'store', zone: 'z',
    position: [0, 0] as [number, number], status: 'in_use', condition: 1, capacity: 0, owners: [{ kind: 'household', id: 'h-cato' }], access: null, built, purpose: '', kind,
    project, builders: ['fencal'], maintainers: [], history: [{ year: built, season: 0, kind: 'built', text: 'Built', threads: [] }] });
  const places = Object.fromEntries([
    ...[50, 51, 52, 53, 54, 55, 56].map(year => place('place:s' + year, year, 'wood-food-store', 'Food store')),
    place('place:w67', 67, 'basic-workshop', 'Place of my own'),
  ].map(item => [item.id, item]));
  return {
    places, threads: {}, settlementRules: {}, settlementEvents: {}, settlementProjects: {},
    people: { fencal: { id: 'fencal', name: 'Fencal', household: 'h-cato', born: 30, died: null, left: null, alive: true } },
    households: { 'h-cato': { id: 'h-cato', name: "Cato's household" } },
    codexKinds: {
      'wood-food-store': { id: 'wood-food-store', name: 'Wood food store', renderFamily: 'store', description: 'A raised timber store for food.', createdBy: 'founding' },
      'basic-workshop': { id: 'basic-workshop', name: 'Basic workshop', renderFamily: 'workshop', description: 'A small craft space for tools.', createdBy: 'project:place:w67' },
    },
    codexResources: { tools: { id: 'tools', name: 'Tools', createdBy: 'project:place:w67' } },
    codexRevisions: {
      r1: { id: 'r1', entry: { register: 'codexKinds', id: 'wood-food-store' }, change: 'created', year: 6, season: 0, by: 'x', reason: '', version: 1 },
      r2: { id: 'r2', entry: { register: 'codexKinds', id: 'basic-workshop' }, change: 'created', year: 67, season: 0, by: 'x', reason: '', version: 1 },
      r3: { id: 'r3', entry: { register: 'codexResources', id: 'tools' }, change: 'created', year: 67, season: 0, by: 'x', reason: '', version: 1 },
    },
    settlement: { seats: {}, clock: { year: 76, season: 3 }, settings: { years: 100 } },
  } as unknown as World;
}

test('the first place of a newly written kind leads its era and carries the new resource; routine builds do not crowd it out', () => {
  const world = eraWorld();
  const { highlights } = eraHighlights(world, 2);
  const workshop = highlights.find(item => item.record === 'place:w67')!;
  assert.ok(workshop, 'the year-67 workshop is a highlight');
  assert.match(workshop.text, /the first Basic workshop, a new kind of place; new resource: Tools/);
  assert.equal(highlights[0].record, 'place:w67', 'the invention outranks seven routine food stores');
  assert.equal(highlights.filter(item => /new kind of place|new resource/i.test(item.text)).length, 1, 'kind and resource are told once, through the place');
  // The kind ref the map draws from knows when the kind was written.
  const ref = kindOf(world, world.places!['place:w67'] as never)!;
  assert.equal(ref.since, 67);
  assert.equal(ref.invented, true);
});

// ---------------------------------------------------------------- moments: consistent labels, who taught whom

test('a teach agreement plays and lists as teaching, and a completed teaching says who taught whom', () => {
  assert.equal(shownMomentKind('dispute', 'Thread agreed: teach masonry'), 'teaching');
  assert.equal(shownMomentKind('gathering', 'Thread agreed: teach healing'), 'teaching');
  assert.equal(shownMomentKind('dispute', 'Thread agreed: build more winter shelter'), 'dispute');
  assert.equal(shownMomentKind('gathering', 'anything', 'teach'), 'teaching');
  const event = { scene: 480, minute: 54 * 4, title: 'Thread agreed: teach masonry', moment: { kind: 'dispute', record: 'thread:475:10' } } as unknown as WorldEvent;
  assert.equal(markerOf(event).kind, 'teaching', 'the slider index uses the same label as the player and list');
  assert.equal(teachingTitle('Completed: masonry', [{ name: 'Nerin', part: 'speaker' }, { name: 'Kaga', part: 'subject' }, { name: 'Ista', part: 'subject' }]),
    'Completed: masonry · Nerin taught Kaga and Ista masonry');
  assert.equal(teachingTitle('Thread agreed: teach masonry', [{ name: 'Nerin', part: 'party' }]), 'Thread agreed: teach masonry');
  // The player, the list and the slider show one label: the recorded kind.
  assert.equal(momentTemplate({ kind: 'teaching', lines: [] }), 'teaching');
  assert.equal(momentLabel({ kind: 'teaching' }), 'Teaching');
  assert.equal(momentLabel({ kind: 'build', source: 'codex' }), 'New kind of place');
});

test('a moment on the map: focus, spots, phases and captions', () => {
  const people = [{ id: 'nerin', part: 'speaker' as const }, { id: 'kaga', part: 'subject' as const }, { id: 'ista', part: 'subject' as const }];
  const focus = momentFocus({ places: [], people: people.map(item => ({ ...item, name: item.id, household: 'h' })) }, [{ id: 'nerin', x: 2, z: 2 }, { id: 'kaga', x: 4, z: 2 }]);
  assert.deepEqual(focus, [3, 2], 'no place: the centre of the people in it');
  assert.deepEqual(momentFocus({ places: [{ position: [9, -4] }] as never, people: [] }, []), [9, -4]);
  const spots = momentSpots('teaching', people, [0, 0]);
  assert.deepEqual(spots.get('nerin'), [0, 1.6], 'the teacher stands in the middle');
  const learner = spots.get('kaga')!;
  assert.ok(Math.hypot(learner[0], learner[1]) > 2, 'learners stand around');
  const dispute = momentSpots('dispute', people, [0, 0]);
  assert.ok(dispute.get('nerin')![0] < 0 && dispute.get('kaga')![0] > 0, 'two sides face off');
  assert.equal(momentPhase(.1).stage, 'gather');
  assert.equal(momentPhase(.5).stage, 'act');
  assert.equal(momentPhase(.95).stage, 'settle');
  const frames = [{ caption: 'open' }, { caption: 'Nerin', speaker: 'Nerin', line: 'Watch the joint.' }, { caption: 'done' }];
  assert.equal(momentCaption(frames, 0).caption, 'open');
  assert.equal(momentCaption(frames, .5).line, 'Watch the joint.');
  assert.equal(momentCaption(frames, 1).caption, 'done');
});

// ---------------------------------------------------------------- the map shows what changed

const kind = (id: string, name: string, description: string, since = 0) => ({ id, name, description, family: 'dwelling' as const, since, invented: since > 0 });

test('places look different by family and by kind; inventions are marked for an era; size grows with capacity', () => {
  const dwelling = buildingStyle({ archetype: 'dwelling', capacity: 3, name: 'Riverside dwelling', kind: kind('river-dwelling', 'Riverside dwelling', 'A small founding shelter of timber') });
  const store = buildingStyle({ archetype: 'store', capacity: 8, name: 'Food store', kind: kind('wood-food-store', 'Wood food store', 'A simple raised timber store for keeping household food dry', 6) });
  const workshop = buildingStyle({ archetype: 'workshop', capacity: 0, name: 'Place of my own', kind: kind('basic-workshop', 'Basic workshop', 'A small craft space for making tools', 67) }, 70);
  assert.equal(store.raised, true, 'a raised store stands on posts');
  assert.equal(store.decoration, 'sacks', 'a food store shows sacks');
  assert.equal(workshop.decoration, 'smoke');
  assert.equal(workshop.roofStyle, 'flat');
  assert.equal(dwelling.material, 'timber');
  assert.equal(buildingStyle({ archetype: 'workshop', capacity: 0, name: 'x', kind: kind('mason', 'Mason yard', 'A yard of cut stone') }).material, 'stone');
  assert.ok(store.size > dwelling.size, 'capacity 8 is larger than capacity 3');
  assert.equal(workshop.invented, true, 'written in year 67, shown as new in year 70');
  assert.equal(buildingStyle({ archetype: 'workshop', capacity: 0, name: 'Place of my own', kind: kind('basic-workshop', 'Basic workshop', 'tools', 67) }, 95).invented, false, 'an era later it is ordinary');
  // Roof colours: one per kind, distinct, and a kind written later never recolours an earlier one.
  const early = [{ archetype: 'dwelling', name: 'a', kind: kind('river-dwelling', 'Riverside dwelling', 'x') }, { archetype: 'store', name: 'b', kind: kind('store-shed', 'Store shed', 'y') },
    { archetype: 'store', name: 'c', kind: kind('wood-food-store', 'Wood food store', 'z', 6) }, { archetype: 'dwelling', name: 'd', kind: kind('high-ground-shelter', 'High-ground shelter', 'w', 9) }];
  const late = [...early, { archetype: 'workshop', name: 'e', kind: kind('basic-workshop', 'Basic workshop', 'v', 67) }, { archetype: 'workshop', name: 'f', kind: kind('repair-corner', 'Repair corner', 'u', 67) },
    { archetype: 'workshop', name: 'g', kind: null }];
  const before = kindRoofs(early), after = kindRoofs(late);
  for (const [key, color] of before) assert.equal(after.get(key), color, key + ' keeps its colour');
  assert.equal(new Set(after.values()).size, after.size, 'every kind has its own roof colour');
  assert.ok([...after.values()].every(color => (roofColors as readonly number[]).includes(color)));
  // The invention mark goes on the first place of the kind only.
  const firsts = firstOfKinds([{ id: 'p2', built: 70, status: 'in_use', kind: { id: 'basic-workshop' } }, { id: 'p1', built: 67, status: 'in_use', kind: { id: 'basic-workshop' } }]);
  assert.deepEqual([...firsts], ['p1']);
});

test('paths join every place in use and wear with age; fields lie beside food stores', () => {
  const place = (id: string, x: number, z: number, built: number, status = 'in_use', archetype = 'dwelling', name = 'Shelter') =>
    ({ id, position: [x, z] as [number, number], status, archetype, built, name, kind: null }) as never;
  const places = [place('a', 0, 0, 0), place('b', 4, 0, 0), place('c', 4, 5, 40), place('d', 20, 20, 1, 'abandoned'), place('e', 8, 0, 50, 'in_use', 'store', 'Food store')];
  const paths = settlementPaths(places, 76);
  assert.equal(paths.length, 3, 'a spanning tree over the four standing places (the ruin is left out)');
  const old = paths.find(item => [item.from, item.to].sort().join() === 'a,b')!, young = paths.find(item => [item.from, item.to].includes('c'))!;
  assert.ok(old.wear > young.wear, 'a path walked since year 0 is more worn than one from year 40');
  assert.equal(settlementPaths(places.slice(0, 2), 76).length, 1);
  assert.deepEqual(fieldPlots(places).map(plot => plot.id), ['e'], 'one plot beside the food store');
});

const person = (id: string, household: string, age = 30): PersonSummary => ({ id, name: id, born: 0, age, alive: true, died: null, generation: 1, household, householdName: household,
  seat: null, roles: [], values: [], temperament: '', skills: [], parents: [], children: [], heirTo: [] });
const house = (id: string, home: string | null): HouseholdSummary => ({ id, name: id + "'s household", zone: 'z', home, members: [], living: 0, seat: null, food: 1, short: false });

test('people live at their household\'s dwellings, not in one ring; each household has a marker sized by its people', () => {
  const dwelling = (id: string, x: number, owner: string) => ({ id, position: [x, 0] as [number, number], archetype: 'dwelling' as const, status: 'in_use' as 'in_use' | 'abandoned', capacity: 3, owners: [{ kind: 'household' as const, id: owner }] });
  const places = [dwelling('home', 0, 'cato'), dwelling('second', 10, 'cato'), dwelling('third', 20, 'cato'), dwelling('bryn-home', -20, 'bryn'),
    { ...dwelling('ruin', 30, 'cato'), status: 'abandoned' as const }];
  const people = [...Array.from({ length: 9 }, (_, n) => person('c' + n, 'cato')), person('b0', 'bryn'), person('b1', 'bryn', 8)];
  const villagers = villagerLayout(people, [house('cato', 'home'), house('bryn', 'bryn-home')], places, {});
  const near = (x: number) => villagers.filter(item => item.household === 'cato' && Math.abs(item.x - x) < 3).length;
  assert.deepEqual([near(0), near(10), near(20), near(30)], [3, 3, 3, 0], 'three per dwelling, none at the ruin');
  assert.ok(villagers.filter(item => item.household === 'bryn').every(item => Math.abs(item.x + 20) < 3));
  const markers = householdMarkers([house('cato', 'home'), house('bryn', 'bryn-home')], villagers, places);
  assert.deepEqual(markers.map(item => [item.id, item.living, item.dwellings]), [['cato', 9, 3], ['bryn', 2, 1]]);
  assert.ok(Math.abs(markers[0].x - 10) < 1.5, 'the marker sits at the centre of the household\'s homes');
});

test('the map compares with a year at least ten years back, and the beat list follows the slider', () => {
  assert.equal(compareYear(76), 50);
  assert.equal(compareYear(50), 25);
  assert.equal(compareYear(67), 50);
  assert.equal(compareYear(25), 0);
  assert.equal(compareYear(3), 0);
  const beats = [{ year: 10 }, { year: 50 }, { year: 76 }];
  assert.deepEqual(beatsUpTo(beats, 50).map(beat => beat.year), [10, 50]);
});
