// Phase 5 and 6 payloads shaped like docs/settlement-v1-api.md (people, eras, moments, fork options), for viewer tests.
import type { ErasResponse, ForkOptions, Moment, MomentIndexResponse, MomentKind, MomentsResponse, PeopleResponse, PlacesResponse, Scenario } from '../../packages/contracts/settlement.ts';
import { founders } from './settlement-api.ts';

export const people: PeopleResponse = {
  revision: 310, year: 50, season: 0,
  people: [
    { id: 'ari', name: 'Ari', born: -34, age: 84, alive: false, died: 47, generation: 1, household: 'h-ari', householdName: "Ari's household", seat: null, roles: [],
      values: ['keeping promises'], temperament: 'careful planner', skills: [{ name: 'carpentry', level: 3, teacher: null, teacherName: null, year: 0 }],
      parents: [], children: ['sef'], heirTo: [] },
    { id: 'lin', name: 'Lin', born: -31, age: 81, alive: false, died: 40, generation: 1, household: 'h-ari', householdName: "Ari's household", seat: null, roles: [],
      values: [], temperament: '', skills: [], parents: [], children: ['sef'], heirTo: [] },
    { id: 'sef', name: 'Sef', born: 12, age: 38, alive: true, died: null, generation: 2, household: 'h-ari', householdName: "Ari's household", seat: 'seat-1', roles: ['store keeper'],
      values: ['fairness'], temperament: 'steady', skills: [{ name: 'carpentry', level: 2, teacher: 'ari', teacherName: 'Ari', year: 28 }],
      parents: ['ari', 'lin'], children: ['ona'], heirTo: [] },
    { id: 'ona', name: 'Ona', born: 39, age: 11, alive: true, died: null, generation: 3, household: 'h-ari', householdName: "Ari's household", seat: null, roles: [],
      values: [], temperament: '', skills: [{ name: 'weaving', level: 1, teacher: 'bryn', teacherName: 'Bryn', year: 48 }], parents: ['sef'], children: [], heirTo: ['seat-1'] },
    { id: 'bryn', name: 'Bryn', born: -41, age: 91, alive: true, died: null, generation: 1, household: 'h-bryn', householdName: "Bryn's household", seat: 'seat-2', roles: ['maintainer'],
      values: ['security'], temperament: 'cautious', skills: [{ name: 'weaving', level: 4, teacher: null, teacherName: null, year: 0 }], parents: [], children: [], heirTo: [] },
  ],
  seats: [
    { id: 'seat-1', holder: 'sef', holderName: 'Sef', heir: 'ona', heirName: 'Ona',
      history: [{ holder: 'ari', from: 0, to: 47, reason: 'founder' }, { holder: 'sef', from: 47, to: null, reason: 'named heir' }] },
    { id: 'seat-2', holder: 'bryn', holderName: 'Bryn', heir: null, heirName: null, history: [{ holder: 'bryn', from: 0, to: null, reason: 'founder' }] },
  ],
  households: [
    { id: 'h-ari', name: "Ari's household", zone: 'high-ground', home: 'place:1:1', members: ['ari', 'lin', 'sef', 'ona'], living: 2, seat: 'seat-1', food: 6.5, short: false },
    { id: 'h-bryn', name: "Bryn's household", zone: 'riverbank', home: null, members: ['bryn'], living: 1, seat: 'seat-2', food: 2, short: true },
  ],
  defaults: [{ id: 'rule:default:seat', kind: 'role', text: 'When a holder dies with no named heir, the eldest adult of the household takes the seat',
    terms: null, parties: [], places: [], zone: null, start: 0, end: null, thread: null, revisions: [] }],
};

export const eras: ErasResponse = {
  revision: 610, year: 50,
  eras: [
    { era: 0, from: 0, to: 24, complete: true, title: 'Years 0 to 24: the raised grain store', summary: 'Built the raised grain store (year 1, thread:1:1).',
      highlights: [
        { record: 'place:3:1', kind: 'place', year: 1, season: 2, text: 'Raised grain store built by Ari and Bryn', significance: 9.5, decided: true },
        { record: 'event:6:1', kind: 'event', year: 7, season: 1, text: 'Spring flood', significance: 5, decided: false },
      ],
      counts: { built: 6, damaged: 2, abandoned: 1, rules: 3, threads: 41, births: 4, deaths: 1, successions: 0, events: 3 },
      narration: { title: 'The store above the water', summary: 'They raised the store after the low cache flooded.', cites: ['thread:1:1', 'place:3:1'] } },
    { era: 1, from: 25, to: 49, complete: true, title: 'Years 25 to 49: a new holder', summary: 'Sef took seat-1 (year 47).',
      highlights: [{ record: 'seat-1', kind: 'succession', year: 47, season: 0, text: 'Sef took seat-1 after Ari', significance: 8, decided: true }],
      counts: { built: 2, damaged: 1, abandoned: 1, rules: 1, threads: 20, births: 3, deaths: 2, successions: 1, events: 2 }, narration: null },
  ],
};

const place = { id: 'place:3:1', name: 'Raised grain store', archetype: 'store' as const, zone: 'high-ground', position: [6.1, -10.4] as [number, number] };
const base = { scene: 41, season: 0, places: [], people: [], lines: [], thread: null, event: null, project: null, durationMs: 0 };
/** One moment per recorded kind (`momentKinds`). */
export const momentsByKind: Record<MomentKind, Moment> = {
  build: { ...base, id: 'place:3:1@8', kind: 'build', record: 'place:3:1', year: 1, title: 'Raised grain store built',
    places: [{ ...place, before: null, after: { status: 'in_use', condition: 1 } }], people: [{ id: 'ari', name: 'Ari', household: 'h-ari', part: 'builder' }], durationMs: 6000 },
  repair: { ...base, id: 'place:3:1@90', kind: 'repair', record: 'place:3:1', year: 9, title: 'Store repaired',
    places: [{ ...place, before: { status: 'damaged', condition: .4 }, after: { status: 'in_use', condition: .9 } }] },
  damage: { ...base, id: 'event:9:1@95', kind: 'damage', record: 'event:9:1', year: 10, title: 'storm on the high ground', event: 'event:9:1' },
  flood: { ...base, id: 'event:4:0:1@41', kind: 'flood', record: 'event:4:0:1', year: 4, title: 'flood on the river meadow', event: 'event:4:0:1',
    places: [{ id: 'place:9:1', name: 'Barley field', archetype: 'field', zone: 'river-meadow', position: [-10.2, 8.1], before: { status: 'in_use', condition: .97 }, after: { status: 'damaged', condition: .32 } }],
    people: [{ id: 'cato', name: 'Cato', household: 'h-cato', part: 'owner' }], durationMs: 6000 },
  abandon: { ...base, id: 'place:5:2@200', kind: 'abandon', record: 'place:5:2', year: 20, title: 'Reed landing abandoned' },
  gathering: { ...base, id: 'thread:1:1@1', kind: 'gathering', record: 'thread:1:1', year: 0, title: 'build a raised grain store', thread: 'thread:1:1',
    people: [{ id: 'ari', name: 'Ari', household: 'h-ari', part: 'speaker' }, { id: 'bryn', name: 'Bryn', household: 'h-bryn', part: 'speaker' }],
    lines: [
      { from: 'ari', name: 'Ari', kind: 'open', text: 'The low cache flooded. Let us raise a store on the high ground.', year: 0, season: 0, thread: 'thread:1:1' },
      { from: 'bryn', name: 'Bryn', kind: 'accept', text: 'I will cut the posts.', year: 0, season: 0, thread: 'thread:1:1' },
    ] },
  dispute: { ...base, id: 'thread:4:2@50', kind: 'dispute', record: 'thread:4:2', year: 5, title: 'who may draw from the store', thread: 'thread:4:2',
    lines: [{ from: 'cato', name: 'Cato', kind: 'counter', text: 'Everyone carried the posts.', year: 5, season: 3, thread: 'thread:4:2' }] },
  succession: { ...base, id: 'seat-1@300', kind: 'succession', record: 'seat-1', year: 47, title: 'Sef took seat-1 after Ari',
    people: [{ id: 'ari', name: 'Ari', household: 'h-ari', part: 'outgoing' }, { id: 'sef', name: 'Sef', household: 'h-ari', part: 'heir' }] },
  arrival: { ...base, id: 'event:12:1@120', kind: 'arrival', record: 'event:12:1', year: 12, title: 'newcomers from upriver' },
  departure: { ...base, id: 'person:kel@130', kind: 'departure', record: 'kel', year: 13, title: 'Kel left the settlement' },
  birth: { ...base, id: 'sef@48', kind: 'birth', record: 'sef', year: 12, title: 'Sef was born' },
  death: { ...base, id: 'ari@300', kind: 'death', record: 'ari', year: 47, title: 'Ari died' },
  teaching: { ...base, id: 'sef:carpentry@220', kind: 'teaching', record: 'sef', year: 28, title: 'Ari taught Sef carpentry' },
};
export const momentIndex: MomentIndexResponse = { revision: 610, markers: [momentsByKind.gathering, momentsByKind.build, momentsByKind.flood, momentsByKind.succession]
  .map(({ id, kind, record, scene, year, season, title }) => ({ id, kind, record, scene, year, season, title })) };
export const moments: MomentsResponse = { revision: 610, year: null, record: 'place:3:1', moments: [momentsByKind.build, momentsByKind.repair] };

export const forkOptions: ForkOptions = {
  revision: 40, year: 4, season: 0,
  people: [{ id: 'cato', name: 'Cato', seat: 'seat-3', values: ['independence', 'trade'], temperament: 'restless, quick to argue', skills: [{ name: 'fishing', level: 3 }] }],
  hazard: 'normal',
  projects: [{ id: 'project:9:1', object: 'a barley field', status: 'building', odds: { success: 55, partial: 30, failure: 15 } }],
  threads: [{ id: 'thread:4:2', topic: 'who may draw from the store', status: 'parked', tier: 'contested' }],
};

/** Places at year 0 and year 25 for the generation diff. */
export const placesYear0: PlacesResponse = { revision: 4, year: 0, season: 3, places: [
  { id: 'place:3:1', name: 'Raised grain store', archetype: 'store', zone: 'high-ground', position: [6.1, -10.4], status: 'building', condition: 1, capacity: 40, owners: [], access: null, built: null, threads: 1 },
  { id: 'place:1:1', name: "Ari's house", archetype: 'dwelling', zone: 'high-ground', position: [-4, -8], status: 'in_use', condition: .95, capacity: 6, owners: [], access: null, built: null, threads: 0 },
  { id: 'place:2:1', name: 'Low cache', archetype: 'store', zone: 'riverbank', position: [2, 8], status: 'in_use', condition: .6, capacity: 10, owners: [], access: null, built: null, threads: 0 },
  { id: 'place:5:2', name: 'Reed landing', archetype: 'dock', zone: 'riverbank', position: [3, 9.5], status: 'in_use', condition: .8, capacity: 4, owners: [], access: null, built: null, threads: 1 },
  { id: 'place:6:1', name: 'Well', archetype: 'water', zone: 'clearing', position: [0, 0], status: 'in_use', condition: .9, capacity: 8, owners: [], access: null, built: null, threads: 0 },
] };
export const placesYear25: PlacesResponse = { revision: 200, year: 25, season: 0, places: [
  { ...placesYear0.places[0], status: 'in_use', condition: .9, access: 'rule:3:2' },
  { ...placesYear0.places[1], condition: .6 },
  { ...placesYear0.places[3], status: 'damaged', condition: .3 },
  { ...placesYear0.places[4], condition: .5 },
  { id: 'place:8:1', name: 'Hall', archetype: 'hall', zone: 'clearing', position: [1, 1], status: 'in_use', condition: 1, capacity: 20, owners: [], access: null, built: null, threads: 2 },
  { id: 'place:8:2', name: 'Planned shrine', archetype: 'shrine', zone: 'clearing', position: [2, 2], status: 'planned', condition: 1, capacity: 2, owners: [], access: null, built: null, threads: 1 },
] };

/** A function, so the import cycle with settlement-api.ts resolves before `founders` is read. */
export const scenarios = (): Scenario[] => [{ id: 'starter-1', title: 'Test starter', description: 'Fixture starting conditions', variant: 'riverbank',
  setup: { years: 100, hazard: 'harsh', founders: founders.map(founder => ({ ...founder, name: founder.name + ' T' })) } }];
