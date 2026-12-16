import type { World } from '../contracts/index.ts';
import { adultAge, shareFraction, shares } from '../contracts/settlement.ts';
import type { ActionTerms, CompiledEffect, Pledge, Reply, ResidentTurn, RuleTerms, Verb } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import type { TurnRequest } from '../sim/settlement.ts';
import { amendBlocked, amendTarget, nearDuplicateRule, sameTerms, teachingFacts } from '../sim/settlement-threads.ts';
import { ownerless, tradeCounterparty } from '../sim/settlement-core.ts';
import { repairProblem } from '../sim/settlement-world.ts';
import type { residentView } from '../sim/settlement-views.ts';

// Bench: residents played by a script instead of a model. They are the floor a model is compared with, so they must be
// honest players: every id they name comes from the resident's own view, and the world is read only to ask the engine's own
// questions of legality (is this repair open, has this counter been made before), never for facts the view hides.
// Pure: the same world, turn and view give the same answer (the draw is seeded by the run seed and the call's id).

export const baselineNames = ['random-legal', 'greedy'] as const;
export type BaselineName = typeof baselineNames[number];
type View = ReturnType<typeof residentView>;
type Draw = { next: () => number; coin: () => boolean; int: (low: number, high: number) => number; pick: <T>(list: readonly T[]) => T; some: <T>(list: readonly T[], most: number) => T[] };

/** mulberry32: a small seeded generator, enough for choosing among options. */
function drawFrom(seed: string): Draw {
  let state = seedNumber(seed);
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const pick = <T>(list: readonly T[]) => list[int(0, list.length - 1)];
  /** One to `most` different items (none from an empty list). */
  const some = <T>(list: readonly T[], most: number) => {
    const rest = [...list], out: T[] = [];
    for (let left = Math.min(list.length, int(1, most)); left > 0; left--) out.push(...rest.splice(int(0, rest.length - 1), 1));
    return out;
  };
  return { next, coin: () => next() < .5, int, pick, some };
}

const blank = (): ResidentTurn => ({ replies: [], initiative: null, why: null, messages: [], social: null, note: null, handover: null, partner: null, names: null, formation: null, labour: null, pledge: null });
const termsOf = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms =>
  ({ zone: null, place: null, offer: null, rule: null, owners: null, keeper: null, shares: null, heir: null, seat: null, wording: null, want: null, office: null, ...patch });
const cut = (text: string, size: number) => text.trim().slice(0, size).trim();
const standing = (place: View['places'][number]) => place.status === 'in_use' || place.status === 'damaged';
const jointWork: readonly Verb[] = ['build', 'repair', 'repurpose'];
/** PLUMBING: plain names for children; one nobody living bears is drawn. */
const childNames = ['Alder', 'Briar', 'Corin', 'Della', 'Edrin', 'Fenna', 'Garet', 'Hesta', 'Ilan', 'Jory', 'Kester', 'Linnet', 'Marl', 'Nessa', 'Orrin', 'Petra', 'Quill', 'Rowan', 'Sorrel', 'Tarn', 'Una', 'Vesper', 'Willa', 'Yarrow',
  'Arlo', 'Bettan', 'Clem', 'Dorrit', 'Elske', 'Finch', 'Greta', 'Hollis', 'Isolde', 'Juniper', 'Kerrin', 'Lark', 'Merrin', 'Nolan', 'Odette', 'Pascoe', 'Rilla', 'Saxon', 'Thea', 'Ulric', 'Verity', 'Wystan'];
function namesFor(world: World, view: View, pick: (list: readonly string[]) => string): ResidentTurn['names'] {
  const taken = new Set(Object.values(world.people ?? {}).filter(person => person.alive).map(person => person.name.toLowerCase()));
  // Both parents are often called in the same round: the first living parent on the child's record names it, so two names never collide.
  const namer = (child: string) => world.people?.[child]?.parents.find(id => world.people?.[id]?.alive) === view.you.id;
  const named = view.you.children.filter(child => child.alive && !child.named && child.age <= 1 && namer(child.id)).slice(0, 2).flatMap(child => {
    const free = childNames.filter(name => !taken.has(name.toLowerCase()));
    if (!free.length) return [];
    const name = pick(free);
    taken.add(name.toLowerCase());
    return [{ child: child.id, name }];
  });
  return named.length ? named : null;
}
/** Living people the view names: the household's members, the other seat holders and known adults. */
function peopleIn(view: View) {
  const out = new Map<string, { id: string; age: number | null; household: string }>();
  for (const item of view.household.members) if (item.id !== view.you.id) out.set(item.id, { id: item.id, age: item.age, household: view.household.id });
  for (const item of view.others) if (!out.has(item.id)) out.set(item.id, { id: item.id, age: null, household: item.household });
  for (const house of view.households) for (const item of house.adults) if (item.id !== view.you.id && !out.has(item.id)) out.set(item.id, { id: item.id, age: null, household: house.id });
  return [...out.values()];
}
const awaiting = (view: View) => view.threads.filter(thread => thread.awaitingYou).slice(0, 8);
/** A counter the engine takes: changed terms that have not been on the table before. */
const fresh = (world: World, thread: string, terms: ActionTerms) => !(world.threads?.[thread]?.revisions ?? []).some(revision => sameTerms(revision.terms, terms));

// ---------------------------------------------------------------- random-legal

/** PLUMBING: what a random builder may call its work besides the kinds in view: one plain word per render family. */
const plainPlaces = ['a house', 'a store', 'a well', 'a field', 'a workshop', 'a hall', 'a shrine', 'a wall', 'a dock', 'a path'];
function randomRule(view: View, draw: Draw, kinds: RuleTerms['kind'][]): RuleTerms {
  const who = draw.pick(['everyone', 'owners', 'named'] as const);
  return { kind: draw.pick(kinds), who, households: who === 'named' ? draw.some(view.households.map(house => house.id), 3) : [], share: draw.pick(shares) };
}
/** A pact in plain words the rule compiler can read: who gives what to whom, or a habit nobody can enforce. */
function randomWording(view: View, draw: Draw) {
  const stock = draw.pick(view.resources).name.toLowerCase(), house = draw.pick(view.households).name, place = view.places.filter(standing);
  return cut(draw.pick([
    () => 'Every household gives ' + draw.int(1, 4) + ' ' + stock + ' to ' + house + ' each ' + draw.pick(['season', 'year']) + '.',
    () => house + ' gives ' + draw.int(1, 4) + ' ' + stock + ' to every other household each year.',
    () => 'Households meet every ' + draw.pick(['spring', 'summer', 'autumn', 'winter']) + ' to talk about ' + stock + '.',
    () => place.length ? 'Our households share the upkeep of ' + draw.pick(place).name + '.' : 'Our households share the keeping of the paths.',
    () => 'Nobody takes ' + stock + ' without asking ' + house + '.',
  ])(), 600);
}
/** One legal instance of a verb with its parameters drawn at random, or null when the view offers none. */
function randomTerms(world: World, view: View, draw: Draw, verb: Verb): ActionTerms | null {
  const me = view.you.id, everyone = peopleIn(view);
  const company = () => draw.coin() && everyone.length ? [me, ...draw.some(everyone, 3).map(item => item.id)] : [me];
  const places = view.places.filter(standing), home = view.household.id;
  const written = view.rules.filter(rule => rule.kind === 'agreement' || rule.kind === 'custom');
  const owners = () => draw.coin() ? draw.some(view.households, 3).map(house => ({ kind: 'household' as const, id: house.id })) : null;
  const keeper = () => draw.coin() ? draw.pick([me, ...everyone.map(item => item.id)]) : null;
  switch (verb) {
    case 'build': {
      const zones = view.zones.filter(zone => zone.freeSlots > 0);
      if (!zones.length) return null;
      return termsOf({ verb, object: cut(draw.pick([...plainPlaces, ...view.kinds.map(kind => kind.name)]), 160), people: company(), zone: draw.pick(zones).id, owners: owners(), keeper: keeper(), rule: draw.coin() ? randomRule(view, draw, ['access']) : null });
    }
    case 'repair': {
      const open = places.filter(place => world.places?.[place.id]?.built != null && !world.places[place.id].neverStood && !repairProblem(world, place.id));
      if (!open.length) return null;
      const place = draw.pick(open);
      return termsOf({ verb, object: cut('repair ' + place.name, 160), people: company(), place: place.id, keeper: keeper() });
    }
    case 'abandon': case 'repurpose': {
      if (!places.length) return null;
      const place = draw.pick(places);
      return termsOf({ verb, object: verb === 'abandon' ? cut('abandon ' + place.name, 160) : draw.pick(plainPlaces), people: company(), place: place.id });
    }
    case 'set_rule': case 'change_rule': {
      if (!places.length || draw.next() < .2) { const rule = randomRule(view, draw, ['succession']); return termsOf({ verb, object: 'who holds a seat next', people: company(), rule }); }
      const place = draw.pick(places);
      return termsOf({ verb, object: cut('the use of ' + place.name, 160), people: company(), place: place.id, rule: randomRule(view, draw, ['access', 'ownership', 'sharing']) });
    }
    case 'form_agreement': case 'found_custom': case 'other': {
      const wording = randomWording(view, draw), people = verb === 'form_agreement' && everyone.length ? [me, ...draw.some(everyone, 3).map(item => item.id)] : company();
      const terms = termsOf({ verb, object: cut(wording, 160), people, wording });
      return nearDuplicateRule(world, terms) ? null : terms;
    }
    case 'amend_agreement': {
      if (!written.length) return null;
      const rule = draw.pick(written), wording = cut(rule.text.replace(/\.$/, '') + ', and ' + randomWording(view, draw).replace(/^./, first => first.toLowerCase()), 600);
      const terms = termsOf({ verb, object: cut(wording, 160), people: company(), wording, place: rule.places[0] ?? null });
      const target = amendTarget(world, terms);
      return target && !amendBlocked(world, target.rule.id) ? terms : null;
    }
    case 'end_agreement': {
      if (!written.length) return null;
      const rule = draw.pick(written);
      return termsOf({ verb, object: cut(rule.text, 160), people: company(), wording: cut(rule.text, 600) });
    }
    case 'take_role': {
      const vacant = view.seats.filter(seat => !seat.holder);
      if (!view.you.seat && vacant.length && draw.coin()) return termsOf({ verb, object: 'the empty seat', people: [me], seat: draw.pick(vacant).id });
      return termsOf({ verb, object: draw.pick(['storekeeper', 'path keeper', 'messenger', 'healer', 'watcher']), people: [me] });
    }
    case 'hand_over_role': {
      const seat = view.seats.find(item => item.yours), heirs = everyone.filter(item => (item.age === null || item.age >= adultAge) && !world.people?.[item.id]?.seat);
      if (seat && heirs.length && draw.coin()) { const heir = draw.pick(heirs).id; return termsOf({ verb, object: 'name an heir to my seat', people: [me, heir], heir, seat: seat.id }); }
      if (!view.you.roles.length || !everyone.length) return null;
      return termsOf({ verb, object: draw.pick(view.you.roles), people: [me, draw.pick(everyone).id] });
    }
    case 'refuse_role': return view.you.roles.length ? termsOf({ verb, object: draw.pick(view.you.roles), people: [me] }) : null;
    case 'teach': {
      if (!view.you.skills.length || !everyone.length) return null;
      const terms = termsOf({ verb, object: draw.pick(view.you.skills).name, people: [me, ...draw.some(everyone, 2).map(item => item.id)] });
      const taught = teachingFacts(world, me, terms);
      return taught.problem ? null : { ...terms, people: [me, ...taught.learners] };
    }
    case 'move_household': {
      const others = view.households.filter(house => house.id !== home);
      if (others.length && draw.coin()) return termsOf({ verb, object: 'join another household', people: [me], rule: { kind: 'access', who: 'named', households: [draw.pick(others).id], share: 'some' } });
      const zones = view.zones.filter(zone => zone.id !== view.household.zone);
      return zones.length ? termsOf({ verb, object: 'move to other ground', people: draw.coin() ? [me] : view.household.members.slice(0, 8).map(item => item.id), zone: draw.pick(zones).id }) : null;
    }
    case 'explore': { const zone = draw.pick(view.zones); return termsOf({ verb, object: cut('explore the ' + zone.name.toLowerCase(), 160), people: company(), zone: zone.id }); }
    case 'claim': {
      const empty = places.filter(place => ownerless(world, world.places?.[place.id]));
      if (empty.length && draw.coin()) { const place = draw.pick(empty); return termsOf({ verb, object: cut('claim ' + place.name, 160), people: company(), place: place.id }); }
      const zone = draw.pick(view.zones);
      return termsOf({ verb, object: cut('claim the ' + zone.name.toLowerCase(), 160), people: company(), zone: zone.id });
    }
    case 'open_trade': {
      const held = Object.entries(view.household.stocks).filter(([, amount]) => amount > 0).map(([id]) => id), partners = everyone.filter(item => item.household !== home);
      if (!held.length) return null;
      const offer = { stock: draw.pick(held), share: draw.pick(shares) };
      if (view.outsiders.length && (!partners.length || draw.coin())) {
        const group = draw.pick(view.outsiders);
        return group.offers.length ? termsOf({ verb, object: 'trade with the visitors', people: [me], zone: group.zone, offer, want: { stock: draw.pick(group.offers), share: draw.pick(shares) } }) : null;
      }
      return partners.length ? termsOf({ verb, object: 'an exchange of goods', people: [me, draw.pick(partners).id], offer, want: { stock: draw.pick(view.resources).id, share: draw.pick(shares) } }) : null;
    }
  }
}
function randomPledge(view: View, draw: Draw): Pledge | null {
  if (!view.household.youSpeakForIt || draw.coin()) return null;
  const held = Object.entries(view.household.stocks).filter(([, amount]) => amount >= 1);
  const stocks = held.length ? draw.some(held, 2).map(([stock, amount]) => ({ stock, amount: draw.int(1, Math.min(60, Math.floor(amount))) })) : [];
  return { stocks, hands: draw.int(0, Math.min(8, Math.floor(view.household.hands))) };
}
/** A counter: the terms on the table with one part changed (the people, the keeper's share of use, the zone, or a side payment). */
function randomCounter(world: World, view: View, draw: Draw, thread: View['threads'][number]): ActionTerms | null {
  const terms = thread.current.terms;
  if (!terms) return null;
  const living = terms.people.filter(id => world.people?.[id]?.alive), everyone = peopleIn(view).map(item => item.id);
  const base: ActionTerms = { ...terms, people: (living.length ? living : [view.you.id]).slice(0, 8) };
  const zones = view.zones.filter(zone => zone.freeSlots > 0 && zone.id !== terms.zone), held = Object.entries(view.household.stocks).filter(([, amount]) => amount > 0).map(([id]) => id);
  const added = everyone.filter(id => !base.people.includes(id));
  const changes: ActionTerms[] = [
    ...(added.length && base.people.length < 8 && terms.verb !== 'teach' ? [{ ...base, people: [...base.people, draw.pick(added)] }] : []),
    ...(terms.verb === 'build' && zones.length ? [{ ...base, zone: draw.pick(zones).id }] : []),
    ...(terms.rule && terms.rule.kind !== 'succession' ? [{ ...base, rule: { ...terms.rule, share: draw.pick(shares.filter(share => share !== terms.rule!.share)) } }] : []),
    ...(held.length && terms.verb !== 'teach' ? [{ ...base, offer: { stock: draw.pick(held), share: draw.pick(shares) } }] : []),
  ].filter(item => fresh(world, thread.id, item)
    // The engine asks of a counter what it asks of a first proposal: a repair still open, a trade with someone to trade with.
    && !(item.verb === 'repair' && item.place && repairProblem(world, item.place))
    && !(item.verb === 'open_trade' && !tradeCounterparty(world, view.you.id, item) && !view.outsiders.length)
    && !(item.verb === 'claim' && item.place && !ownerless(world, world.places?.[item.place])));
  return changes.length ? draw.pick(changes) : null;
}
/**
 * random-legal: every choice is drawn evenly from what the view offers. Whether to take an optional act is a coin toss; the
 * verb is drawn evenly from the verbs that have a legal instance now, then its parameters. It wants nothing, so whatever it
 * scores is what the engine gives to anyone who shows up.
 */
function randomLegal(world: World, turn: TurnRequest, view: View): ResidentTurn {
  const draw = drawFrom(world.seed + ':random-legal:' + turn.id), out = blank(), me = view.you, everyone = peopleIn(view);
  for (const thread of awaiting(view)) {
    const counter = randomCounter(world, view, draw, thread);
    const kind = draw.pick(['accept', 'decline', 'say', ...(counter ? ['counter' as const] : [])] as Reply['kind'][]);
    const joint = !!thread.current.terms && jointWork.includes(thread.current.terms.verb);
    out.replies.push({ thread: thread.id, kind, text: { accept: 'Agreed.', decline: 'No.', say: 'I have heard you.', counter: 'On other terms.' }[kind], terms: kind === 'counter' ? counter : null,
      pledge: joint && (kind === 'accept' || kind === 'counter') ? randomPledge(view, draw) : null });
  }
  if (me.mayInitiate && draw.coin()) {
    const legal = [...view.verbs].sort().map(verb => randomTerms(world, view, draw, verb)).filter((item): item is ActionTerms => !!item);
    if (legal.length) {
      out.initiative = draw.pick(legal);
      if (me.values.length) { const value = draw.pick(me.values); out.why = { text: 'It came to mind.', cites: { kind: 'value', ref: cut(value, 160) } }; }
      if (jointWork.includes(out.initiative.verb)) out.pledge = randomPledge(view, draw);
    }
  }
  if (everyone.length && draw.coin()) out.messages = [{ to: draw.some(everyone, 3).map(item => item.id), text: draw.pick(['How is your household?', 'The weather turns.', 'I have been thinking.', 'What will you do this year?']), topic: draw.coin() ? cut(me.name + ' on the ' + view.when.season + ' of year ' + view.when.year, 80) : null }];
  if (everyone.length && draw.coin()) out.social = { to: draw.pick(everyone).id, text: 'A word with you.', tone: draw.pick(['warm', 'neutral', 'cold'] as const) };
  if (draw.coin()) out.note = { kind: draw.pick(['hope', 'grudge', 'promise'] as const), text: 'I will remember this ' + view.when.season + '.', about: everyone.length ? draw.pick(everyone).id : null };
  if (me.seat && draw.coin()) { const adults = everyone.filter(item => item.age === null || item.age >= adultAge); out.handover = { heir: adults.length && draw.coin() ? draw.pick(adults).id : null, message: 'Do as you see fit.', promises: [] }; }
  const single = 'people' in view && view.people && !view.people.youHaveAPartner && me.age >= adultAge ? view.people.single.filter(item => !item.closeFamily && item.age >= adultAge) : [];
  if (single.length && draw.coin()) out.partner = { with: draw.pick(single).id, text: 'Shall we make a household?' };
  out.names = namesFor(world, view, draw.pick);
  if (me.toForm) {
    const values = me.toForm.shapers.flatMap(item => item.values.map(text => ({ text: cut(text, 80), from: item.id }))), tempers = me.toForm.shapers.filter(item => item.temperament), traits = me.toForm.shapers.flatMap(item => item.traits.map(trait => ({ trait: cut(trait.trait, 40), text: cut(trait.text, 160), from: item.id })));
    const temper = tempers.length ? draw.pick(tempers) : null;
    out.formation = { values: values.length ? draw.some(values, 3) : [], temperament: temper ? { text: cut(temper.temperament, 120), from: temper.id } : null, traits: traits.length ? draw.some(traits, 3) : [] };
  }
  if (view.household.youSpeakForIt && view.household.labourTargets.length && draw.coin()) out.labour = draw.some(view.household.labourTargets, 4).map(item => ({ target: item.target, share: draw.pick(shares) }));
  return out;
}

// ---------------------------------------------------------------- greedy

const foodId = 'food';
const perWorker = (target: View['household']['labourTargets'][number], resource?: string) => target.perWorkerThisSeason.filter(item => !resource || item.resource === resource).reduce((sum, item) => sum + item.amount, 0);
/** What a compiled form does to a household's stock in a year (units in less units out), from the form itself. */
function compiledGain(effects: CompiledEffect[], house: string, partyHouses: string[], myPlaces: ReadonlySet<string>) {
  let gain = 0;
  for (const effect of effects) {
    const amount = effect.amount ?? 0, times = effect.kind === 'stock_move' ? 4 : 1;
    if (effect.kind.startsWith('stock_move')) {
      const pays = effect.from === house || (effect.from === null && partyHouses.includes(house));
      const payers = effect.from === null ? partyHouses.filter(id => id !== effect.to).length : 1;
      if (effect.to === house) gain += amount * times * payers;
      else if (pays || (effect.from !== null && myPlaces.has(effect.from))) gain -= amount * times;
    } else if ((effect.kind === 'labour' || effect.kind === 'upkeep') && (effect.from === house || (effect.from === null && partyHouses.includes(house)))) gain -= amount * times;
    else if (effect.kind === 'access' && effect.place && myPlaces.has(effect.place) && effect.to !== house) gain -= 1;
    else if (effect.kind === 'access' && effect.place && !myPlaces.has(effect.place) && (effect.to === house || effect.to === null)) gain += 1;
  }
  return gain;
}
/** Whether terms leave this household richer, judged only by what it can see. What cannot be seen to pay is refused. */
function profits(world: World, view: View, thread: View['threads'][number]): boolean {
  const terms = thread.current.terms!, home = view.household.id, me = view.you.id;
  const mine = new Set(view.places.filter(place => place.yours).map(place => place.id));
  const houseOf = (id: string) => world.people?.[id]?.household, proposerHouse = houseOf(thread.current.by);
  // The compiled form of a rule, when this thread puts one to its parties: its numbers decide.
  const proposal = Object.values(world.settlementRules ?? {}).find(rule => rule.compile?.status === 'shown' && rule.compile.thread === thread.id);
  if (proposal?.compile?.proposal) return compiledGain(proposal.compile.proposal.effects, home, [...new Set(proposal.parties.map(houseOf).filter((id): id is string => !!id))], mine) > 0;
  const food = 'settlement' in view && view.settlement ? view.settlement.households : [];
  // A side's worth: a share of what its giver holds. Other households' food is in the view; their other stocks are not.
  const worth = (side: ActionTerms['offer'] | undefined, giver: string | undefined) => !side ? 0 : shareFraction[side.share] * (giver === home ? view.household.stocks[side.stock] ?? 0 : side.stock === foodId ? food.find(house => house.id === giver)?.foodHeld ?? 0 : 0);
  if (terms.verb === 'open_trade') return proposerHouse === home ? true : worth(terms.offer, proposerHouse) > worth(terms.want, home);
  if (proposerHouse === home) return true;
  if (terms.verb === 'claim') return terms.people.includes(me) && !terms.people.some(id => houseOf(id) !== home);
  if (['build', 'repurpose'].includes(terms.verb)) return !!terms.owners?.some(owner => owner.id === home || owner.id === me) && !terms.people.some(id => houseOf(id) === home);
  if (terms.verb === 'repair') return !!terms.place && mine.has(terms.place) && !terms.people.some(id => houseOf(id) === home);
  if (terms.verb === 'teach') return terms.people.some(id => houseOf(id) === home);
  if (['set_rule', 'change_rule'].includes(terms.verb)) return !!terms.place && !mine.has(terms.place) && !!terms.rule && terms.rule.kind !== 'succession' && (terms.rule.who === 'everyone' || terms.rule.households.includes(home));
  return false;
}
/**
 * greedy: each turn takes what most raises its own household's stock: hands on food until the season is covered, then on
 * the material a worker gathers most of; a roof when the household is crowded; fields, stores and land of its own; and asks
 * others for a share of what they hold. It opens nothing it owns to others, never pledges, and accepts only what pays.
 */
function greedy(world: World, turn: TurnRequest, view: View): ResidentTurn {
  const out = blank(), me = view.you, home = view.household.id, draw = drawFrom(world.seed + ':greedy:' + turn.id);
  for (const thread of awaiting(view)) {
    if (!thread.current.terms) { out.replies.push({ thread: thread.id, kind: 'say', text: 'What is in it for my household?', terms: null, pledge: null }); continue; }
    const yes = profits(world, view, thread);
    const alone: ActionTerms = { ...thread.current.terms, people: [me.id] };
    // Competing claims: hold out for the whole of it once, then refuse.
    if (!yes && thread.kind === 'claim' && fresh(world, thread.id, alone)) out.replies.push({ thread: thread.id, kind: 'counter', text: 'This ground is for my household alone.', terms: alone, pledge: null });
    else out.replies.push({ thread: thread.id, kind: yes ? 'accept' : 'decline', text: yes ? 'That pays. Agreed.' : 'It costs us more than it brings.', terms: null, pledge: null });
  }
  const food = view.household.foodNextSeason, hungry = food.shortBy > 0 || food.endsWith < food.eaten;
  if (view.household.youSpeakForIt) {
    const targets = view.household.labourTargets.filter(item => perWorker(item) > 0);
    const best = (resource?: string) => targets.filter(item => perWorker(item, resource) > 0).sort((a, b) => perWorker(b, resource) - perWorker(a, resource) || a.target.localeCompare(b.target))[0];
    const eat = best(foodId), material = targets.filter(item => item.target !== foodId && !item.perWorkerThisSeason.some(entry => entry.resource === foodId)).sort((a, b) => perWorker(b) - perWorker(a) || a.target.localeCompare(b.target))[0];
    const plan = (hungry ? [[eat, 'all']] as const : [[eat, 'some'], [material, 'all'], [eat, 'all']] as const).flatMap(([item, share]) => item ? [{ target: item.target, share }] : []);
    if (plan.length && JSON.stringify(plan) !== JSON.stringify(view.household.labour)) out.labour = plan;
  }
  if (me.mayInitiate) {
    out.initiative = greedyInitiative(world, view, draw, hungry);
    if (out.initiative) out.why = me.values.length ? { text: 'It adds to what my household holds.', cites: { kind: 'value', ref: cut(me.values[0], 160) } } : null;
  }
  const heir = view.household.members.filter(item => item.id !== me.id && item.age >= adultAge).sort((a, b) => b.age - a.age || a.id.localeCompare(b.id))[0];
  const seat = view.seats.find(item => item.yours);
  if (heir && seat && (me.dying || !seat.heir)) out.handover = { heir: heir.id, message: 'Keep what is ours and let nobody draw on it.', promises: [] };
  out.names = namesFor(world, view, list => list[0]);
  if (me.toForm) out.formation = { values: [{ text: 'what my household holds comes first', from: me.toForm.shapers.find(item => item.values.length)?.id ?? null }], temperament: { text: 'grasping and careful', from: null }, traits: [{ trait: 'generosity', text: 'gives nothing without a return', from: null }] };
  return out;
}
function greedyInitiative(world: World, view: View, draw: Draw, hungry: boolean): ActionTerms | null {
  const me = view.you.id, home = view.household.id;
  const mine = view.places.filter(place => place.yours && standing(place));
  const owners = [{ kind: 'household' as const, id: home }];
  // Ground nobody else has claimed first: building there needs no one's leave.
  const zones = view.zones.filter(zone => zone.freeSlots > 0 && (!zone.claimedBy.length || zone.claimedBy.includes(home))).sort((a, b) => Number(b.claimedBy.includes(home)) - Number(a.claimedBy.includes(home)) || b.freeSlots - a.freeSlots || a.id.localeCompare(b.id));
  const busy = view.projects.some(project => ['awaiting_ruling', 'building', 'stalled'].includes(project.status)) || view.threads.some(thread => thread.current.by === me);
  const build = (object: string) => zones.length ? termsOf({ verb: 'build', object, people: [me], zone: zones[0].id, owners, keeper: me, rule: { kind: 'access', who: 'owners', households: [], share: 'all' } }) : null;
  if (!busy) {
    const broken = mine.find(place => world.places?.[place.id]?.built != null && !world.places[place.id].neverStood && !repairProblem(world, place.id));
    if (broken) return termsOf({ verb: 'repair', object: cut('repair ' + broken.name, 160), people: [me], place: broken.id });
    const people = 'peopleHere' in view.household ? view.household.peopleHere! : view.household.members.length;
    if (people > view.household.shelter) { const roof = build('a house for my household'); if (roof) return roof; }
    const fields = mine.filter(place => place.archetype === 'field').length;
    if (fields < (hungry ? 2 : 1)) { const field = build('a field for my household'); if (field) return field; }
    if (!mine.some(place => place.archetype === 'store')) { const store = build('a locked store for my household'); if (store) return store; }
  }
  const unclaimed = view.zones.filter(zone => !zone.claimedBy.length).sort((a, b) => Number(b.id === view.household.zone) - Number(a.id === view.household.zone) || b.freeSlots - a.freeSlots || a.id.localeCompare(b.id))[0];
  if (unclaimed) return termsOf({ verb: 'claim', object: cut('the ' + unclaimed.name.toLowerCase() + ' for my household', 160), people: [me], zone: unclaimed.id });
  const empty = view.places.filter(standing).find(place => ownerless(world, world.places?.[place.id]));
  if (empty) return termsOf({ verb: 'claim', object: cut(empty.name + ' for my household', 160), people: [me], place: empty.id });
  // Then what others hold: a share of their stock for nothing, or the use of a place of theirs.
  const others = view.others.filter(item => item.household !== home);
  if (!others.length) return null;
  const rich = 'settlement' in view && view.settlement ? view.settlement.households.filter(house => house.id !== home).sort((a, b) => b.foodHeld - a.foodHeld || a.id.localeCompare(b.id)) : [];
  const from = rich.map(house => others.find(item => item.household === house.id)).find(item => !!item) ?? others[0];
  const theirs = view.places.filter(place => standing(place) && !place.yours && place.owners.length && Object.values(place.holdings).some(amount => (amount ?? 0) > 0));
  if (theirs.length && draw.coin()) { const place = theirs[0]; return termsOf({ verb: 'change_rule', object: cut('my household draws on ' + place.name, 160), people: [me], place: place.id, rule: { kind: 'access', who: 'named', households: [...new Set([home, ...place.owners])].slice(0, 8), share: 'most' } }); }
  const scarce = view.resources.map(item => item.id).sort((a, b) => (view.household.stocks[a] ?? 0) - (view.household.stocks[b] ?? 0) || a.localeCompare(b))[0];
  return termsOf({ verb: 'open_trade', object: 'a share of what you hold', people: [me, from.id], want: { stock: hungry ? foodId : scarce, share: 'some' } });
}

/** One resident turn by a script. Deterministic for a world, a turn and its view; always a valid resident turn. */
export function scriptedTurn(name: BaselineName, world: World, turn: TurnRequest, view: View): ResidentTurn {
  if (name === 'random-legal') return randomLegal(world, turn, view);
  if (name === 'greedy') return greedy(world, turn, view);
  throw new Error('There is no scripted resident called ' + String(name) + '.');
}
