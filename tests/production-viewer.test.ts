import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EraSummary, MomentMarker, PersonSummary } from '../packages/contracts/settlement.ts';
import type { BeatView } from '../packages/sim/settlement-beats-read.ts';
import { beatMilestone, collectMilestones, comingOfAge, eraBands, markerMilestone, momentEffect, nextMilestone, passedMilestone, peakPopulation, previousMilestone, thinMilestones } from '../apps/viewer/milestones.ts';
import { parseRoute } from '../apps/viewer/router.ts';
import { prose, seatLabel } from '../apps/viewer/display.ts';
import { runTitle, storyLine } from '../apps/viewer/gallery.ts';
import { Crowd, landHeight, riverBank } from '../apps/viewer/scene3d.ts';
import { ground } from '../apps/viewer/terrain.ts';

const marker = (id: string, kind: MomentMarker['kind'], year: number, title: string, scene = year * 8): MomentMarker => ({ id, kind, record: id.split('@')[0], scene, year, season: 0, title });
const person = (id: string, born: number, generation: number, died: number | null = null): PersonSummary => ({ id, name: id, born, age: 0, alive: died === null, died, generation,
  household: 'h-a', householdName: 'A', seat: null, roles: [], values: [], temperament: '', skills: [], parents: [], children: [], heirTo: [] });

test('markers become milestones by what they are: deaths play a lantern, successions a banner, a worn-down riverside house is not a flood', () => {
  const taught = new Set<string>();
  assert.equal(markerMilestone(marker('tam@17', 'death', 2, 'Tam died'), taught)?.effect, 'lantern');
  assert.equal(markerMilestone(marker('seat-4@129', 'succession', 15, 'Joss holds seat-4'), taught)?.effect, 'banner');
  assert.equal(markerMilestone(marker('p@1', 'abandon', 3, 'Failed: food store'), taught)?.effect, 'collapse');
  const worn = markerMilestone(marker('place:x@19', 'damage', 2, "Riverside dwelling of Cato's household is worn down"), taught);
  assert.equal(worn?.kind, 'damage');
  assert.equal(markerMilestone(marker('e@3', 'damage', 4, 'Flood reached the low houses'), taught)?.kind, 'flood');
  // Gatherings are milestones only when they set a rule; teachings only the first time a skill is passed on.
  assert.equal(markerMilestone(marker('t@1', 'gathering', 4, 'Thread agreed: plant beans'), taught), null);
  assert.equal(markerMilestone(marker('t@2', 'gathering', 4, 'Thread agreed: set rule food store care'), taught)?.effect, 'council');
  assert.equal(markerMilestone(marker('t@3', 'teaching', 5, 'Completed: masonry · Noros taught Raar masonry'), taught)?.kind, 'teaching');
  assert.equal(markerMilestone(marker('t@4', 'teaching', 6, 'Completed: masonry · Raar taught Ulka masonry'), taught), null);
});

test('beats add inventions (played as the build that raised the kind) and coming-of-age rites', () => {
  const beat = (kind: string, records: string[], summary: string): BeatView => ({ id: kind + ':' + records.join(','), kind, category: 'economy', year: 9, season: 0, records, people: [], summary } as unknown as BeatView);
  const invention = beatMilestone(beat('new_kind', ['high-ground-shelter', 'project:78:4'], 'A kind the world had never seen: High-ground shelter.'))!;
  assert.equal(invention.kind, 'invention');
  assert.equal(invention.record, 'project:78:4');
  assert.deepEqual(invention.fallbacks, ['high-ground-shelter', invention.id]);
  assert.equal(invention.title, 'A new kind of building: High-ground shelter');
  assert.equal(beatMilestone(beat('ritual_coming_of_age', ['thread:1'], 'A custom was founded as Ulka came of age.'))?.effect, 'coming_of_age');
  assert.equal(beatMilestone(beat('rare_verb', ['thread:2'], 'x')), null);
});

test('comings of age are derived for later generations who reached adulthood, and the timeline orders and thins them', () => {
  const people = [person('founder', -30, 1), person('kid', 2, 2), person('lost', 3, 2, 5), person('baby', 70, 3)];
  const derived = comingOfAge(people, 76);
  assert.deepEqual(derived.map(item => item.person?.id), ['kid']);
  const list = collectMilestones([marker('b@1', 'birth', 2, 'kid was born'), marker('d@2', 'death', 50, 'founder died')], [], people, 76);
  assert.deepEqual(list.map(item => item.year), [...list.map(item => item.year)].sort((a, b) => a - b));
  assert.equal(nextMilestone(list, 0)?.year, 50);
  assert.equal(previousMilestone(list, 76)?.year, 50);
  assert.equal(passedMilestone(list, 0, 60)?.kind, 'death');
  assert.equal(passedMilestone(list, 60, 10), null);
  const many = Array.from({ length: 40 }, (_, n) => ({ ...list[0], id: 'x' + n, year: n % 4, weight: n === 7 ? 5 : 1 }));
  const thin = thinMilestones(many, 40, 10, 2);
  assert.ok(thin.length < many.length);
  assert.ok(thin.some(item => item.weight === 5));
});

test('era bands use the narrator title unless it only restates the span', () => {
  const era = (n: number, title: string | null): EraSummary => ({ era: n, from: n * 25, to: n * 25 + 24, complete: true, title: 'local', summary: 'records', highlights: [],
    counts: { built: 0, damaged: 0, abandoned: 0, rules: 0, threads: 0, births: 0, deaths: 0, successions: 0, events: 0 },
    narration: title === null ? null : { title, summary: 'told', cites: [] } as unknown as EraSummary['narration'] });
  const bands = eraBands([era(0, null), era(1, 'Era 1: Building, rules, and store disputes'), era(2, 'Era 1 summary (years 25–49)')]);
  assert.deepEqual(bands.map(band => band.title), ['The founding years', 'Building, rules, and store disputes', 'Years 50 to 74']);
});

test('effects for moments opened without a milestone, routes, titles and the story line', () => {
  assert.equal(momentEffect({ kind: 'birth', title: 'Ulos was born' }), 'birth');
  assert.equal(momentEffect({ kind: 'build', title: 'Smokehouse built' }, 'glow'), 'glow');
  assert.equal(momentEffect({ kind: 'build', title: 'x' , source: 'codex' }), 'invention');
  assert.deepEqual(parseRoute('#/run/abc-1?year=25'), { page: 'run', id: 'abc-1' });
  assert.deepEqual(parseRoute('#/studio/abc'), { page: 'studio', id: 'abc' });
  assert.deepEqual(parseRoute(''), { page: 'gallery' });
  assert.equal(runTitle({ id: 'x', label: 'Study: baseline study-1' }), 'Study-1');
  assert.equal(runTitle({ id: 'x', label: 'Study: baseline study-1' }, { titles: { x: 'The High Ground' }, stories: {}, order: [] }), 'The High Ground');
  const line = storyLine({ year: 76, season: 3, horizon: 100, founders: 4, households: 3, living: 61, peak: 61, peakYear: 76, generations: 4, standing: 38, ruins: 4,
    kinds: [{ name: 'a', family: 'dwelling', standing: 3, invented: false }, { name: 'b', family: 'store', standing: 2, invented: true }], births: 75, deaths: 19 });
  assert.equal(line, 'Four founders grew to 61 people over 4 generations. 38 buildings stand after 76 years, and 4 lie in ruins. They came up with a new kind of building: the b.');
  assert.deepEqual(peakPopulation([{ born: 0, died: 10, left: null }, { born: 5, died: null, left: null }], 20), { peak: 2, year: 5 });
});

test('the scene is deterministic: land under places matches the map ground, walkers are a function of time', () => {
  for (const [x, z] of [[0, 0], [-5, 4], [12, -3]]) assert.equal(landHeight(x, z), ground(x, z));
  for (const [x, z] of [[10, -8], [20, -15], [-8, -19]]) assert.ok(Math.abs(landHeight(x, z) - ground(x, z)) < .2, 'hill relief stays within a step of the map ground');
  for (const x of [-20, 0, 20]) assert.ok(landHeight(x, riverBank(x) + 2) < -.5, 'the river bed is below the water');
  const walker = { id: 'a', color: '#fff', child: false, elder: false, home: [0, 0] as [number, number], work: [10, 0] as [number, number], seed: .3 };
  assert.deepEqual(Crowd.at(walker, 7.5), Crowd.at(walker, 7.5));
  const path = Array.from({ length: 30 }, (_, n) => Crowd.at(walker, n));
  assert.ok(path.some(at => at.x > 5), 'an adult reaches work');
  assert.ok(path.some(at => at.x === 0), 'and is home part of the day');
  assert.equal(Crowd.at({ ...walker, elder: true }, 9).x, 0);
});

test('recorded prose reads cleanly for visitors: citation lists, record ids, seat ids and a stray foreign word are tidied', () => {
  assert.equal(prose('A rule let Sela keep a shelter. [event:75:0:3, thread:723:6, seat-1, rule:757:89]'), 'A rule let Sela keep a shelter.');
  assert.equal(prose('In year 68 Osyr took seat-2 as a named heir.'), 'In year 68 Osyr took council seat 2 as a named heir.');
  assert.equal(prose('Written by the world for project:17:1.'), 'Written by the world for a project.');
  assert.equal(prose('Ena built a shelter. Households would размест themselves. Ari built a store.'), 'Ena built a shelter. Ari built a store.');
  assert.equal(prose('Steady wood stores (year 20).'), 'Steady wood stores (year 20).');
  assert.equal(prose(null), '');
  assert.equal(seatLabel('seat-3'), 'Council seat 3');
  assert.equal(seatLabel('elder'), 'elder');
});
