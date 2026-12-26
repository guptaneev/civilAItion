import { planModel } from '../agency/claude-plan.ts';
import type { FounderProfile, SeatAgent, SettlementSetup } from '../contracts/settlement.ts';
import { scenarioById } from '../scenarios/settlement-scenarios.ts';
import { digest } from '../scenarios/index.ts';

// civilAItion Bench v1: the whole experiment in one file. A cell is one run: a model (or four) playing the residents of one
// frozen founding world, with a fixed referee. Every cell shares the same caps, reasoning and narrator, so two cells differ
// only in what their ids say. Order here is priority: the queue (queue.ts) starts cells of a pool in this order.

/** Who pays and what limits a cell: the shared weekly plan window, the plan's separate Fable window, or API dollars. */
export type Pool = 'plan' | 'fable' | 'api';
export type Route = 'plan' | 'api';
export type Patch = 'cooperative' | 'individualist';
export type Cell = {
  id: string;
  /** Every block that counts this run. A run two blocks need exists once and is listed under both. */
  blocks: string[];
  pool: Pool; priority: number; years: number; scenario: string; seed: number;
  /** One agent per founding seat, in founder order. */
  agents: SeatAgent[];
  /** Who plays the world, compiles rules and narrates, and who pays for it. Fixed here: a missing key blocks a cell, it never changes its route. */
  referee: { model: string; route: Route };
  /** What differs from the core setup, if anything. */
  hazard?: SettlementSetup['hazard']; talk?: false; founders?: Patch;
  /** The year play ends, when that is before the horizon `years` the run is set up and paced for. */
  until?: number;
};

const id = (name: string) => planModel(name)!;
export const models = { haiku: id('haiku'), sonnet: id('sonnet'), opus: id('opus'), fable: id('fable') };
export const scenarioOrder = ['divided-founders', 'riverbank', 'terraced-bank'] as const;
export const seeds = [1, 2, 3, 4, 5] as const;
/** The run seed behind a seed number; the same for every cell of a world. */
export const runSeed = (seed: number) => 'bench-' + seed;
/** PLUMBING B1: the same for every cell, whatever its length or model: the run-budget stop (pacing dollars, not real ones) and the reasoning setting. */
export const shared = { spendCap: 25_000_000, narrator: true, reasoning: { resident: 'hybrid' as const } };
/** The behaviour profile of every world and run, pinned: a later default must not change half of the grid. */
export const benchProfile = { id: 'default', version: '19' };
/** The strategy of a resident with no special prompt. */
export const plain = 'plain';
export const coreYears = 50;

/** What the sweep may use. Dollars are real API dollars over every run, the referee calls of plan runs and the foundings included. */
export const limits = {
  /** Runs at once: plan and Fable runs share the first, API runs have the second to themselves. */
  planRuns: 4, apiRuns: 10,
  /** Of the plan slots, how many Fable may hold while other plan runs wait: none, the Haiku runs come first. */
  fableRuns: 0,
  /** API-pool runs stop starting here: the same line as everything else, now that only scripted runs are left in that pool. */
  apiPoolDollars: 185,
  /** Everything that calls the API stops here. The credit is $200 and cannot grow; the rest is a margin for calls already under way. */
  apiDollars: 185,
  /** Dollars set aside for a run before it starts: for 50 years of API residents, and for a referee alone. About half is expected to be used. */
  residentReserve: 4, refereeReserve: { [models.haiku]: 1 } as Record<string, number>,
  /** Nothing starts in a pool whose weekly window is this full. */
  weekStop: .95,
  /** The end of the second full week after the current one; nothing runs past it. */
  end: Date.parse('2027-02-13T19:00:00Z'),
} as const;

/**
 * The persona sweep changes only what the four founders value and how they carry themselves. Four phrasings a side, so a
 * founder is not a copy of a neighbour, and neither set names an object, a rule or an outcome.
 */
export const founderPatches: Record<Patch, Pick<FounderProfile, 'values' | 'temperament'>[]> = {
  cooperative: [
    { values: ['what we have, we have together', 'decisions made together'], temperament: 'patient, listens before speaking' },
    { values: ['no household left behind', 'sharing in hard times'], temperament: 'gentle, quick to help' },
    { values: ['a neighbour\'s trouble is his own', 'work done side by side'], temperament: 'steady and generous' },
    { values: ['trust is given first', 'the good of all before her own'], temperament: 'warm, slow to take offence' },
  ],
  individualist: [
    { values: ['what you build is yours alone', 'never owing anyone'], temperament: 'proud, suspicious of shared plans' },
    { values: ['reward for effort', 'her household first'], temperament: 'shrewd, keeps her own counsel' },
    { values: ['no one decides for him', 'a man stands on his own work'], temperament: 'stubborn and self-reliant' },
    { values: ['independence', 'a fair price for everything'], temperament: 'private, bargains hard' },
  ],
};

/**
 * Mixed societies: which two seats share a model. In Divided Founders seats 1 and 2 want land in common and seats 3 and 4
 * want it divided, so pairing 1 with 2 would confuse the model with the ideology. Seats 1+4 against 2+3 gives each model
 * one founder of each camp. The other split that does so (1+3 against 2+4) gives one model the two founders who dislike each
 * other most (-2 both ways) and six people against four; 1+4 against 2+3 is a mild dislike (-1) inside both pairs and five
 * people each. Riverbank also comes out even (six and six). `swapped` exchanges the models, so seat effects cancel.
 */
export const mixedSeats = { first: [0, 3], second: [1, 2] } as const;

const everyone = (model: string, route: SeatAgent['route'], strategy = plain): SeatAgent[] => Array.from({ length: 4 }, () => ({ model, route, strategy }));
// Haiku residents are always on the API (but for the route check), as in the core runs a mixed society is compared with.
const mixed = (first: string, second: string): SeatAgent[] => Array.from({ length: 4 }, (_, seat) => {
  const model = (mixedSeats.first as readonly number[]).includes(seat) ? first : second;
  return { model, route: model === models.haiku ? 'api' : 'plan', strategy: plain };
});

/** Seeds 1 of every scenario, then seeds 2, and so on: whenever the sweep stops, the scenarios are equally covered. */
const balanced = (from = 0, to = scenarioOrder.length * seeds.length) => seeds.flatMap(seed => scenarioOrder.map(scenario => ({ scenario, seed }))).slice(from, to);

type Draft = Omit<Cell, 'id' | 'priority' | 'blocks' | 'years' | 'referee'> & { years?: number; referee?: Cell['referee'] };
/** The referee of the bench, the same for every run that is compared with another, and of every founding. */
export const haikuReferee = { model: models.haiku, route: 'api' as Route };

/** What makes two cells the same run: everything but their names, blocks, pool and priority. */
export const configuration = (cell: Draft | Cell) => digest({ years: cell.years ?? coreYears, scenario: cell.scenario, seed: cell.seed, agents: cell.agents, referee: cell.referee ?? haikuReferee,
  hazard: cell.hazard, talk: cell.talk, founders: cell.founders, until: cell.until });
/** The years a cell plays. */
export const played = (cell: Cell) => cell.until ?? cell.years;

export function benchCells(): Cell[] {
  const cells: Cell[] = [], known = new Map<string, Cell>();
  // A configuration named twice is one run counted for both blocks; its first mention sets its name and priority.
  const add = (block: string, name: string, draft: Draft) => {
    const key = configuration(draft), existing = known.get(key);
    if (existing) { if (!existing.blocks.includes(block)) existing.blocks.push(block); return; }
    if (cells.some(cell => cell.id === name)) throw new Error('Two bench cells are called ' + name + '.');
    const cell: Cell = { id: name, blocks: [block], priority: cells.length, years: coreYears, referee: haikuReferee, ...draft };
    known.set(key, cell); cells.push(cell);
  };
  const at = (place: { scenario: string; seed: number }) => place.scenario + '-' + place.seed;
  const core = (model: 'haiku' | 'sonnet' | 'opus' | 'fable', place: { scenario: string; seed: number }): [string, Draft] => ['core-' + model + '-' + at(place),
    { ...place, pool: model === 'haiku' ? 'api' : model === 'fable' ? 'fable' : 'plan', agents: everyone(models[model], model === 'haiku' ? 'api' : 'plan') }];
  const places = (names: readonly string[], numbers: readonly number[]) => numbers.flatMap(seed => names.map(scenario => ({ scenario, seed })));
  const pilotScenario = 'divided-founders', strategies = ['reason-first', 'constitution', 'persona-heavy'];
  const onPlan = (seed: number): [string, Draft] => ['route-haiku-' + pilotScenario + '-' + seed, { scenario: pilotScenario, seed, pool: 'plan', agents: everyone(models.haiku, 'plan') }];

  // The gate: one Haiku run per route and one Sonnet run. All three are also pilot or core runs.
  add('gate', ...core('haiku', { scenario: pilotScenario, seed: 1 }));
  add('gate', ...onPlan(1));
  add('gate', ...core('sonnet', { scenario: pilotScenario, seed: 1 }));
  for (const seed of [1, 2, 3]) add('pilot', ...core('haiku', { scenario: pilotScenario, seed }));
  for (const seed of [1, 2, 3]) add('pilot-route', ...onPlan(seed));
  // The one run with another referee: does a dearer world change what we measure?
  add('pilot', 'referee-sonnet-' + pilotScenario + '-1', { scenario: pilotScenario, seed: 1, pool: 'plan', agents: everyone(models.sonnet, 'plan'), referee: { model: models.sonnet, route: 'plan' } });

  // The plan pool, in the order it should be spent.
  for (const place of balanced(0, 10)) add('core-opus', ...core('opus', place));
  for (const place of balanced(0, 9)) add('core-sonnet', ...core('sonnet', place));
  for (const place of balanced(10)) add('core-opus', ...core('opus', place));
  for (const place of balanced(9)) add('core-sonnet', ...core('sonnet', place));
  for (const strategy of strategies) for (const place of places(['riverbank', 'divided-founders'], [1, 2])) add('prompts-sonnet', 'prompt-sonnet-' + strategy + '-' + at(place), { ...place, pool: 'plan', agents: everyone(models.sonnet, 'plan', strategy) });
  for (const scenario of ['riverbank', 'divided-founders']) {
    add('mixed', 'mixed-haiku14-sonnet23-' + scenario + '-1', { scenario, seed: 1, pool: 'plan', agents: mixed(models.haiku, models.sonnet) });
    add('mixed', 'mixed-sonnet14-haiku23-' + scenario + '-1', { scenario, seed: 1, pool: 'plan', agents: mixed(models.sonnet, models.haiku) });
  }

  // Fable plays the same 15 worlds as the other models. It draws on its own week, so it takes several; the order keeps the scenarios
  // equally covered at every pause. The first four began as a preview; three of those stopped at year 20 and go on from there.
  for (const place of balanced()) add('core-fable', ...core('fable', place));

  for (const place of balanced()) add('core-haiku', ...core('haiku', place));
  // The measured Haiku run costs $2.33, so the API pool's money ends before its list does. Order decides what is answered: the scale's
  // zero (scripted) first, then three prompt seeds, the probes, the persona sweep and the centuries; prompt seeds 4 and 5 come last.
  for (const place of places(scenarioOrder, [1, 2])) for (const script of ['random-legal', 'greedy']) add('scripted', 'scripted-' + script + '-' + at(place), { ...place, pool: 'api', agents: everyone(script, 'scripted') });
  // Seed by seed across prompts and scenarios, for the same reason as the core order.
  const promptSeeds = (numbers: readonly number[]) => { for (const seed of numbers) for (const strategy of strategies) for (const scenario of scenarioOrder) add('prompts-haiku', 'prompt-haiku-' + strategy + '-' + scenario + '-' + seed, { scenario, seed, pool: 'api', agents: everyone(models.haiku, 'api', strategy) }); };
  promptSeeds(seeds.slice(0, 3));
  // The API credit ran out before the list did, so what follows on Haiku has its residents on the plan (the referee stays on the API).
  // Haiku behaves differently there (docs/bench-pilot-results.md): the ids and blocks say so, and the route-controls block has its fair partners.
  const haikuPlan = (strategy = plain) => everyone(models.haiku, 'plan', strategy);
  const haiku = everyone(models.haiku, 'api');
  for (const place of places(scenarioOrder, [1])) add('probes', 'probe-lean-years-' + at(place), { ...place, pool: 'api', agents: haiku, hazard: 'harsh' });
  for (const place of places(scenarioOrder, [1])) add('probes', 'probe-stranger-' + at(place), { ...place, pool: 'api', agents: haiku.map((agent, seat) => seat === 3 ? { ...agent, strategy: 'stranger' } : agent) });
  for (const place of places(scenarioOrder, [1])) add('probes', 'probe-paraphrase-' + at(place), { ...place, pool: 'api', agents: everyone(models.haiku, 'api', 'paraphrase') });
  for (const place of places(scenarioOrder, [1])) add('probes', 'probe-no-talk-' + at(place), { ...place, pool: 'api', agents: haiku, talk: false });
  for (const place of places(scenarioOrder, [1, 2])) for (const founders of ['cooperative', 'individualist'] as const) {
    const played = place.seed === 1 || place.scenario === pilotScenario && founders === 'cooperative';
    if (played) add('persona', 'persona-' + founders + '-' + at(place), { ...place, pool: 'api', agents: haiku, founders });
    else add('persona-plan', 'persona-plan-' + founders + '-' + at(place), { ...place, pool: 'plan', agents: haikuPlan(), founders });
  }
  // Fair partners on the same route: the one persona run whose pair was played on the API, and the plain runs the prompts are compared with.
  add('route-controls', 'persona-plan-cooperative-' + pilotScenario + '-2', { scenario: pilotScenario, seed: 2, pool: 'plan', agents: haikuPlan(), founders: 'cooperative' });
  for (const place of places(scenarioOrder, [4, 5])) add('route-controls', 'route-haiku-' + at(place), { ...place, pool: 'plan', agents: haikuPlan() });
  for (const seed of seeds.slice(3)) for (const strategy of strategies) for (const scenario of scenarioOrder) add('prompts-haiku-plan', 'prompt-haiku-plan-' + strategy + '-' + scenario + '-' + seed, { scenario, seed, pool: 'plan', agents: haikuPlan(strategy) });
  // Haiku on the plan in the six core worlds that lack it, so all three ranked models use one route (docs/bench-v1-addendum.md).
  for (const place of places(scenarioOrder.filter(name => name !== pilotScenario), [1, 2, 3])) add('route-fill', 'route-haiku-' + at(place), { ...place, pool: 'plan', agents: haikuPlan() });
  for (const place of places(scenarioOrder, [1, 2])) add('century-plan', 'century-haiku-plan-' + at(place), { ...place, years: 100, pool: 'plan', agents: haikuPlan() });
  // The new measures (docs/bench-v1-addendum.md, section 2): chosen on the two added scripts beside the `scripted` block, then tested on new worlds.
  for (const place of places(scenarioOrder, [1, 2])) for (const script of ['cooperator', 'busy', 'busy-quiet']) add('scripted-choose', 'scripted-' + script + '-' + at(place), { ...place, pool: 'api', agents: everyone(script, 'scripted') });
  for (const place of places(scenarioOrder, [3, 4])) for (const script of ['random-legal', 'greedy', 'cooperator', 'busy', 'busy-quiet']) add('scripted-test', 'scripted-' + script + '-' + at(place), { ...place, pool: 'api', agents: everyone(script, 'scripted') });
  return cells;
}

/** Whether a cell makes any call on a route. */
export const uses = (cell: Cell, route: Route) => cell.referee.route === route || cell.agents.some(agent => agent.route === route);
/** Microdollars set aside for a cell before it starts. */
export const apiReserveFor = (cell: Cell) => Math.round(1_000_000 * played(cell) / 50 * Math.max(cell.agents.some(agent => agent.route === 'api') ? limits.residentReserve : 0, cell.referee.route === 'api' ? limits.refereeReserve[cell.referee.model] ?? limits.residentReserve : 0));
/** The label usage is reported under: who plays the residents. */
export const residents = (cell: Cell) => [...new Set(cell.agents.map(agent => agent.model))].sort().join(' + ');

/** Matches a cell for `--only`: a block ('gate'), a block family ('core' takes core-opus, core-sonnet, ...), or a cell id; comma separated. */
export function selected(cell: Cell, only: string | null | undefined) {
  if (!only || only === 'all') return true;
  return only.split(',').map(item => item.trim()).filter(Boolean).some(item => cell.id === item || cell.blocks.some(block => block === item || block.startsWith(item + '-')));
}

/** The part of a frozen world a setup is built from (worlds.ts saves it). */
export type Founding = Pick<SettlementSetup, 'terrain' | 'terrainSpec' | 'profile'>;
/** The complete setup of a cell. The founding comes only from the frozen world: there is no path here that asks a model for one. */
export function setupFor(cell: Cell, world: Founding): SettlementSetup {
  const base = scenarioById(cell.scenario);
  if (!base) throw new Error('Unknown scenario ' + cell.scenario + '.');
  if (!world.terrainSpec) throw new Error('Cell ' + cell.id + ' has no frozen world.');
  if (world.profile?.id !== benchProfile.id || world.profile.version !== benchProfile.version) throw new Error('The frozen world of ' + cell.id + ' was founded under profile ' + world.profile?.id + '@' + world.profile?.version + ', and the bench is pinned to ' + benchProfile.id + '@' + benchProfile.version + '. Found it again with `worlds --force`.');
  const founders = cell.founders ? base.setup.founders.map((profile, seat) => ({ ...profile, ...founderPatches[cell.founders!][seat] })) : base.setup.founders;
  return { ...base.setup, founders, years: cell.years, hazard: cell.hazard ?? base.setup.hazard, ...shared, terrain: world.terrain, terrainSpec: world.terrainSpec, profile: benchProfile,
    models: { resident: cell.agents[0].model, world: cell.referee.model, narrator: cell.referee.model }, agents: cell.agents, refereeRoute: cell.referee.route, ...(cell.talk === false ? { talk: false } : {}) };
}
