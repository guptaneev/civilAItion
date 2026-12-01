import type { World } from '../contracts/index.ts';
import { compiledEffectKinds, ruleCompileSchema, shareFraction } from '../contracts/settlement.ts';
import type { ActionTerms, CallResult, CompiledEffect, CompiledRule, CompileState, Constitution, ConstitutionChange, ConstitutionScope, RuleApplication, RuleCompile, SeatId, SettlementRule, Thread } from '../contracts/settlement.ts';
import {
  clamp, constitutionOf, decidersOf, feedback, householdName, householdVoice, isAdult, nameOf, order, ownersHouseholds, placeOwnerVoices, round2, seatHolders, seatOrder, st, voiceOf, w, wake, when,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { appliedLogCap, compileAttempts, kindBounds, percent, seatCap, stockEpsilon, teachingSpeedRange, termsLimits, tierRank, viewCaps } from './settlement-laws.ts';
import { wave10, wave12 } from './settlement-world.ts';
import { profileOf } from './settlement-profiles.ts';
import { consenting, openThread, threadMessage } from './settlement-threads.ts';
import { succeed } from './settlement-actions.ts';

// Stream C: the rules compiler. Residents write rules, customs, agreements and institutions in plain language; one
// world call (`rule_compile`) turns the text into a small checkable form. The engine validates it (effects may only
// move stocks, grant, hold or remove a seat, change access, or change teaching speed), puts it to the parties as a
// thread revision, and enforces it only once every party has accepted. It never changes trust, relationships or
// anyone's choices: a breach wakes the parties, who decide what follows.
//
// Engine path: execute() (settlement-actions.ts) marks a rule `compile.status = 'pending'`; the server asks the world
// for every pending key (`compileRequests`, `compileView`) and records the answer in SettlementInput.compilations;
// `applyCompilations` (end of each scene) validates it and opens the confirmation; execute() of the agreed confirmation
// calls `confirmCompiled`; Stream A calls `applyCompiledRules` each season and `ruleAllows` for withdrawals.

/** Used only while the behavior profile's `compilerInstructions` is empty (Stream B moves this text into profile data). */
export const compilerFallbackInstructions = [
  'You compile one rule, custom, agreement or institution that the residents of a settlement agreed in their own words into a small checkable form.',
  'Fill who it binds, what it requires, how much, when, and what happens on a breach, in plain words faithful to their text. Do not add duties the text does not state.',
  'Then list only the effects the engine must enforce, using only these kinds:',
  'stock_move (every season), stock_move_yearly (once a year) and stock_move_once (once, when accepted): amount whole units of resource from `from` to `to`, each a household id or a place id from the view; a null `from` means each household of the parties.',
  'seat_grant: `from` is the seat id (null for a new seat), `to` the person who holds it. seat_hold: `from` is the seat id (null for a new seat), kept empty for the residents to fill. seat_remove: `from` is the seat id that ends.',
  'access: who may take `resource` (null for any) from `place` each season: `to` a household id (null for every household), amount the fraction of the holding from 0 to 1. Owners not named keep their access.',
  'teaching_speed: `skill` (null for every skill), amount the speed factor for teaching between 0.5 and 2.',
  'Leave unused fields null. Use only ids that appear in the view. If the text only expresses a value, a ceremony, a feeling or a hope, return no effects.',
  'You cannot change trust, relationships, feelings or anyone\'s choices; residents react to rules themselves. Put anything you could not express in note.',
  'If the text changes how the settlement decides (who may propose, who must agree to what and by how many, who speaks for a household, groups and offices, whether households without a voice may ask for one, how a vacant seat is filled), express that change in `constitution`; the view shows the current procedure. Leave every part the text does not change null. Otherwise `constitution` is null.',
].join('\n');

export const compilerInstructionsFor = (world: World) => profileOf(world).compilerInstructions.trim() || compilerFallbackInstructions;

const compileKey = (rule: SettlementRule, attempt: number) => 'compile:' + rule.id + ':r' + rule.revisions.length + ':a' + attempt;
/** A rule is in force when its compiled form has been accepted by its parties and the rule has not ended. */
export const inEffect = (rule: SettlementRule) => rule.end === null && !!rule.compiled && rule.compiled.acceptedBy.length > 0;
const isStockMove = (kind: CompiledEffect['kind']) => kind === 'stock_move' || kind === 'stock_move_yearly' || kind === 'stock_move_once';
const isSeat = (kind: CompiledEffect['kind']) => kind === 'seat_grant' || kind === 'seat_hold' || kind === 'seat_remove';
/** O7 (wave 10): effect kinds that exist from profile v12 on. */
const wave10Kinds = new Set<CompiledEffect['kind']>(['labour', 'upkeep']);
/** A standing place whose kind needs workers and makes something (E18's workplace), read from the codex. */
function isWorkplace(world: World, placeId: string) {
  const place = world.places?.[placeId];
  const kind = place?.kind ? world.codexKinds?.[place.kind] : undefined;
  // PLUMBING E25: a workplace is a standing place (in use or damaged).
  return !!place && ['in_use', 'damaged'].includes(place.status) && !!kind && (kind.operators ?? 0) > 0 && kind.outputs.length > 0;
}
/** The households an effect binds: the one it names, else each party household (living households only). */
function boundHouses(world: World, rule: SettlementRule, effect: CompiledEffect) {
  const houses = effect.from ? [effect.from] : [...new Set(rule.parties.filter(id => world.people?.[id]?.alive).map(id => world.people![id].household))];
  return houses.filter(house => (world.households?.[house]?.members ?? []).some(id => world.people?.[id]?.alive)).sort();
}
/**
 * O8 (Law, wave 10, profile v12): the hands rules in force commit this household to workplaces each season, in rule order
 * (by id). A pledge to a place that no longer stands as a workplace commits nothing.
 */
export function pledgedHands(world: World, house: string): { rule: string; place: string; hands: number }[] {
  if (!wave10(world)) return [];
  const out: { rule: string; place: string; hands: number }[] = [];
  for (const rule of Object.values(world.settlementRules ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    if (!inEffect(rule)) continue;
    for (const effect of rule.compiled!.effects) if (effect.kind === 'labour' && effect.place && isWorkplace(world, effect.place) && boundHouses(world, rule, effect).includes(house)) out.push({ rule: rule.id, place: effect.place, hands: effect.amount ?? 0 });
  }
  return out;
}
/** O9 (Law, wave 10, profile v12): the shares of a place's yearly upkeep that rules in force put on households (each capped so the shares sum to at most 1). */
export function upkeepShares(world: World, placeId: string): { rule: string; house: string; share: number }[] {
  if (!wave10(world)) return [];
  const out: { rule: string; house: string; share: number }[] = [];
  let left = 1;
  for (const rule of Object.values(world.settlementRules ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    if (!inEffect(rule)) continue;
    for (const effect of rule.compiled!.effects) {
      if (effect.kind !== 'upkeep' || effect.place !== placeId) continue;
      for (const house of boundHouses(world, rule, effect)) {
        const share = round2(Math.min(left, effect.amount ?? 0));
        if (share <= 0) continue;
        out.push({ rule: rule.id, house, share });
        left = round2(left - share);
      }
    }
  }
  return out;
}
/**
 * O8, O9 (wave 10): records, inside a journal draft, what a labour or upkeep effect did this season. A shortfall is a breach that
 * wakes the parties when it begins (not again while the same household keeps falling short), as a stock move's does.
 */
export function recordApplied(draft: World, ruleId: string, entry: Pick<RuleApplication, 'effect' | 'place' | 'amount' | 'from' | 'breach'>, owed: number) {
  const target = draft.settlementRules?.[ruleId];
  if (!target) return;
  const continuing = [...(target.applied ?? [])].reverse().find(item => item.effect === entry.effect && item.from === entry.from && item.place === entry.place)?.breach === true;
  target.applied = [...(target.applied ?? []), { ...when(draft), resource: null, to: null, seat: null, ...entry }].slice(-appliedLogCap);
  if (entry.breach && !continuing) for (const party of target.parties) if (draft.people?.[party]?.alive) wake(draft, party, 'Breach of "' + target.text + '": ' + holderName(draft, entry.from) + ' owed '
    + (entry.effect === 'labour' ? owed + ' hands at ' : percent(owed) + '% of the upkeep of ') + (draft.places?.[entry.place ?? '']?.name ?? entry.place) + ' and gave ' + (entry.effect === 'labour' ? entry.amount : percent(entry.amount ?? 0) + '%') + '.', ruleId, null, 'broken_promise');
}

/** Marks a rule for compilation (inside a journal draft). The previous accepted form stays in force until a new one is accepted. */
export function requestCompile(draft: World, ruleId: string, sponsor: string, text: string, thread: string | null) {
  const rule = draft.settlementRules![ruleId];
  if (rule.compile && ['shown', 'pending'].includes(rule.compile.status)) rule.compile = { ...rule.compile, status: 'superseded' };
  rule.compile = { status: 'pending', key: compileKey(rule, 1), attempts: 0, text, sponsor, thread, revision: null, reason: null, requested: when(draft), accepted: null, proposal: null };
}

// ---------------------------------------------------------------- the world call (server side)

export type CompileRequest = { id: string; key: string; rule: string };
/** Compile calls the next scene needs: one per pending rule, keyed so a replay finds the recorded answer. */
export function compileRequests(world: World): CompileRequest[] {
  return Object.values(world.settlementRules ?? {}).filter(rule => rule.compile?.status === 'pending' && rule.end === null)
    .map(rule => ({ id: rule.compile!.key, key: rule.compile!.key, rule: rule.id }));
}
/** What the world sees to compile one rule: the text and the ids it may refer to. No examples, no suggestions. */
export function compileView(world: World, ruleId: string) {
  const rule = world.settlementRules![ruleId];
  const parties = rule.parties.filter(id => world.people?.[id]);
  const partyHouses = new Set(parties.map(id => world.people![id].household));
  const places = Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned'
    && (rule.places.includes(place.id) || ownersHouseholds(place).some(house => partyHouses.has(house)) || Object.values(place.holdings).some(amount => (amount ?? 0) > 0)));
  // E1: the run's resources are its codex.
  const resources = Object.keys(world.codexResources ?? {});
  return {
    rule: { id: rule.id, kind: rule.kind, text: rule.compile?.text ?? rule.text, year: st(world).clock.year },
    parties: parties.map(id => ({ id, name: nameOf(world, id), household: world.people![id].household, seat: world.people![id].seat })),
    households: Object.values(world.households ?? {}).filter(house => house.members.some(id => world.people?.[id]?.alive))
      .map(house => ({ id: house.id, name: house.name, members: house.members.filter(id => world.people?.[id]?.alive).length, stocks: house.stocks })),
    places: places.slice(-viewCaps.places).map(place => ({ id: place.id, name: place.name, purpose: place.purpose, owners: place.owners, holdings: place.holdings, status: place.status,
      // O7 (wave 10, profile v12): whether hands can be put to work there, and its yearly upkeep (what labour and upkeep effects may name).
      ...(wave10(world) ? { workplace: isWorkplace(world, place.id), upkeepPerYear: world.codexKinds?.[place.kind ?? '']?.upkeep ?? [] } : {}) })),
    seats: seatOrder(world).map(id => ({ id, holder: st(world).seats[id].holder })), seatCap,
    people: Object.values(world.people ?? {}).filter(person => isAdult(world, person)).slice(0, viewCaps.places).map(person => ({ id: person.id, name: person.name, household: person.household, seat: person.seat })),
    resources,
    skills: [...new Set(parties.flatMap(id => Object.keys(world.people![id].skills)))],
    /** H1: the current decision procedure, so a constitutional change can name its scopes, groups and offices. */
    constitution: procedureView(world),
  };
}
/** The constitution as the compiler sees it (no history). */
export function procedureView(world: World) {
  const { history: _history, ...rest } = constitutionOf(world);
  return rest;
}

// ---------------------------------------------------------------- validation

type Checked = { ok: true; effects: CompiledEffect[]; parties: string[]; scope: ConstitutionScope; constitution: ConstitutionChange | null } | { ok: false; reason: string };
const resourceKnown = (world: World, id: string) => !!world.codexResources?.[id];
const holderKnown = (world: World, id: string) => !!world.households?.[id] || !!world.places?.[id];
/** Next free seat id for a new seat: `seat-` plus one more than the highest numbered seat. */
export function nextSeatId(world: World, taken: Set<string> = new Set()) {
  const ids = [...Object.keys(st(world).seats), ...taken];
  const top = Math.max(0, ...ids.map(id => Number(id.split('-').at(-1))).filter(Number.isInteger));
  return 'seat-' + (top + 1);
}
/** Checks a compiled form against the world: allowed effect kinds only, known ids, sane amounts, the seat cap. */
export function validateCompile(world: World, rule: SettlementRule, value: unknown): Checked {
  const raw = value as { effects?: { kind?: unknown }[] } | undefined;
  // LAW O8 (wave 10): labour and upkeep effects (O8, O9) exist from profile v12; older runs refuse them as before.
  const known = (kind: unknown) => (compiledEffectKinds as readonly unknown[]).includes(kind) && (wave10(world) || !wave10Kinds.has(kind as CompiledEffect['kind']));
  const foreign = raw?.effects?.find(effect => !known(effect?.kind));
  if (foreign) return { ok: false, reason: 'an effect of kind "' + String(foreign.kind) + '" is not something a rule can enforce (only stocks, seats, access and teaching speed)' };
  const parsed = ruleCompileSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: 'the compiled form did not match the allowed shape (' + parsed.error.issues[0]?.path.join('.') + ')' };
  const parties = new Set(rule.parties.filter(id => world.people?.[id]?.alive));
  const partyHouses = [...new Set([...parties].map(id => world.people![id].household))];
  let newSeats = 0;
  const seatsTouched = new Set<string>();
  for (const effect of parsed.data.effects) {
    if (isStockMove(effect.kind)) {
      if (!effect.resource || !resourceKnown(world, effect.resource)) return { ok: false, reason: 'unknown resource ' + effect.resource };
      if (!effect.amount || effect.amount <= 0) return { ok: false, reason: 'a stock move needs a positive amount' };
      if (!effect.to || !holderKnown(world, effect.to)) return { ok: false, reason: 'unknown destination ' + effect.to };
      if (effect.from !== null && !holderKnown(world, effect.from)) return { ok: false, reason: 'unknown source ' + effect.from };
      if (effect.from === effect.to) return { ok: false, reason: 'a stock move needs different source and destination' };
      if (effect.from === null && !partyHouses.length) return { ok: false, reason: 'no party household to take from' };
      for (const id of [effect.from, effect.to]) {
        if (!id) continue;
        if (world.households?.[id]) { const voice = householdVoice(world, id); if (voice) parties.add(voice); }
        else for (const voice of placeOwnerVoices(world, world.places![id])) parties.add(voice);
      }
    } else if (isSeat(effect.kind)) {
      const seat = effect.from ? st(world).seats[effect.from] : undefined;
      if (effect.from && !seat) return { ok: false, reason: 'unknown seat ' + effect.from };
      if (effect.from && seatsTouched.has(effect.from)) return { ok: false, reason: 'two effects on seat ' + effect.from };
      if (effect.from) seatsTouched.add(effect.from);
      if (effect.kind === 'seat_remove' && !seat) return { ok: false, reason: 'seat_remove names no seat' };
      if (effect.kind !== 'seat_remove' && !seat) newSeats++;
      if (effect.kind === 'seat_hold' && seat?.holder) return { ok: false, reason: effect.from + ' is held; remove it or grant it instead' };
      if (effect.kind === 'seat_grant') {
        const person = effect.to ? world.people?.[effect.to] : undefined;
        if (!person?.alive || !isAdult(world, person)) return { ok: false, reason: 'a seat goes to a living adult' };
        if (person.seat) return { ok: false, reason: person.name + ' already holds a seat' };
        if (seat?.holder) return { ok: false, reason: effect.from + ' is held by someone else' };
        const voice = voiceOf(world, person.id);
        if (voice) parties.add(voice);
      }
      // H1: seats are decided under the constitution's `seats` scope (day 0: every seat holder, row K5).
      for (const id of decidersOf(world, constitutionOf(world).consent.seats, () => seatHolders(world))) parties.add(id);
    } else if (effect.kind === 'access') {
      const place = effect.place ? world.places?.[effect.place] : undefined;
      if (!place) return { ok: false, reason: 'unknown place ' + effect.place };
      if (effect.to !== null && !world.households?.[effect.to]) return { ok: false, reason: 'unknown household ' + effect.to };
      if (effect.resource !== null && !resourceKnown(world, effect.resource)) return { ok: false, reason: 'unknown resource ' + effect.resource };
      if (effect.amount === null || effect.amount < 0 || effect.amount > 1) return { ok: false, reason: 'access is a fraction of the holding between 0 and 1' };
      for (const voice of placeOwnerVoices(world, place)) parties.add(voice);
      if (effect.to) { const voice = householdVoice(world, effect.to); if (voice) parties.add(voice); }
    } else if (effect.kind === 'teaching_speed') {
      if (effect.amount === null || effect.amount < teachingSpeedRange.min || effect.amount > teachingSpeedRange.max)
        return { ok: false, reason: 'a teaching speed lies between ' + teachingSpeedRange.min + ' and ' + teachingSpeedRange.max };
    } else if (effect.kind === 'labour' || effect.kind === 'upkeep') {
      // O7 (wave 10, profile v12): hands committed to a workplace, or a share of a place's yearly upkeep, by named households.
      const place = effect.place ? world.places?.[effect.place] : undefined;
      // PLUMBING E25: hands and upkeep go to a place that stands (not a ruin, not an unbuilt site).
      if (!place || place.status === 'abandoned' || place.status === 'planned') return { ok: false, reason: 'unknown or unbuilt place ' + effect.place };
      if (effect.kind === 'labour' && !isWorkplace(world, place.id)) return { ok: false, reason: place.name + ' (' + place.id + ') is not a workplace: hands go to a place whose kind has workers and outputs' };
      if (effect.kind === 'upkeep' && !(world.codexKinds?.[place.kind ?? '']?.upkeep.length)) return { ok: false, reason: place.name + ' (' + place.id + ') has no upkeep to share' };
      if (effect.kind === 'labour' && !(effect.amount !== null && effect.amount > 0 && effect.amount <= kindBounds.maxOperators)) return { ok: false, reason: 'labour is a number of hands above 0 and at most ' + kindBounds.maxOperators };
      if (effect.kind === 'upkeep' && !(effect.amount !== null && effect.amount > 0 && effect.amount <= 1)) return { ok: false, reason: 'an upkeep share is a fraction above 0 and at most 1' };
      if (effect.from !== null && !world.households?.[effect.from]) return { ok: false, reason: 'unknown household ' + effect.from };
      if (effect.from === null && !partyHouses.length) return { ok: false, reason: 'no party household to take from' };
      for (const house of effect.from ? [effect.from] : partyHouses) { const voice = householdVoice(world, house); if (voice) parties.add(voice); }
      for (const voice of placeOwnerVoices(world, place)) parties.add(voice);
    }
  }
  const removed = parsed.data.effects.filter(effect => effect.kind === 'seat_remove').length;
  if (Object.keys(st(world).seats).length + newSeats - removed > seatCap) return { ok: false, reason: 'the settlement may have at most ' + seatCap + ' seats' };
  const change = parsed.data.constitution && hasChange(parsed.data.constitution) ? parsed.data.constitution : null;
  if (change) {
    const problem = checkConstitution(world, change);
    if (problem) return { ok: false, reason: problem };
    // H1, K7: a constitutional change is decided under the current constitution's own `constitution` scope.
    for (const id of decidersOf(world, constitutionOf(world).consent.constitution, () => [...parties])) parties.add(id);
  }
  const scope: ConstitutionScope = change ? 'constitution' : seatsTouched.size || newSeats ? 'seats' : 'rules';
  return { ok: true, effects: parsed.data.effects, parties: order(world, [...parties].filter(id => world.people?.[id]?.alive)), scope, constitution: change };
}

// ---------------------------------------------------------------- constitutional changes (H1)

const hasChange = (change: ConstitutionChange) => Object.values(change).some(value => value !== null);
/**
 * Checks a compiled constitutional change: groups name living people, offices are held by living adults (or vacant),
 * every group or office a rule refers to exists (now or in the same change), shares lie in (0, 1].
 */
export function checkConstitution(world: World, change: ConstitutionChange): string | null {
  const current = constitutionOf(world);
  const groups = new Set([...Object.keys(current.groups), ...(change.groups ?? []).map(group => group.id)]);
  const offices = new Set([...Object.keys(current.offices), ...(change.offices ?? []).map(office => office.id)]);
  for (const group of change.groups ?? []) {
    if (!group.id.trim()) return 'a group needs an id';
    const unknown = group.members.find(id => !world.people?.[id]?.alive);
    if (unknown) return 'group ' + group.id + ' names ' + unknown + ', who is not a living resident';
    // LAW K7: a constitutional change is checked against the world before it is put to the deciders.
    if (!group.members.length && !group.seats) return 'group ' + group.id + ' has no members';
  }
  for (const office of change.offices ?? []) {
    if (!office.id.trim()) return 'an office needs an id';
    // LAW K7: an office goes to a living adult, or stays vacant.
    if (office.holder && !isAdult(world, world.people?.[office.holder])) return 'office ' + office.id + ' goes to a living adult';
  }
  for (const item of change.consent ?? []) {
    const rule = item.rule;
    if (rule.deciders === 'group' && !groups.has(rule.group ?? '')) return 'the ' + item.scope + ' scope names an unknown group ' + rule.group;
    if (rule.threshold === 'office' && !offices.has(rule.office ?? '')) return 'the ' + item.scope + ' scope names an unknown office ' + rule.office;
    if (rule.threshold === 'share' && !(rule.share !== null && rule.share > 0 && rule.share <= 1)) return 'a share threshold lies above 0 and at most 1';
  }
  if (change.initiate?.who === 'group' && !groups.has(change.initiate.group ?? '')) return 'initiative is given to an unknown group ' + change.initiate.group;
  if (change.succession?.kind === 'appointed' && !offices.has(change.succession.office ?? '')) return 'appointed succession names an unknown office ' + change.succession.office;
  return null;
}
/** The constitution fields a change sets (each leaves the day-0 defaults list once residents have set it). */
export function changedFields(change: ConstitutionChange) {
  return [...(change.initiate ? ['initiate.who', 'initiate.householdConsent'] : []), ...(change.consent ?? []).map(item => 'consent.' + item.scope),
    ...(change.voice ? ['voice'] : []), ...(change.petitions !== null ? ['petitions'] : []), ...(change.succession ? ['succession'] : [])];
}
/** The constitution after a change (pure). */
export function amendConstitution(current: Constitution, change: ConstitutionChange, meta: { rule: string | null; thread: string | null; year: number; season: number; text: string }): Constitution {
  const fields = changedFields(change);
  const next: Constitution = structuredClone(current);
  if (change.initiate) next.initiate = { ...change.initiate };
  for (const item of change.consent ?? []) next.consent[item.scope] = { ...item.rule };
  if (change.voice) next.voice = change.voice;
  for (const group of change.groups ?? []) next.groups[group.id] = { ...group, members: [...new Set(group.members)] };
  for (const office of change.offices ?? []) next.offices[office.id] = { ...office };
  if (change.petitions !== null) next.petitions = change.petitions;
  if (change.succession) next.succession = { ...change.succession };
  next.version = current.version + 1;
  next.defaults = current.defaults.filter(field => !fields.includes(field));
  next.history = [...current.history, { version: next.version, ...meta }];
  return next;
}
export function describeConstitutionChange(world: World, change: ConstitutionChange) {
  const rule = (item: NonNullable<ConstitutionChange['consent']>[number]) => item.scope + ' decisions by ' + (item.rule.threshold === 'office' ? 'the ' + item.rule.office
    : (item.rule.threshold === 'share' ? 'a share ' + item.rule.share + ' of ' : item.rule.threshold === 'majority' ? 'a majority of ' : 'all of ') + (item.rule.deciders === 'group' ? item.rule.group : item.rule.deciders));
  return [
    change.initiate ? 'initiatives from ' + (change.initiate.who === 'group' ? change.initiate.group : change.initiate.who) + (change.initiate.householdConsent ? ', with the household voice’s consent' : ', with no household consent needed') : '',
    ...(change.consent ?? []).map(rule),
    change.voice ? 'a household speaks through ' + change.voice : '',
    // PLUMBING K7: a plain description of the change for the deciders.
    ...(change.groups ?? []).map(group => 'group ' + group.name + ': ' + [...group.members.map(id => nameOf(world, id)), ...(group.seats ? ['the seat holders'] : [])].join(', ')),
    // PLUMBING K7: a plain description of the change for the deciders.
    ...(change.offices ?? []).map(office => 'office ' + office.name + (office.holder ? ' held by ' + nameOf(world, office.holder) : ' vacant')),
    change.petitions === null ? '' : change.petitions ? 'households without a voice may petition for one' : 'no petitions for a voice',
    change.succession ? 'vacant seats: ' + change.succession.kind + (change.succession.text ? ' (' + change.succession.text + ')' : '') : '',
  ].filter(Boolean).join('; ');
}

// ---------------------------------------------------------------- describing a compiled form

const holderName = (world: World, id: string | null) => !id ? 'each party household' : world.households?.[id] ? householdName(world, id) : world.places?.[id]?.name ?? id;
export function describeEffect(world: World, effect: CompiledEffect) {
  switch (effect.kind) {
    case 'stock_move': case 'stock_move_yearly': case 'stock_move_once':
      return holderName(world, effect.from) + ' gives ' + effect.amount + ' ' + effect.resource + ' to ' + holderName(world, effect.to)
        + (effect.kind === 'stock_move' ? ' every season' : effect.kind === 'stock_move_yearly' ? ' every year' : ' once');
    case 'seat_grant': return (effect.from ?? 'a new seat') + ' goes to ' + nameOf(world, effect.to ?? '');
    case 'seat_hold': return (effect.from ?? 'a new seat') + ' is kept empty for the residents to fill';
    case 'seat_remove': return effect.from + ' ends';
    case 'access': return (effect.to ? householdName(world, effect.to) : 'every household') + ' may take a fraction ' + effect.amount + ' of the '
      + (effect.resource ?? 'stock') + ' at ' + (world.places?.[effect.place ?? '']?.name ?? effect.place) + ' each season';
    case 'teaching_speed': return 'teaching ' + (effect.skill ?? 'any skill') + ' goes at ' + effect.amount + ' times the usual pace';
    case 'labour': return holderName(world, effect.from) + ' puts ' + effect.amount + ' hands to work at ' + (world.places?.[effect.place ?? '']?.name ?? effect.place) + ' every season';
    case 'upkeep': return holderName(world, effect.from) + ' pays ' + percent(effect.amount ?? 0) + '% of the yearly upkeep of ' + (world.places?.[effect.place ?? '']?.name ?? effect.place);
  }
}
/**
 * V4 (Plumbing, wave 12, profile v14): what a compiled form makes the engine do, as data: the effects it enforces and any
 * change to how the settlement decides. The compiler's restatement of the wording (who, what, how much, when, on a breach)
 * is not shown to residents: it repeated the residents' own phrases back to everyone as engine text (live v13 century:
 * "only when real wear shows" reached every view through one compiled rule, and 290 of 1,106 initiatives reused it).
 */
export function enforcedForm(world: World, form: Pick<CompiledRule, 'effects' | 'constitution'>) {
  return { enforces: form.effects.map(effect => describeEffect(world, effect)), decidingChanges: form.constitution ? describeConstitutionChange(world, form.constitution) : null };
}
/** V4 (Plumbing, profile v14): a compiled form for an engine message: what is enforced, or that nothing is. */
const enforcedText = (world: World, form: Pick<CompiledRule, 'effects' | 'constitution'>) =>
  (form.effects.length ? 'The engine will enforce: ' + form.effects.map(effect => describeEffect(world, effect)).join('; ') + '.' : form.constitution ? '' : 'Nothing for the engine to enforce.')
  + (form.constitution ? ' The way the settlement decides changes: ' + describeConstitutionChange(world, form.constitution) + '.' : '');
/** V4 (Plumbing, profile v14): a rule named in feedback and engine messages: its id from v14 (residents see its words in their view), its quoted words before. */
const ruleNamed = (world: World, ruleId: string, text: string) => wave12(world) ? ruleId : '"' + text + '"';
export function describeCompiled(world: World, form: Pick<CompiledRule, 'who' | 'what' | 'amount' | 'when' | 'breach' | 'effects' | 'constitution'>) {
  return 'Who: ' + form.who + '. What: ' + form.what + '. How much: ' + form.amount + '. When: ' + form.when + '. On a breach: ' + form.breach + '. '
    + (form.effects.length ? 'The engine will enforce: ' + form.effects.map(effect => describeEffect(world, effect)).join('; ') + '.' : form.constitution ? '' : 'Nothing for the engine to enforce.')
    + (form.constitution ? ' The way the settlement decides changes: ' + describeConstitutionChange(world, form.constitution) + '.' : '');
}

// ---------------------------------------------------------------- recording compile results and the confirmation

const setCompile = (ctx: Ctx, ruleId: string, title: string, detail: string, patch: Partial<CompileState>) =>
  ctx.journal.emit({ category: 'agreement', title, detail, subject: ruleId, links: [ruleId] }, draft => {
    const rule = draft.settlementRules![ruleId];
    rule.compile = { ...rule.compile!, ...patch };
  });
/** The confirmation terms put to the parties: the rule as recorded, with its wording. */
function confirmTerms(world: World, rule: SettlementRule, parties: string[]): ActionTerms {
  const verb = rule.kind === 'custom' ? 'found_custom' : rule.kind === 'agreement' ? 'form_agreement' : 'change_rule';
  const text = rule.compile?.text ?? rule.text;
  return { verb, object: text.slice(0, termsLimits.object), people: parties.slice(0, termsLimits.people), zone: rule.zone, place: rule.places[0] ?? null, offer: null, rule: rule.terms, wording: text };
}
/** Applies the compile answers recorded in this scene's input (called once per scene, after the round or seasons). */
export function applyCompilations(ctx: Ctx) {
  const answers = ctx.input.compilations ?? {};
  for (const request of compileRequests(w(ctx))) {
    const result: CallResult<RuleCompile> | undefined = answers[request.key];
    if (!result) continue;
    const rule = w(ctx).settlementRules![request.rule];
    const state = rule.compile!;
    if (!result.value) {
      const attempts = state.attempts + 1;
      if (attempts >= compileAttempts) {
        setCompile(ctx, rule.id, 'Rule could not be compiled: ' + rule.text, result.error ?? 'No answer.', { status: 'failed', attempts, reason: result.error ?? 'no answer' });
        feedback(ctx, state.sponsor, 'The world could not put ' + ruleNamed(w(ctx), rule.id, state.text) + ' into an enforceable form; it stands as a record only.', [rule.id]);
      } else setCompile(ctx, rule.id, 'Rule compile retried: ' + rule.text, result.error ?? 'No answer.', { attempts, key: compileKey(rule, attempts + 1) });
      continue;
    }
    const checked = validateCompile(w(ctx), rule, result.value);
    if (!checked.ok) {
      setCompile(ctx, rule.id, 'Compiled form rejected: ' + rule.text, checked.reason, { status: 'rejected', attempts: state.attempts + 1, reason: checked.reason });
      for (const party of rule.parties) if (w(ctx).people?.[party]?.alive) feedback(ctx, party, 'The compiled form of ' + ruleNamed(w(ctx), rule.id, state.text) + ' was rejected: ' + checked.reason + '. It stands as a record only; you may reword it.', [rule.id]);
      continue;
    }
    const value = result.value;
    const proposal: CompiledRule = { who: value.who, what: value.what, amount: value.amount, when: value.when, breach: value.breach, effects: checked.effects, acceptedBy: [],
      ...(checked.constitution ? { constitution: checked.constitution } : {}) };
    if (!checked.effects.length && !checked.constitution) {
      // Nothing to enforce: a record of what the residents value. No confirmation needed.
      ctx.journal.emit({ category: 'agreement', title: 'Compiled (nothing to enforce): ' + rule.text, detail: describeCompiled(w(ctx), proposal), subject: rule.id, links: [rule.id] }, draft => {
        const target = draft.settlementRules![rule.id];
        target.compile = { ...target.compile!, status: 'empty', attempts: state.attempts + 1, proposal };
      });
      // O7 (wave 10, profile v12): the sponsor learns, as a fact, that the wording binds nothing the settlement enforces.
      if (wave10(w(ctx)) && w(ctx).people?.[state.sponsor]?.alive) feedback(ctx, state.sponsor, 'The world found nothing in ' + ruleNamed(w(ctx), rule.id, state.text) + ' for the settlement to enforce; it stands as a record of what was said.', [rule.id]);
      continue;
    }
    showToParties(ctx, rule.id, proposal, checked.parties, checked.scope);
  }
}
/** Puts the compiled form to the parties as a new revision of the rule's thread (or a new thread for a solo rule). */
function showToParties(ctx: Ctx, ruleId: string, proposal: CompiledRule, partiesIn: string[], scope: ConstitutionScope) {
  const world = w(ctx);
  const rule = world.settlementRules![ruleId];
  const state = rule.compile!;
  const sponsor = world.people?.[state.sponsor]?.alive ? state.sponsor : partiesIn[0];
  if (!sponsor) { setCompile(ctx, ruleId, 'Compiled form has no one to accept it', rule.text, { status: 'failed', reason: 'no living party' }); return; }
  const parties = order(world, [sponsor, ...partiesIn]);
  const terms = confirmTerms(world, rule, parties);
  // V4 (profile v14): the message names the rule by id and says what is enforced, not the compiler's restatement of the words.
  const text = 'The world compiled ' + ruleNamed(world, rule.id, state.text) + (wave12(world) ? '. ' + enforcedText(world, proposal) : '. ' + describeCompiled(world, proposal)) + ' It takes effect once it is agreed the way the settlement decides ' + scope + ' matters.';
  const existing: Thread | undefined = state.thread ? world.threads?.[state.thread] : undefined;
  let threadId: string;
  if (existing && existing.status !== 'open') {
    threadId = existing.id;
    ctx.journal.emit({ category: 'agreement', title: 'Compiled form put to the parties: ' + existing.topic, detail: describeCompiled(world, proposal), subject: threadId, links: [threadId, ruleId] }, draft => {
      const thread = draft.threads![threadId];
      thread.revisions = [...thread.revisions, { n: thread.revisions.length + 1, by: sponsor, terms, ...when(draft) }];
      thread.parties = order(draft, [...new Set([...thread.parties, ...parties])]);
      thread.status = 'open';
      thread.closed = null;
      thread.rounds = 0;
      thread.reopen = [];
      thread.responses = {};
      if (tierRank[thread.tier] < tierRank.consequential) thread.tier = 'consequential';
      // H1: the confirmation is decided under the scope of what it enforces (constitution, seats or rules).
      thread.scope = scope;
      thread.awaiting = consenting(draft, thread);
    });
  } else {
    threadId = openThread(ctx, sponsor, terms, parties.filter(id => id !== sponsor), 'action', 'Compiled form of: ' + state.text.slice(0, termsLimits.topic), text);
    ctx.journal.emit({ category: 'agreement', title: 'Every party must accept the compiled form', detail: state.text, subject: threadId, links: [threadId, ruleId] }, draft => {
      const thread = draft.threads![threadId];
      thread.responses = {};
      if (tierRank[thread.tier] < tierRank.consequential) thread.tier = 'consequential';
      thread.scope = scope;
      thread.awaiting = consenting(draft, thread);
    });
  }
  if (existing && existing.status !== 'open') threadMessage(ctx, threadId, sponsor, 'engine', text);
  const revision = w(ctx).threads![threadId].revisions.at(-1)!.n;
  ctx.journal.emit({ category: 'agreement', title: 'Compiled: ' + rule.text, detail: describeCompiled(w(ctx), proposal), subject: ruleId, links: [ruleId, threadId] }, draft => {
    const target = draft.settlementRules![ruleId];
    target.compile = { ...target.compile!, status: 'shown', attempts: state.attempts + 1, thread: threadId, revision, proposal };
    if (!target.thread) target.thread = threadId;
  });
}
/**
 * Called by execute() when a thread is agreed. If the agreed revision is a rule's compiled form, the form takes
 * effect (accepted by every consenting party) and its one-off effects apply. Returns true when it handled the agreement.
 * An agreement on different terms (a counter) supersedes the shown form and is executed normally.
 */
export function confirmCompiled(ctx: Ctx, threadId: string): boolean {
  const world = w(ctx);
  const thread = world.threads?.[threadId];
  const rule = Object.values(world.settlementRules ?? {}).find(item => item.compile?.status === 'shown' && item.compile.thread === threadId);
  if (!thread || !rule) return false;
  const state = rule.compile!;
  if (thread.revisions.at(-1)!.n !== state.revision) {
    setCompile(ctx, rule.id, 'Compiled form set aside: ' + rule.text, 'The parties agreed different terms instead.', { status: 'superseded' });
    return false;
  }
  const accepted = consenting(world, thread).filter(id => thread.responses[id] === 'accept');
  const acceptedBy = accepted.length ? accepted : [state.sponsor];
  ctx.journal.emit({ category: 'agreement', title: 'In force: ' + rule.text, detail: describeCompiled(world, state.proposal!), subject: rule.id, links: [rule.id, threadId] }, draft => {
    const target = draft.settlementRules![rule.id];
    target.compiled = { ...state.proposal!, acceptedBy };
    target.compile = { ...target.compile!, status: 'accepted', accepted: when(draft) };
    target.parties = [...new Set([...target.parties, ...acceptedBy])];
    // H1: a constitutional change takes effect with the rule (it passed under the constitution's own `constitution` scope).
    const change = state.proposal!.constitution;
    if (change) {
      target.kind = 'constitution';
      const s = st(draft);
      s.constitution = amendConstitution(constitutionOf(draft), change, { rule: rule.id, thread: threadId, ...when(draft), text: rule.text });
      for (const voice of new Set(Object.keys(draft.people ?? {}).map(id => voiceOf(draft, id)).filter((id): id is string => !!id))) {
        wake(draft, voice, 'The way the settlement decides has changed: ' + describeConstitutionChange(draft, change) + '.', rule.id, threadId, 'ruling', true);
      }
    }
  });
  for (const effect of state.proposal!.effects) {
    if (effect.kind === 'stock_move_once') moveStock(ctx, rule.id, effect);
    else if (isSeat(effect.kind)) applySeat(ctx, rule.id, effect, threadId);
    else if (effect.kind === 'access') logApplication(ctx, rule.id, { effect: 'access', place: effect.place, resource: effect.resource, amount: effect.amount, to: effect.to });
  }
  return true;
}

// ---------------------------------------------------------------- enforcement

function logApplication(ctx: Ctx, ruleId: string, entry: Partial<RuleApplication> & Pick<RuleApplication, 'effect'>) {
  ctx.journal.emit({ category: 'agreement', title: 'Rule applied: ' + entry.effect, detail: w(ctx).settlementRules![ruleId].text, subject: ruleId, links: [ruleId] }, draft => {
    const rule = draft.settlementRules![ruleId];
    const full: RuleApplication = { ...when(draft), place: null, resource: null, amount: null, from: null, to: null, seat: null, breach: false, ...entry };
    rule.applied = [...(rule.applied ?? []), full].slice(-appliedLogCap);
  });
}
const alive = (world: World, house: string) => (world.households?.[house]?.members ?? []).some(id => world.people?.[id]?.alive);
/** Moves stock under a compiled rule. A source that cannot pay in full gives what it has; the shortfall is a breach that wakes the parties. */
function moveStock(ctx: Ctx, ruleId: string, effect: CompiledEffect) {
  const world = w(ctx);
  const rule = world.settlementRules![ruleId];
  const resource = effect.resource!, amount = effect.amount!;
  const sources = effect.from ? [effect.from] : [...new Set(rule.parties.filter(id => world.people?.[id]?.alive).map(id => world.people![id].household))];
  const to = effect.to!;
  if (world.households?.[to] && !alive(world, to)) return;
  if (world.places?.[to] && ['abandoned', 'planned'].includes(world.places[to].status)) return;
  for (const from of sources) {
    if (from === to) continue;
    if (world.households?.[from] && !alive(world, from)) continue;
    const held = world.households?.[from] ? world.households[from].stocks[resource] ?? 0 : world.places?.[from]?.holdings[resource] ?? 0;
    const moved = round2(clamp(Math.min(amount, held), 0, amount));
    const breach = moved + stockEpsilon < amount;
    ctx.journal.emit({ category: breach ? 'failure' : 'agreement', title: (breach ? 'Breach of ' : 'Under ') + rule.text + ': ' + holderName(world, from) + ' gave ' + moved + ' ' + resource,
      detail: describeEffect(world, effect) + (breach ? ' (owed ' + amount + ')' : ''), subject: ruleId, links: [ruleId, from, to] }, draft => {
      if (moved > 0) {
        if (draft.households?.[from]) draft.households[from].stocks[resource] = round2((draft.households[from].stocks[resource] ?? 0) - moved);
        else draft.places![from].holdings[resource] = round2((draft.places![from].holdings[resource] ?? 0) - moved);
        if (draft.households?.[to]) draft.households[to].stocks[resource] = round2((draft.households[to].stocks[resource] ?? 0) + moved);
        else draft.places![to].holdings[resource] = round2((draft.places![to].holdings[resource] ?? 0) + moved);
      }
      const target = draft.settlementRules![ruleId];
      // Plumbing (pacing): a breach wakes the parties when it begins; while the same source keeps falling short it is
      // recorded each season but wakes no one again (a standing breach would otherwise call every party every season).
      const continuing = [...(target.applied ?? [])].reverse().find(item => item.effect === effect.kind && item.from === from && item.to === to)?.breach === true;
      target.applied = [...(target.applied ?? []), { ...when(draft), effect: effect.kind, place: draft.places?.[to] ? to : draft.places?.[from] ? from : null, resource, amount: moved,
        from, to, seat: null, breach }].slice(-appliedLogCap);
      // A breach wakes the parties; what follows (forgiveness, a new rule, a grudge) is theirs to decide. No trust changes here.
      if (breach && !continuing) for (const party of target.parties) wake(draft, party, 'Breach of "' + target.text + '": ' + holderName(draft, from) + ' owed ' + amount + ' ' + resource + ' and gave ' + moved + '.', ruleId, null, 'broken_promise');
    });
  }
}
function applySeat(ctx: Ctx, ruleId: string, effect: CompiledEffect, thread: string | null) {
  const world = w(ctx);
  const rule = world.settlementRules![ruleId];
  if (effect.kind === 'seat_remove') {
    const seat = effect.from!;
    if (!st(world).seats[seat]) return;
    const holder = st(world).seats[seat].holder;
    ctx.journal.emit({ category: 'agreement', title: seat + ' ends under ' + rule.text, detail: holder ? nameOf(world, holder) + ' steps down.' : 'It was empty.', subject: seat, links: [ruleId, ...(holder ? [holder] : [])] }, draft => {
      if (holder && draft.people?.[holder]) { draft.people[holder].seat = null; wake(draft, holder, seat + ' has ended under "' + rule.text + '".', ruleId, null, 'succession', true); }
      delete st(draft).seats[seat];
      const target = draft.settlementRules![ruleId];
      target.applied = [...(target.applied ?? []), { ...when(draft), effect: effect.kind, place: null, resource: null, amount: null, from: holder, to: null, seat, breach: false }].slice(-appliedLogCap);
    });
    return;
  }
  if (Object.keys(st(world).seats).length >= seatCap && !(effect.from && st(world).seats[effect.from])) {
    feedback(ctx, rule.compile?.sponsor ?? rule.parties[0], 'No seat was created under "' + rule.text + '": the settlement already has ' + seatCap + ' seats.', [ruleId]);
    return;
  }
  const seat: SeatId = effect.from && st(world).seats[effect.from] ? effect.from : effect.from ?? nextSeatId(world);
  if (effect.kind === 'seat_grant' && (!world.people?.[effect.to!]?.alive || world.people[effect.to!].seat || st(world).seats[seat]?.holder)) {
    feedback(ctx, rule.compile?.sponsor ?? rule.parties[0], 'The seat under "' + rule.text + '" could not be granted: the person or the seat is no longer free.', [ruleId]);
    return;
  }
  ctx.journal.emit({ category: 'agreement', title: (st(world).seats[seat] ? seat + ' held under ' : 'New seat ' + seat + ' under ') + rule.text, detail: describeEffect(world, effect), subject: seat, links: [ruleId] }, draft => {
    st(draft).seats[seat] ??= { id: seat, holder: null, heir: null, handover: null, history: [] };
    const target = draft.settlementRules![ruleId];
    target.applied = [...(target.applied ?? []), { ...when(draft), effect: effect.kind, place: null, resource: null, amount: null, from: null, to: effect.to, seat, breach: false }].slice(-appliedLogCap);
  });
  if (effect.kind === 'seat_grant') succeed(ctx, seat, effect.to!, 'granted under ' + rule.text, thread);
}
/**
 * Enforces every rule in force for one season: recurring stock moves (every season; yearly ones at the first season
 * of the year). Stream A calls this once per season, before consumption.
 */
export function applyCompiledRules(ctx: Ctx) {
  const season = st(w(ctx)).clock.season;
  for (const rule of Object.values(w(ctx).settlementRules ?? {})) {
    if (!inEffect(rule)) continue;
    for (const effect of rule.compiled!.effects) {
      if (effect.kind === 'stock_move' || (effect.kind === 'stock_move_yearly' && season === 0)) moveStock(ctx, rule.id, effect);
    }
  }
}
/**
 * Who may take a resource from a place this season (generalizes the old store check; Stream A calls it for withdrawals).
 * `fraction` is the share of the holding allowed per season, or null for no limit. Compiled access effects in force
 * decide first; an owner not named by any keeps full access (O4 Law fallback); otherwise the place's structured
 * access rule (some / most / all) applies.
 */
export function ruleAllows(world: World, placeId: string, household: string, resource: string): { allowed: boolean; fraction: number | null; rule: string | null } {
  const place = world.places?.[placeId];
  if (!place) return { allowed: false, fraction: 0, rule: null };
  const owner = ownersHouseholds(place).includes(household) || place.owners.some(item => item.kind === 'person' && world.people?.[item.id]?.household === household);
  let best: { fraction: number; rule: string } | null = null;
  for (const rule of Object.values(world.settlementRules ?? {})) {
    if (!inEffect(rule)) continue;
    for (const effect of rule.compiled!.effects) {
      if (effect.kind !== 'access' || effect.place !== placeId || (effect.resource !== null && effect.resource !== resource)) continue;
      if (effect.to !== null && effect.to !== household) continue;
      if (owner && effect.to === null) continue;
      if (!best || effect.amount! > best.fraction) best = { fraction: effect.amount!, rule: rule.id };
    }
  }
  if (best) return { allowed: best.fraction > 0, fraction: best.fraction, rule: best.rule };
  if (owner) return { allowed: true, fraction: null, rule: null };
  const rule = place.access ? world.settlementRules?.[place.access] : undefined;
  if (!rule?.terms || rule.end !== null) return { allowed: false, fraction: 0, rule: null };
  const included = rule.terms.who === 'everyone' || (rule.terms.who === 'named' && rule.terms.households.includes(household));
  return included ? { allowed: true, fraction: shareFraction[rule.terms.share], rule: rule.id } : { allowed: false, fraction: 0, rule: rule.id };
}
/** The teaching-speed factor rules in force give teaching between these two households (1 when none applies). */
export function teachingFactor(world: World, teacher: string, learner: string, skill: string) {
  const houses = [world.people?.[teacher]?.household, world.people?.[learner]?.household];
  let factor = 1;
  for (const rule of Object.values(world.settlementRules ?? {})) {
    if (!inEffect(rule)) continue;
    const ruleHouses = new Set(rule.parties.map(id => world.people?.[id]?.household));
    if (!houses.some(house => house && ruleHouses.has(house))) continue;
    for (const effect of rule.compiled!.effects) if (effect.kind === 'teaching_speed' && (effect.skill === null || effect.skill.toLowerCase() === skill)) factor *= effect.amount!;
  }
  return clamp(factor, teachingSpeedRange.min, teachingSpeedRange.max);
}
