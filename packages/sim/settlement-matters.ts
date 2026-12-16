import type { World } from '../contracts/index.ts';
import type { SettlementProject, SettlementRule } from '../contracts/settlement.ts';
import { describeEffect, inEffect } from './settlement-compiler.ts';
import { householdName, nameOf, ownersHouseholds, st } from './settlement-core.ts';
import { matterCaps, seasonsPerYear, tolerance } from './settlement-laws.ts';
import { describePledge } from './settlement-society-view.ts';

// Wave 17 (profile v19): what a call that happens anyway carries. A yearly review used to arrive as one bare line; it now
// also states what is open in the recorded state: pledges and agreed work that are due or were not met, and what changed
// since the person was last called. An heir, a new seat holder or a youth also gets the rules in force that nobody living
// made, by id and text. These lines are a pure function of the state: nothing is stored, no wake is added and nobody is
// called for them. They state facts; none names something to do or an answer.

const alive = (world: World, id: string) => !!world.people?.[id]?.alive;
const listed = (items: string[], cap: number) => items.slice(0, cap).join(', ') + (items.length > cap ? ' and ' + (items.length - cap) + ' more' : '');
const quote = (text: string) => '"' + (text.length > matterCaps.text ? text.slice(0, matterCaps.text).trimEnd() + '…' : text) + '"';
/** The households a rule in force binds: its parties', those its access terms name, its places' owners', and those its enforced effects name. */
function binds(world: World, rule: SettlementRule, house: string) {
  return rule.parties.some(id => world.people?.[id]?.household === house) || rule.terms?.who === 'everyone' || !!rule.terms?.households.includes(house)
    || rule.places.some(id => !!world.places?.[id] && ownersHouseholds(world.places[id]).includes(house))
    || inEffect(rule) && (!!rule.compiled!.constitution || rule.compiled!.effects.some(effect => effect.from === house || effect.to === house));
}
/**
 * G13 (Plumbing): the rules in force that bind a household and that nobody living here made (every recorded party is dead
 * or gone). Claims of ground and roles are records of who holds what, not rules, and the world's own defaults have no maker.
 */
export function rulesOfTheGone(world: World, house: string): SettlementRule[] {
  return Object.values(world.settlementRules ?? {})
    // PLUMBING G13: which records count as a rule someone made.
    .filter(rule => rule.end === null && !rule.engineDefault && rule.kind !== 'ownership' && rule.kind !== 'role' && rule.parties.length > 0 && !rule.parties.some(id => alive(world, id)) && binds(world, rule, house))
    .sort((a, b) => Number(inEffect(b) || !!b.terms) - Number(inEffect(a) || !!a.terms) || b.start - a.start || a.id.localeCompare(b.id));
}
function inheritedRules(world: World, house: string) {
  const rules = rulesOfTheGone(world, house);
  if (!rules.length) return [];
  return ['In force for your household, though nobody who made them is still here (' + rules.length + '):',
    ...rules.slice(0, matterCaps.rules).map(rule => rule.id + ' (' + rule.kind + (rule.places.length ? ' on ' + rule.places.join(', ') : '') + ', year ' + rule.start + ', ' + listed(rule.parties.map(id => nameOf(world, id)), matterCaps.names) + '): ' + quote(rule.text))];
}
/** G13 (Plumbing): whether an heir's, a new holder's or a youth's own wake is pending: the moments the rules nobody living made come up. */
function takesOver(world: World, person: string, since: number) {
  const seat = world.people![person].seat;
  const held = seat ? st(world).seats[seat]?.history.at(-1) : undefined;
  return st(world).wakes.some(wake => wake.person === person && (wake.kind === 'inheritance' || wake.kind === 'coming_of_age' && wake.subject === person))
    || !!held && held.holder === person && held.to === null && held.from > since && held.from > 0;
}
/** What a household still owes work it pledged to, as a fact, or null: nothing is due before the work can start, and stocks beyond its cost never are. */
function pledgeGap(world: World, project: SettlementProject, house: string, since: number) {
  const pledge = project.pledges![house], gave = project.contributions?.[house], year = st(world).clock.year;
  const given = gave ? describePledge({ stocks: Object.entries(gave.stocks).map(([stock, amount]) => ({ stock, amount })), hands: 0 }) : 'nothing';
  const made = householdName(world, house) + ' pledged ' + describePledge(pledge) + ' in year ' + pledge.year + ' (' + nameOf(world, pledge.by) + ') to ' + quote(project.object) + ' (' + project.id + ')';
  // PLUMBING G13: stocks fall due when the work is ready to start (it waits on them), hands each season it is built.
  if (project.status === 'stalled' && project.stall?.waitingOn.length) return made + ': due, and the work waits on ' + project.stall.waitingOn.join(' and ') + '; given so far: ' + given + '.';
  // PLUMBING G13: hands fall due each season the work is being built.
  if (project.status === 'building' && project.started && pledge.hands > 0) {
    const seasons = (year - project.started.year) * seasonsPerYear + st(world).clock.season - project.started.season, owed = pledge.hands * seasons;
    return (gave?.hands ?? 0) + tolerance < owed ? made + ': over ' + seasons + ' seasons of building it gave ' + (gave?.hands ?? 0) + ' of ' + owed + ' hand-seasons.' : null;
  }
  // PLUMBING G13: work given up is told once, in the year after.
  if (project.status === 'abandoned' && project.finished && project.finished.year >= since && project.finished.year < year) return made + ': the work was given up in year ' + project.finished.year + '; given: ' + given + '.';
  return null;
}
function owed(world: World, house: string, since: number) {
  const lines: string[] = [], housesOf = (project: SettlementProject) => [project.sponsor, ...project.people].map(id => world.people?.[id]?.household);
  const projects = Object.values(world.settlementProjects ?? {}).sort((a, b) => a.id.localeCompare(b.id));
  // The household that pledged and the households the work is for are told the same fact.
  for (const project of projects) for (const from of Object.keys(project.pledges ?? {}).sort()) {
    if (from !== house && !housesOf(project).includes(house)) continue;
    const gap = pledgeGap(world, project, from, since);
    if (gap) lines.push(gap);
  }
  for (const rule of Object.values(world.settlementRules ?? {}).filter(inEffect).sort((a, b) => a.id.localeCompare(b.id))) {
    const touches = rule.parties.some(id => alive(world, id) && world.people![id].household === house);
    // PLUMBING G13: the last time each enforced duty fell due and was not met in full, until it is met.
    const last = new Map((rule.applied ?? []).map(item => [[item.effect, item.from, item.to, item.place].join('|'), item]));
    for (const item of last.values()) if (item.breach && (touches || item.from === house || item.to === house))
      lines.push(rule.id + ' ' + quote(rule.text) + ': not met in full when last due (year ' + item.year + '); ' + (item.from && world.households?.[item.from] ? householdName(world, item.from) : item.from ?? 'a party') + ' gave ' + (item.amount ?? 0) + (item.resource ? ' ' + item.resource : ' (' + item.effect + ')') + '.');
    // PLUMBING G13: a duty of once a year falls due with the first season.
    for (const effect of rule.compiled!.effects) if (effect.kind === 'stock_move_yearly' && (effect.from === house || effect.to === house || !effect.from && touches))
      lines.push(rule.id + ': due this year: ' + describeEffect(world, effect) + '.');
  }
  // PLUMBING G13: agreed work with no pledge on it that has waited since before the last call.
  for (const project of projects) if (project.status === 'stalled' && project.stall && project.stall.since.year < st(world).clock.year && !Object.keys(project.pledges ?? {}).length && housesOf(project).includes(house))
    lines.push('Decided and not done since year ' + project.stall.since.year + ': ' + quote(project.object) + ' (' + project.id + '), ' + project.stall.reason + '.');
  return lines.length > matterCaps.owed ? [...lines.slice(0, matterCaps.owed), 'And ' + (lines.length - matterCaps.owed) + ' more of this kind.'] : lines;
}
/** What changed in the settlement since a person was last called, in one line (empty when nothing did). */
function changes(world: World, me: string, since: number) {
  const s = st(world), year = s.clock.year, house = world.people![me].household;
  const people = Object.values(world.people ?? {}).filter(person => person.id !== me).sort((a, b) => a.id.localeCompare(b.id));
  // PLUMBING G13: deaths and departures are dated after the year turns, births, places, rules and seats within the year, so each is told once.
  const turned = (at: number | null | undefined) => at !== null && at !== undefined && at > since && at <= year;
  const within = (at: number | null | undefined) => at !== null && at !== undefined && at >= since && at < year;
  const who = (person: typeof people[number]) => person.name + (person.household === house ? ' (yours)' : '');
  // PLUMBING G13: seats that changed hands, but not to the person asked.
  const holders = Object.values(s.seats).filter(seat => seat.holder && seat.holder !== me && turned(seat.history.at(-1)?.from));
  // PLUMBING G13: places other households built (not the founding camps) that have not been given up since.
  const finished = Object.values(world.places ?? {}).filter(place => within(place.built) && place.builders.length > 0 && place.status !== 'abandoned' && !ownersHouseholds(place).includes(house));
  const parts: [string, string[]][] = [
    ['died', people.filter(person => turned(person.died)).map(who)], ['left', people.filter(person => turned(person.left)).map(who)],
    ['born', people.filter(person => person.alive && person.parents.length && within(person.born)).map(who)],
    ['new holders', holders.map(seat => nameOf(world, seat.holder!) + ' (' + seat.id + ')')],
    ['finished by other households', finished.map(place => place.name + ' (' + place.id + ')')],
    ['new rules and agreements', Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null && !rule.engineDefault && rule.kind !== 'ownership' && within(rule.start) && !rule.parties.includes(me)).map(rule => rule.id + ' (' + listed(rule.parties.map(id => nameOf(world, id)), matterCaps.names) + ')')],
  ];
  const told = parts.filter(([, items]) => items.length).map(([label, items]) => label + ': ' + listed(items, matterCaps.names));
  return told.length ? ['Since year ' + since + ': ' + told.join('; ') + '.'] : [];
}
/**
 * G13 (Plumbing, wave 17, profile v19): the facts that ride with a call: at a yearly or strategic review what is due or
 * unmet and what changed, and when the person takes over (or comes of age) the rules nobody living made.
 */
export function openMatters(world: World, person: string, review: boolean): string[] {
  const record = world.people![person], year = st(world).clock.year;
  // PLUMBING G13: someone never called before looks back one year.
  const since = record.agency?.reviewed ?? Math.max(0, year - 1);
  return [...(takesOver(world, person, since) ? inheritedRules(world, record.household) : []), ...(review ? [...owed(world, record.household, since), ...changes(world, person, since)] : [])];
}
