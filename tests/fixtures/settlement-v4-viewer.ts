// Stream D: a small hand-built settlement for the v4 viewer tests (codex kinds in several render families, people across
// generations, a stalled site, a compiled institution, a recorded moment). It starts from the frozen rules '3' founding
// so it does not depend on the live engine while other streams change it; the records are then written by hand.
import type { Scene, World, WorldEvent } from '../../packages/contracts/index.ts';
import type { CodexRevision, KindEntry, Person, Place, Resource, SettlementProject, Technique } from '../../packages/contracts/settlement.ts';
import { grainStoreSetup } from '../../packages/scenarios/grain-store.ts';
import { baseline } from '../../packages/sim/index.ts';
import { initialSettlement } from '../../packages/sim/settlement-r3/index.ts';

export const fixtureSeed = 'v4-viewer';
const kind = (id: string, name: string, renderFamily: KindEntry['renderFamily'], description: string, patch: Partial<KindEntry> = {}): KindEntry => ({
  id, name, renderFamily, description, cost: [{ resource: 'timber', amount: 4 }], labor: 6, seasons: 2, upkeep: [{ resource: 'timber', amount: 1 }], wear: .01,
  capacity: 10, holds: [], inputs: [], outputs: [], relieves: [], vulnerability: { flood: 1 }, createdBy: 'project:' + id, version: 1, ...patch,
});
export const fixtureKinds: KindEntry[] = [
  kind('longhouse', 'Longhouse', 'dwelling', 'A long timber house shared by two families.', { relieves: ['shelter'], capacity: 12 }),
  kind('reed-hut', 'Reed hut', 'dwelling', 'A small round hut of bundled reeds.', { relieves: ['shelter'], capacity: 4 }),
  kind('smokehouse', 'Smokehouse', 'workshop', 'Fish and meat hung over slow smoke.', { inputs: [{ resource: 'timber', amount: 1 }, { resource: 'fish', amount: 2 }], outputs: [{ resource: 'smoked-fish', amount: 2 }], relieves: ['food'] }),
  kind('cistern', 'Stone cistern', 'water', 'A lined pit that keeps rainwater.', { relieves: ['water'], holds: ['water'] }),
  kind('weir', 'Fish weir', 'dock', 'Stakes across the shallows that trap fish.', { outputs: [{ resource: 'fish', amount: 3 }], relieves: ['food'] }),
  kind('memorial-stone', 'Memorial stone', 'shrine', 'A standing stone where the founders are remembered.'),
];
const resources: Resource[] = [
  { id: 'fish', name: 'fish', zones: ['riverbank'], regrowth: 2, spoilage: .3, createdBy: 'founding', version: 1 },
  { id: 'smoked-fish', name: 'smoked fish', zones: [], regrowth: 0, spoilage: .02, createdBy: 'project:smokehouse', version: 1, description: 'Keeps through winter.' },
];
const techniques: Technique[] = [{ id: 'smoking', name: 'Smoking', unlocks: ['smokehouse'], improves: { kinds: ['smokehouse'], skills: ['cooking'] }, createdBy: 'project:smokehouse', version: 1 }];

/** The fixture world at year 30: six kinds standing in five render families, one stalled site, three generations. */
export function fixtureWorld(): { early: World; late: World; events: WorldEvent[] } {
  const early = initialSettlement(fixtureSeed, { ...grainStoreSetup, years: 50, script: 'quiet' });
  const world: World = structuredClone(early);
  const s = world.settlement!;
  s.clock = { year: 30, season: 1 };
  world.minute = 30 * 4 + 1;
  const people = world.people!;
  const founders = Object.values(people).filter(person => person.seat);
  const [a, b] = founders;
  // Generations: a founder died in year 22; a child born in year 6, a grandchild born in year 27.
  people[a.id] = { ...people[a.id], alive: false, died: 22 };
  const child: Person = { ...structuredClone(people[b.id]), id: 'kel', name: 'Kel', born: 6, seat: null, parents: [b.id], children: ['tam-young'], generation: 2, values: [], skills: {} };
  const grandchild: Person = { ...structuredClone(child), id: 'tam-young', name: 'Tam the younger', born: 27, parents: ['kel'], children: [], generation: 3 };
  people.kel = child; people['tam-young'] = grandchild;
  world.households![b.household].members.push('kel', 'tam-young');
  const zones = Object.keys(s.zones);
  const places: Record<string, Place> = {}, projects: Record<string, SettlementProject> = {};
  fixtureKinds.forEach((entry, index) => {
    const id = 'place:' + (index + 2) + ':1', zone = zones[index % zones.length]!, [cx, cz] = s.zones[zone].center;
    const stalled = entry.id === 'memorial-stone';
    projects['project:' + entry.id] = { id: 'project:' + entry.id, verb: 'build', object: entry.name.toLowerCase(), sponsor: b.id, people: [b.id], thread: null,
      terms: { verb: 'build', object: entry.name.toLowerCase(), people: [b.id], zone, place: null, offer: null, rule: null },
      status: stalled ? 'stalled' : 'succeeded', key: entry.id, ruling: null, rejections: 0, place: id, remaining: stalled ? 2 : 0,
      started: { year: 4 + index * 3, season: 0 }, finished: stalled ? null : { year: 5 + index * 3, season: 2 }, roll: null, outcome: stalled ? null : 'success' };
    (projects['project:' + entry.id] as SettlementProject & { kind: string }).kind = entry.id;
    places[id] = { id, name: entry.name, purpose: entry.description ?? '', archetype: entry.renderFamily, zone, position: [cx + (index % 2) * 2.5, cz + 1.5],
      capacity: entry.capacity, condition: index === 1 ? .35 : .9, status: stalled ? 'planned' : index === 1 ? 'damaged' : 'in_use', exposure: s.zones[zone].exposure,
      owners: [{ kind: 'household', id: b.household }], builders: [b.id], maintainers: [], access: null, holdings: {}, yield: {}, built: stalled ? null : 5 + index * 3,
      project: 'project:' + entry.id,
      history: stalled ? [{ year: 23, season: 0, kind: 'planned', text: 'Planned by ' + b.name + ' as a solo decision', threads: [], project: 'project:' + entry.id },
        { year: 24, season: 1, kind: 'denied', text: 'Not enough stone for "memorial stone".', threads: [], project: 'project:' + entry.id }]
        : [{ year: 5 + index * 3, season: 2, kind: 'built', text: 'Built by ' + b.name, threads: [], project: 'project:' + entry.id }] };
    (places[id] as Place & { kind: string }).kind = entry.id;
  });
  world.places = { ...world.places, ...places };
  world.settlementProjects = { ...world.settlementProjects, ...projects };
  world.codexKinds = Object.fromEntries(fixtureKinds.map(entry => [entry.id, entry]));
  world.codexResources = Object.fromEntries(resources.map(entry => [entry.id, entry]));
  world.codexTechniques = Object.fromEntries(techniques.map(entry => [entry.id, entry]));
  world.codexRevisions = Object.fromEntries(fixtureKinds.map((entry, index): [string, CodexRevision] => ['codex:' + entry.id + ':1', {
    id: 'codex:' + entry.id + ':1', entry: { register: 'codexKinds', id: entry.id }, version: 1, change: 'created', by: entry.createdBy, reason: 'first ' + entry.name.toLowerCase(),
    year: 4 + index * 3, season: 0 }]));
  world.settlementRules = { ...world.settlementRules, 'rule:fish-share': { id: 'rule:fish-share', kind: 'custom', text: 'Each household gives some fish to the eldest each winter',
    compiled: { who: 'every household', what: 'gives fish to the eldest', amount: 'some', when: 'each winter', breach: 'raised at the next gathering',
      effects: [], acceptedBy: [a.id, b.id] },
    terms: null, parties: [a.id, b.id], places: [], zone: null, start: 18, end: null, thread: null, revisions: [{ year: 18, season: 3, thread: null, text: 'Each household gives some fish to the eldest each winter' }] } };
  const smokehouse = Object.values(places).find(place => (place as Place & { kind: string }).kind === 'smokehouse')!;
  const events: WorldEvent[] = [{ id: 'e:1', scene: 1, minute: smokehouse.built! * 4 + 2, category: 'work', title: 'Smokehouse built', detail: 'Built by ' + b.name, causes: [],
    change: {}, links: [smokehouse.id], subject: smokehouse.id, moment: { kind: 'build', record: smokehouse.id, people: [{ id: b.id, part: 'builder' }] } } as unknown as WorldEvent];
  return { early, late: world, events };
}

/** Two scenes: the founding and the hand-built year 30 (with its moment event). Not replayable: for read routes and the viewer only. */
export function fixtureScenes(): Scene[] {
  const { early, late, events } = fixtureWorld();
  return [baseline(early), { ...baseline(late, 1), events }];
}
