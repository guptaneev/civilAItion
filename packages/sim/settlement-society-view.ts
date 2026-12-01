import type { World } from '../contracts/index.ts';
import type { Contribution, Pledge, PledgeRecord, SettlementProject, Thread, Verb } from '../contracts/settlement.ts';
import { constitutionOf, householdName, householdVoice, isAdult, line, nameOf, officeHolder, round2, st } from './settlement-core.ts';
import { isStanding, shelterCapacity } from './settlement-economy.ts';
import { foodPerPerson, foodResource, shareFraction, viewCaps } from './settlement-laws.ts';
import { wave13 } from './settlement-world.ts';

// W13b (wave 13, profile v15): settlement-scale agency. Joint undertakings (households pledge stocks and hands to a build
// or repair they are party to; what each gave is recorded per household), the rules that carry those pledges out (rows J1
// to J4), and the settlement block of every resident view (row J6): facts about the whole settlement in neutral data form.
// Residents decide what to build together and on what terms; the engine records and applies what they agreed.

// LAW J1: the verbs a household may pledge to (work that is paid for and built: a build, a repair, a repurpose).
export const jointVerbs: readonly Verb[] = ['build', 'repair', 'repurpose'];
// LAW J3: hands given to a project in one season that add a second season of work (a building project otherwise counts down one season a season).
export const jointHandsForExtraSeason = 2;
// LAW J3: at most this many seasons of work a building project can do in one season.
export const jointSeasonsCap = 2;
// PLUMBING J6: the window, in years, the population trend in the settlement block looks back over.
export const populationTrendYears = 5;

const houseOf = (world: World, person: string) => world.people?.[person]?.household;
const peopleHouses = (world: World, people: string[]) => [...new Set(people.map(id => houseOf(world, id)).filter((id): id is string => !!id && !!world.households?.[id]))];
const amountOf = (stocks: Record<string, number | undefined>, id: string) => stocks[id] ?? 0;
const emptyContribution = (): Contribution => ({ stocks: {}, hands: 0 });

// ---------------------------------------------------------------- pledges (J1)

/** J1: a pledge cleaned against the codex: known stocks with an amount above 0 (repeated stocks summed), and hands. */
export function cleanPledge(world: World, pledge: Pledge): { pledge: Pledge; unknown: string[] } {
  const stocks = new Map<string, number>(), unknown: string[] = [];
  for (const item of pledge.stocks) {
    if (!world.codexResources?.[item.stock]) { unknown.push(item.stock); continue; }
    if (item.amount > 0) stocks.set(item.stock, (stocks.get(item.stock) ?? 0) + item.amount);
  }
  return { pledge: { stocks: [...stocks].map(([stock, amount]) => ({ stock, amount })), hands: round2(Math.max(0, pledge.hands)) }, unknown };
}
/** J1: why a person's pledge to a thread is not recorded, or null when it can be. Facts only. */
export function pledgeProblem(world: World, person: string, thread: Thread): string | null {
  const house = houseOf(world, person);
  if (!house) return 'You belong to no household.';
  if (householdVoice(world, house) !== person && !(constitutionOf(world).voice === 'self' && isAdult(world, world.people?.[person]))) return 'A pledge for ' + householdName(world, house) + ' is made by the person who speaks for it.';
  const verb = thread.revisions.at(-1)?.terms?.verb;
  // LAW J1: only work that is paid for and built takes pledges.
  if (!verb || !jointVerbs.includes(verb)) return 'Thread ' + thread.id + ' is ' + (verb ? 'a ' + verb.replaceAll('_', ' ') : 'talk') + '; pledges go with a build, repair or repurpose.';
  return null;
}
/** Whether a pledge gives anything. */
export const pledgesSomething = (pledge: Pledge) => pledge.hands > 0 || pledge.stocks.some(item => item.amount > 0);
export const describePledge = (pledge: Pledge) => [...pledge.stocks.filter(item => item.amount > 0).map(item => item.amount + ' ' + item.stock), ...(pledge.hands > 0 ? [pledge.hands + ' hands a season'] : [])].join(', ') || 'nothing';

// ---------------------------------------------------------------- pooled cost (J2)

/** The households that give to a project, in giving order: pledging households (by id), then the households of its named people. */
function giversOf(world: World, project: SettlementProject) {
  const pledged = Object.keys(project.pledges ?? {}).filter(id => world.households?.[id]).sort();
  return [...new Set([...pledged, ...peopleHouses(world, project.people)])];
}
/**
 * J2: what a household can give of a stock to a project. A household's pledge of the stock limits it to that amount (from
 * what it holds); for a stock it did not pledge, a household of the named people gives what it holds (the sponsor's
 * within its offer, A6), and a household that only pledged gives none.
 */
function capOf(world: World, project: SettlementProject, house: string, stock: string) {
  const held = amountOf(world.households![house].stocks as Record<string, number>, stock);
  const pledged = pledgedOf(project, house, stock);
  const offer = project.terms.offer;
  const sponsorHouse = houseOf(world, project.sponsor);
  // LAW J2: the sponsor's offer limits what its household gives of that stock (A6's share of what it holds).
  const offered = offer && offer.stock === stock && house === sponsorHouse ? Math.floor(held * shareFraction[offer.share]) : held;
  // LAW J2: a household that pledged the stock gives up to its pledge; one that only pledged other things gives none of it.
  if (pledged !== null) return Math.min(offered, pledged);
  return peopleHouses(world, project.people).includes(house) ? offered : 0;
}
/** J2: what a household pledged of a stock to a project, or null when its pledge does not name the stock. */
function pledgedOf(project: SettlementProject, house: string, stock: string) {
  const items = project.pledges?.[house]?.stocks.filter(item => item.stock === stock) ?? [];
  return items.length ? items.reduce((sum, item) => sum + item.amount, 0) : null;
}
/** J2: the stock a project can draw on (null before profile v15, where the economy's own rule applies). */
export function jointAvailable(world: World, projectId: string, stock: string): number | null {
  if (!wave13(world)) return null;
  const project = world.settlementProjects?.[projectId];
  if (!project) return null;
  return giversOf(world, project).reduce((sum, house) => sum + capOf(world, project, house, stock), 0);
}
/**
 * J2 (inside a journal draft): pays a project's cost from its givers and records what each household gave on the
 * project and its place. Households that pledged the stock pay first, in proportion to what each can give; what is
 * still due comes from the rest in giving order. False before profile v15 (the economy pays as before).
 */
export function payJointCost(draft: World, projectId: string, cost: { stock: string; amount: number }[]): boolean {
  if (!wave13(draft)) return false;
  const project = draft.settlementProjects![projectId];
  const givers = giversOf(draft, project);
  const pledgers = givers.filter(house => project.pledges?.[house]);
  const paid: Record<string, Record<string, number>> = {};
  const take = (house: string, stock: string, amount: number) => {
    const stocks = draft.households![house].stocks as Record<string, number>;
    const given = round2(Math.min(amount, amountOf(stocks, stock)));
    if (given <= 0) return 0;
    stocks[stock] = round2(amountOf(stocks, stock) - given);
    paid[house] = { ...paid[house], [stock]: round2((paid[house]?.[stock] ?? 0) + given) };
    return given;
  };
  for (const item of cost) {
    let due = item.amount;
    const caps = new Map(givers.map(house => [house, capOf(draft, project, house, item.stock)]));
    const named = pledgers.filter(house => pledgedOf(project, house, item.stock) !== null);
    const pledged = named.reduce((sum, house) => sum + caps.get(house)!, 0);
    if (pledged > 0) for (const house of named) {
      const cap = caps.get(house) ?? 0;
      const given = take(house, item.stock, Math.min(cap, round2(item.amount * cap / pledged), due));
      caps.set(house, round2(caps.get(house)! - given));
      due = round2(due - given);
    }
    for (const house of givers) {
      if (due <= 0) break;
      const given = take(house, item.stock, Math.min(caps.get(house)!, due));
      caps.set(house, round2(caps.get(house)! - given));
      due = round2(due - given);
    }
  }
  for (const [house, stocks] of Object.entries(paid)) addContribution(draft, project, house, { stocks, hands: 0 });
  const houses = Object.keys(paid);
  if (project.place && draft.places?.[project.place] && houses.length > 1) {
    line(draft, project.place, { kind: 'planned', text: 'Work begun with what ' + listNames(houses.map(id => householdName(draft, id))) + ' gave: '
      + houses.map(id => householdName(draft, id) + ' ' + Object.entries(paid[id]).map(([stock, amount]) => amount + ' ' + stock).join(', ')).join('; '), threads: project.thread ? [project.thread] : [], project: project.id });
  }
  return true;
}
function addContribution(draft: World, project: SettlementProject, house: string, add: Contribution) {
  const merge = (before: Contribution | undefined): Contribution => {
    const base = before ?? emptyContribution();
    const stocks = { ...base.stocks };
    for (const [stock, amount] of Object.entries(add.stocks)) stocks[stock] = round2((stocks[stock] ?? 0) + amount);
    return { stocks, hands: round2(base.hands + add.hands) };
  };
  project.contributions = { ...project.contributions, [house]: merge(project.contributions?.[house]) };
  const place = project.place ? draft.places?.[project.place] : undefined;
  if (place) place.contributions = { ...place.contributions, [house]: merge(place.contributions?.[house]) };
}
const listNames = (names: string[]) => names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

// ---------------------------------------------------------------- pledged hands (J3)

/** J3: the hands a household pledged to projects now building (none before profile v15), by project id. */
export function jointHands(world: World, house: string): { project: string; place: string | null; hands: number }[] {
  if (!wave13(world)) return [];
  return Object.values(world.settlementProjects ?? {})
    // LAW J3: pledged hands go to a project while it is being built.
    .filter(project => project.status === 'building' && (project.pledges?.[house]?.hands ?? 0) > 0)
    .sort((a, b) => a.id.localeCompare(b.id)).map(project => ({ project: project.id, place: project.place, hands: project.pledges![house].hands }));
}
/** J3 (inside a journal draft): records the hands a household gave a project this season (`owed` is what it pledged). */
export function recordJointHands(draft: World, house: string, projectId: string, given: number, _owed?: number) {
  const project = draft.settlementProjects?.[projectId];
  if (!project || given <= 0) return;
  addContribution(draft, project, house, { stocks: {}, hands: given });
  const before = project.handsThisSeason?.minute === draft.minute ? project.handsThisSeason.hands : 0;
  project.handsThisSeason = { minute: draft.minute, hands: round2(before + given) };
}
/** J3: the seasons of work a building project does this season: one, plus one when its pledged hands reached the bound. */
export function seasonsOfWork(world: World, projectId: string) {
  if (!wave13(world)) return 1;
  const given = world.settlementProjects?.[projectId]?.handsThisSeason;
  const hands = given?.minute === world.minute ? given.hands : 0;
  // LAW J3: every `jointHandsForExtraSeason` hands given this season add a season of work, up to `jointSeasonsCap`.
  return Math.min(jointSeasonsCap, 1 + Math.floor(hands / jointHandsForExtraSeason));
}
/** J2 (inside a journal draft): when joint work finishes, the place's history says who built it and what each gave. */
export function jointCompletionLine(draft: World, projectId: string) {
  if (!wave13(draft)) return;
  const project = draft.settlementProjects?.[projectId];
  const houses = Object.keys(project?.contributions ?? {}).sort();
  if (!project?.place || !draft.places?.[project.place] || houses.length <= 1) return;
  const gave = (house: string) => { const item = project.contributions![house];
    return [...Object.entries(item.stocks).map(([stock, amount]) => amount + ' ' + stock), ...(item.hands > 0 ? [item.hands + ' hand-seasons'] : [])].join(', ') || 'nothing'; };
  // LAW J2: the finishing line names the work by its outcome and verb (Attempted, Built, Repaired, Reworked).
  line(draft, project.place, { kind: 'event', text: (project.outcome === 'failure' ? 'Attempted' : project.verb === 'build' ? 'Built' : project.verb === 'repair' ? 'Repaired' : 'Reworked') + ' by ' + listNames(houses.map(id => householdName(draft, id)))
    + '; ' + houses.map(id => householdName(draft, id) + ' gave ' + gave(id)).join('; '), threads: project.thread ? [project.thread] : [], project: project.id });
}

// ---------------------------------------------------------------- ownership and parties (J4, J5)

/** J4: the office a project or thread was proposed in, when its proposer holds it (null otherwise or before profile v15). */
export function actingOffice(world: World, person: string, office: string | null | undefined) {
  return wave13(world) && office && officeHolder(world, office) === person ? office : null;
}
/** J4: the households that pledged something to a joint undertaking (before profile v15: none). */
export function pledgingHouses(world: World, pledges: Record<string, PledgeRecord> | undefined) {
  if (!wave13(world)) return [];
  return Object.entries(pledges ?? {}).filter(([house, pledge]) => world.households?.[house] && pledgesSomething(pledge)).map(([house]) => house).sort();
}

// ---------------------------------------------------------------- the settlement block (J6)

/**
 * J6 (Plumbing, profile v15): the whole settlement as facts, for every resident: population and its trend, households
 * (people, shelter, food), shared places and who keeps them, open threads that span households, what each household has
 * under way, and shortfalls several households have at once. Neutral data: no advice, no examples.
 */
export function settlementView(world: World, person: string) {
  const s = st(world);
  const year = s.clock.year, since = year - populationTrendYears;
  const people = Object.values(world.people ?? {});
  const living = people.filter(item => item.alive);
  const households = Object.values(world.households ?? {}).filter(house => house.members.some(id => world.people?.[id]?.alive)).sort((a, b) => a.id.localeCompare(b.id));
  const placesOf = (house: string) => Object.values(world.places ?? {}).filter(place => isStanding(place) && place.owners.some(owner => (owner.kind === 'household' ? owner.id : houseOf(world, owner.id)) === house));
  const ownerHouses = (owners: { kind: string; id: string }[]) => [...new Set(owners.map(owner => owner.kind === 'household' ? owner.id : houseOf(world, owner.id)).filter((id): id is string => !!id))];
  const keeperOf = (placeId: string) => world.places![placeId].maintainers.filter(item => item.to === null).map(item => item.person ? nameOf(world, item.person) : householdName(world, item.by.id));
  const shared = Object.values(world.places ?? {}).filter(place => isStanding(place) && (ownerHouses(place.owners).length > 1 || Object.keys(place.contributions ?? {}).length > 1
    || (() => { const rule = place.access ? world.settlementRules?.[place.access] : undefined; return !!rule?.terms && rule.end === null && (rule.terms.who === 'everyone' || rule.terms.households.length > 1); })()))
    .sort((a, b) => a.id.localeCompare(b.id)).slice(0, viewCaps.places);
  // PLUMBING J6: open threads with terms whose parties span households.
  const openThreads = Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && thread.revisions.at(-1)?.terms && peopleHouses(world, thread.parties).length > 1)
    .sort((a, b) => a.id.localeCompare(b.id)).slice(-viewCaps.places);
  // PLUMBING J6: work counts as under way from its agreement until it finishes (awaiting a ruling, building or stalled).
  const underWay = Object.values(world.settlementProjects ?? {}).filter(project => ['awaiting_ruling', 'building', 'stalled'].includes(project.status)).sort((a, b) => a.id.localeCompare(b.id));
  const foodShort = households.filter(house => house.unmet > 0 || (house.shortSeasons ?? 0) > 0).map(house => house.id);
  const crowded = households.filter(house => house.members.filter(id => world.people?.[id]?.alive).length > shelterCapacity(world, house.id)).map(house => house.id);
  const waiting = new Map<string, Set<string>>();
  for (const project of underWay) for (const stock of project.stall?.waitingOn ?? []) for (const house of new Set([...peopleHouses(world, project.people), ...Object.keys(project.pledges ?? {})]))
    waiting.set(stock, new Set([...(waiting.get(stock) ?? []), house]));
  const sharedShortfalls = [
    ...(foodShort.length > 1 ? [{ short: foodResource, households: foodShort.map(id => householdName(world, id)) }] : []),
    ...(crowded.length > 1 ? [{ short: 'shelter', households: crowded.map(id => householdName(world, id)) }] : []),
    ...[...waiting].filter(([, houses]) => houses.size > 1).sort((a, b) => a[0].localeCompare(b[0])).map(([stock, houses]) => ({ short: stock, households: [...houses].sort().map(id => householdName(world, id)) })),
  ];
  // PLUMBING J6: each office with its living holder, if any.
  const offices = Object.values(constitutionOf(world).offices).map(office => ({ id: office.id, name: office.name, holder: office.holder && world.people?.[office.holder]?.alive ? nameOf(world, office.holder) : null, yours: office.holder === person }));
  return {
    population: {
      living: living.length, adults: living.filter(item => isAdult(world, item)).length, households: households.length,
      /** Over the last `sinceYear` years: born here, died, left. */
      sinceYear: Math.max(0, since), born: people.filter(item => item.born > since && item.born <= year && item.generation !== undefined && item.generation > 1).length,
      died: people.filter(item => item.died !== null && item.died > since).length, left: people.filter(item => (item.left ?? null) !== null && item.left! > since).length,
    },
    households: households.map(house => {
      const members = house.members.filter(id => world.people?.[id]?.alive);
      return { id: house.id, name: house.name, people: members.length, voice: (() => { const voice = householdVoice(world, house.id); return voice ? nameOf(world, voice) : null; })(),
        shelter: shelterCapacity(world, house.id), foodHeld: round2(amountOf(house.stocks as Record<string, number>, foodResource)), eatsPerSeason: members.length * foodPerPerson,
        shortLastSeason: house.unmet, shortSeasonsThisYear: house.shortSeasons ?? 0, standingPlaces: placesOf(house.id).length };
    }),
    offices,
    sharedPlaces: shared.map(place => ({ id: place.id, name: place.name, kind: place.kind ?? null, condition: round2(place.condition), status: place.status,
      owners: ownerHouses(place.owners).map(id => householdName(world, id)), keptBy: keeperOf(place.id),
      gaveToIt: Object.entries(place.contributions ?? {}).sort((a, b) => a[0].localeCompare(b[0])).map(([house, item]) => ({ household: householdName(world, house), stocks: item.stocks, handSeasons: item.hands })) })),
    openThreads: openThreads.map(thread => ({ id: thread.id, topic: thread.topic, proposer: nameOf(world, thread.proposer), office: thread.office ?? null,
      households: peopleHouses(world, thread.parties).map(id => householdName(world, id)), awaiting: thread.awaiting.map(id => nameOf(world, id)),
      pledged: Object.entries(thread.pledges ?? {}).sort((a, b) => a[0].localeCompare(b[0])).map(([house, pledge]) => ({ household: householdName(world, house), stocks: pledge.stocks, hands: pledge.hands })) })),
    // PLUMBING J6: seasons left only for work being built.
    underWay: underWay.slice(-viewCaps.places).map(project => ({ id: project.id, object: project.object, verb: project.verb, status: project.status, household: householdName(world, houseOf(world, project.sponsor) ?? ''),
      seasonsLeft: project.status === 'building' ? project.remaining : null, waitingOn: project.stall?.waitingOn ?? [],
      households: [...new Set([...peopleHouses(world, project.people), ...Object.keys(project.pledges ?? {})])].sort().map(id => householdName(world, id)) })),
    sharedShortfalls,
  };
}
