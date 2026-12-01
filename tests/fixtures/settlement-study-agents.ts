import type { ActionTerms, KindDraft, Pledge, ResidentTurn, RuleCompile, WorldRuling, WorldTurn } from '../../packages/contracts/settlement.ts';
import type { ScriptedAgents } from '../../packages/scenarios/grain-store.ts';
import { fixtureNarrator } from '../../packages/scenarios/grain-store.ts';
import type { compileView } from '../../packages/sim/settlement-compiler.ts';
import type { residentView, rulingView, worldTurnView } from '../../packages/sim/settlement-views.ts';
import { objectClass } from '../../packages/sim/settlement-world.ts';

// Generic deterministic stand-ins for the model, used only to test the study runner offline. They read the
// founders' values and the view, so different founders and seeds produce different first decades. Rules '4' views
// (they carry `codex`) get rules '4' answers: rulings name a codex kind, teaching and trade rulings follow the world's
// shapes, and every initiative carries a why that cites the resident's own records. The fixture world tells kinds apart
// by the object's words, as a model would; the engine never does.

type View = ReturnType<typeof residentView>;
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const hash = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
/** A why that cites the resident's own records: a value when they hold one, else their temperament. */
function whyFor(view: View, text: string): ResidentTurn['why'] {
  const me = view.you;
  const value = me.values[hash(me.id + view.when.year) % Math.max(1, me.values.length)];
  if (value) return { text: text + ', because I hold to ' + value + '.', cites: { kind: 'value', ref: value } };
  return me.temperament ? { text: text + ', as is my way.', cites: { kind: 'temperament', ref: me.temperament } } : null;
}

export function studyResident(view: View): ResidentTurn {
  const turn: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
  const me = view.you;
  const values = me.values.join(' ').toLowerCase();
  for (const thread of view.threads.filter(item => item.awaitingYou)) {
    const trust = view.you.relationships.find(item => item.id === thread.current.by)?.trust ?? 0;
    turn.replies.push({ thread: thread.id, kind: trust < -1 && thread.tier !== 'routine' ? 'decline' : 'accept', text: trust < -1 ? 'Not on those terms.' : 'Agreed.', terms: null });
  }
  // Newcomers who have not settled anywhere choose a zone for their whole household.
  if (!view.household.zone && me.mayInitiate) {
    const zone = view.zones.slice().sort((a, b) => b.freeSlots - a.freeSlots || a.id.localeCompare(b.id))[0];
    if (zone) { turn.initiative = terms({ verb: 'move_household', object: 'settle here', people: view.household.members.map(member => member.id), zone: zone.id }); turn.why = whyFor(view, 'We need a place to live'); }
    return turn;
  }
  if (!me.seat && !me.comingOfAge) return turn;
  if (me.comingOfAge && !me.seat) {
    const free = view.zones.filter(zone => zone.freeSlots > 0).sort((a, b) => a.id.localeCompare(b.id))[0];
    if (hash(me.id) % 2 === 0 && free) {
      turn.initiative = terms({ verb: 'move_household', object: 'a household of my own', people: [me.id], zone: free.id });
      turn.why = whyFor(view, 'I want a household of my own');
    }
    return turn;
  }
  const mine = view.places.filter(place => place.owners.includes(view.household.id));
  const zones = view.zones.filter(zone => zone.freeSlots > 0);
  const dry = zones.slice().sort((a, b) => (a.exposure === 'sheltered' ? 0 : 1) - (b.exposure === 'sheltered' ? 0 : 1) || a.id.localeCompare(b.id))[0];
  const rich = zones.slice().sort((a, b) => (b.exposure === 'exposed' ? 1 : 0) - (a.exposure === 'exposed' ? 1 : 0) || a.id.localeCompare(b.id))[0];
  const others = view.seats.filter(seat => !seat.yours && seat.holder).length;
  // Profile v15 views list what is possible here: a resident whose household makes none of it yet may build a place for one
  // (chosen by their own id and the year, so households differ), as a model reading those facts might.
  const possible = ((view.household as { possibleHere?: { id: string; name: string; makes: string; youHold: number; placesMakingIt: string[] }[] }).possibleHere ?? []);
  const making = new Set(view.places.filter(place => place.owners.includes(view.household.id)).map(place => place.name.toLowerCase()));
  const open = possible.filter(item => ![...making].some(name => name.includes(item.name.toLowerCase())));
  const known = open.length && hash(me.id + ':' + view.when.year) % 3 === 0 ? open[hash(me.id + view.when.year) % open.length] : undefined;
  const busy = view.projects.some(project => ['awaiting_ruling', 'building'].includes(project.status)) || view.threads.some(thread => thread.current.by === me.id);
  if (!busy) {
    if (/common|shar|together/.test(values) && !view.places.some(place => place.archetype === 'store') && dry && others)
      turn.initiative = terms({ verb: 'build', object: 'a shared granary', people: [me.id, ...view.others.slice(0, 2).map(item => item.id)], zone: dry.id, rule: { kind: 'access', who: 'everyone', households: [], share: 'some' } });
    else if (known && rich) turn.initiative = terms({ verb: 'build', object: 'a place for ' + known.name.toLowerCase(), people: [me.id], zone: rich.id });
    else if (!mine.some(place => place.archetype === 'field') && rich) turn.initiative = terms({ verb: 'build', object: hash(me.id + view.when.year) % 2 ? 'a barley field' : 'a bean garden', people: [me.id], zone: rich.id });
    else if (!mine.some(place => place.archetype === 'dwelling' && !place.id.startsWith('place:camp:')) && dry) turn.initiative = terms({ verb: 'build', object: /yours|first|family/.test(values) ? 'a stout timber house' : 'a longhouse', people: [me.id], zone: dry.id });
    else {
      // Profile v12 views show a place's life: a model that reads it does not ask for a repair already under way.
      const damaged = mine.find(place => place.status === 'damaged' && !(place as { life?: { repairUnderWay: unknown } | null }).life?.repairUnderWay);
      if (damaged) turn.initiative = terms({ verb: 'repair', object: 'repair the ' + damaged.name.toLowerCase(), people: [me.id], place: damaged.id });
      else {
        const learner = view.household.members.find(member => member.id !== me.id && member.age >= 10 && !member.skills.length);
        const skill = me.skills[0]?.name;
        if (learner && skill) turn.initiative = terms({ verb: 'teach', object: skill, people: [me.id, learner.id] });
      }
    }
    if (turn.initiative) turn.why = whyFor(view, 'My household needs this');
  }
  // Profile v15: the household's voice puts some hands on the materials its workplaces for known techniques take, after food.
  const workshops = possible.filter(item => item.placesMakingIt.some(id => mine.some(place => place.id === id)));
  const takes = [...new Set(workshops.flatMap(item => ((item as { batch?: { takes: { resource: string }[] } }).batch?.takes ?? []).map(entry => entry.resource)))].filter(id => id !== 'food' && view.household.labourTargets.some(target => target.target === id)).sort();
  const shops = workshops.flatMap(item => item.placesMakingIt.filter(id => mine.some(place => place.id === id))).sort();
  if ((view.household as { youSpeakForIt?: boolean }).youSpeakForIt && takes.length && !view.household.labour?.some(entry => entry.target === shops[0]))
    turn.labour = [{ target: shops[0], share: 'some' }, { target: takes[hash(me.id + view.when.year) % takes.length], share: 'some' }, { target: 'food', share: 'all' }];
  const heir = view.household.members.filter(member => member.id !== me.id && member.age >= 16).sort((a, b) => b.age - a.age)[0];
  if (heir && (me.dying || !view.seats.find(seat => seat.yours)?.heir)) turn.handover = { heir: heir.id, message: 'Look after ' + view.household.name + ' and keep what we agreed.', promises: [] };
  if (view.others[0] && view.when.year % 4 === 0) turn.social = { to: view.others[hash(me.id) % view.others.length].id, text: 'Good work this year.', tone: /independ/.test(values) ? 'neutral' : 'warm' };
  return turn;
}

// ---------------------------------------------------------------- the fixture world

const slug = (text: string) => objectClass(text).replace(/ /g, '-').slice(0, 40) || 'thing';
const mean = (values: number[] | null) => values ? values.reduce((sum, value) => sum + value, 0) / values.length : 1;
/** A rules '4' kind for an object, sized inside the view's bounds (as a careful world would). */
type FixtureTechnique = { id: string; name: string; product: string; inputs: { resource: string; amount: number }[]; yields: number; perWorker: number; madeAt: KindDraft['renderFamily']; skills: string[] };
function fixtureKind(view: ReturnType<typeof rulingView>): KindDraft {
  const object = view.action.object.toLowerCase();
  // Profile v15: a place for a known technique makes its product with one worker, taking the batch's inputs in proportion.
  const technique = ((view.codex as { techniques?: FixtureTechnique[] }).techniques ?? []).find(item => object.includes(item.name.toLowerCase()));
  if (technique) return { id: slug(object), name: view.action.object.replace(/^(a|an|the)\s+/i, '').slice(0, 60), renderFamily: technique.madeAt, description: '', cost: [{ resource: technique.inputs[0].resource, amount: 2 }], labor: 2, seasons: 2,
    upkeep: [], wear: .01, capacity: 10, holds: [], preserves: 0, operators: 1, inputs: technique.inputs.map(item => ({ resource: item.resource, amount: Math.ceil(item.amount * technique.perWorker / technique.yields * 100) / 100 })),
    outputs: [{ resource: technique.product, amount: technique.perWorker }], seasonal: null, relieves: [], skills: technique.skills, vulnerability: [], repair: .5 };
  const resources = view.codex.resources.map(item => item.id);
  const made = resources.find(id => !view.codex.resources.find(item => item.id === id)!.zones.length) ?? resources.find(id => id !== 'food') ?? 'food';
  const raw = resources.find(id => id !== 'food' && id !== made) ?? 'food';
  const base: KindDraft = { id: slug(object), name: view.action.object.replace(/^(a|an|the)\s+/i, '').slice(0, 60), renderFamily: 'hall', description: '', cost: [{ resource: raw, amount: 2 }], labor: 2, seasons: 2,
    upkeep: [{ resource: raw, amount: 1 }], wear: .01, capacity: 10, holds: [], preserves: 0, operators: 0, inputs: [], outputs: [], seasonal: null, relieves: [], skills: [], vulnerability: [], repair: .5 };
  if (/field|garden|orchard|plot/.test(object)) {
    const seasonal = [.5, 1, 2, 0];
    return { ...base, renderFamily: 'field', cost: [], upkeep: [], operators: 1, seasonal, relieves: ['food'], skills: ['farming'], vulnerability: [{ hazard: 'flood', factor: 1.2 }],
      outputs: [{ resource: 'food', amount: Math.floor(view.bounds.outputPerWorker * .8 / mean(seasonal) * 10) / 10 }] };
  }
  if (/house|home|longhouse|hut/.test(object)) return { ...base, renderFamily: 'dwelling', capacity: 6, relieves: ['shelter'], skills: ['carpentry'] };
  if (/granary|store|barn/.test(object)) return { ...base, renderFamily: 'store', capacity: Math.min(30, view.bounds.capacity), holds: ['food'], preserves: .9, relieves: ['food'] };
  if (/workshop|forge|kiln/.test(object)) return { ...base, renderFamily: 'workshop', operators: 1, inputs: [{ resource: raw, amount: 1 }], outputs: [{ resource: made, amount: .5 }], relieves: ['materials'] };
  return base;
}
export function studyRuling(view: ReturnType<typeof rulingView>): WorldRuling {
  const v4 = 'codex' in view;
  const kind = slug(view.action.object);
  const words = view.action.object.toLowerCase();
  const archetype = view.target?.archetype ?? (/field|garden/.test(words) ? 'field' : /granary|store/.test(words) ? 'store' : /house|home/.test(words) ? 'dwelling' : 'workshop');
  const effects = archetype === 'field' ? [{ kind: 'yield', target: 'self', stock: 'food', amount: 2.5, seasons: null }] : archetype === 'store' ? [{ kind: 'storage', target: 'self', stock: 'food', amount: 40, seasons: null }] : [];
  const ruling: WorldRuling = { feasible: true, reason: 'Within reach.', objectClass: kind, archetype, seasons: view.action.verb === 'repair' ? 1 : 2,
    cost: { stocks: archetype === 'field' ? [] : [{ stock: 'timber', amount: 2 }], labor: 2 }, odds: { success: 65, partial: 25, failure: 10 },
    capacity: archetype === 'dwelling' ? 6 : archetype === 'field' ? 6 : 20, effects, risks: [] };
  if (!v4) return ruling;
  const flat = { ...ruling, effects: [], cost: { stocks: [], labor: 1 } };
  if (view.action.verb === 'teach') {
    const skill = words.trim();
    const best = Math.max(1, ...view.people.flatMap(person => person.skills.filter(item => item.name === skill).map(item => item.level)));
    return { ...flat, seasons: 2, effects: [{ kind: 'skill', target: null, stock: null, amount: Math.max(1, best - 1), seasons: null }] };
  }
  if (view.action.verb === 'repair') return { ...flat, effects: [{ kind: 'condition', target: 'self', stock: null, amount: 60, seasons: null }] };
  if (view.action.verb === 'open_trade') {
    const visitors = view.outsiders ?? [];
    const offered = visitors.flatMap(item => item.offers)[0], wanted = visitors.flatMap(item => item.wants)[0];
    return { ...flat, effects: [...(offered ? [{ kind: 'stock', target: null, stock: offered, amount: 2, seasons: null }] : []), ...(wanted ? [{ kind: 'stock', target: null, stock: wanted, amount: -1, seasons: null }] : [])] };
  }
  if (view.action.verb === 'build' || view.action.verb === 'repurpose') {
    const draft = fixtureKind(view);
    const known = view.codex.kinds.find(item => item.id === draft.id);
    return { ...ruling, effects: [], kind: known ? known.id : null, newKind: known ? null : draft, newResources: null };
  }
  return { ...flat, effects: [] };
}
export function studyWorldTurn(view: ReturnType<typeof worldTurnView>): WorldTurn {
  // Profile v12 views (good fortune, zone facts): now and then the land yields a find in a zone where people live, within the richest land's numbers.
  if ('fortune' in view && (view.fortune as { openThisEra: number }).openThisEra > 0 && view.year % 24 === 7) {
    const zone = view.zones.find(item => item.households?.length) ?? view.zones[0];
    const land = view.codex.resources.filter(item => item.zones.length && item.id !== 'food');
    const like = land[0];
    if (zone && like && !land.some(item => item.id === 'ore')) return { events: [{ kind: 'find', zone: zone.id, severity: 1, text: 'A seam shows in a cut bank.', reach: 'none', damage: null, effects: null, arrivals: null, trade: null,
      discovery: { id: 'ore', name: 'Ore', description: 'A seam of ore.', regrowth: 0, pool: like.pool ?? 0, wild: like.wildPerWorker, spoilage: 0 } }], note: 'A find.' };
  }
  if (!view.eventsRemaining || view.year % 6 !== 4) return { events: [], note: 'Quiet.' };
  const exposed = view.zones.find(zone => zone.exposure === 'exposed');
  const flood = view.year % 12 === 4;
  if (!('codex' in view)) return { events: [{ kind: flood ? 'flood' : 'trader', zone: exposed?.id ?? null, severity: 2, text: 'The river rises.' }], note: 'A wet year.' };
  if (flood) return { events: [{ kind: 'flood', zone: exposed?.id ?? null, severity: 2, text: 'The river rises.', reach: 'exposed', damage: .3,
    effects: [{ kind: 'modifier', resource: 'food', zone: exposed?.id ?? null, amount: null, factor: .5, seasons: 2 }], arrivals: null, trade: null }], note: 'A wet year.' };
  // Profile v11 views (event pacing): now and then newcomers come to stay, as a world that reads its whole event list would send them.
  if ('eventPacing' in view && view.year % 24 === 10) return { events: [{ kind: 'newcomers', zone: null, severity: 2, text: 'A family walks in from the hills.', reach: 'none', damage: null, effects: null,
    arrivals: [{ name: 'Oren', age: 30, skills: [{ name: 'masonry', level: 2 }] }, { name: 'Sefa', age: 27, skills: [{ name: 'farming', level: 2 }] }, { name: 'Pim', age: 8, skills: [] }], trade: null }], note: 'Newcomers.' };
  // Outsiders come to trade: what they want and offer is the world's; whether anyone trades is the residents'.
  const ids = view.codex.resources.map(item => item.id).filter(id => id !== 'food');
  // Profile v15 views carry technique limits: traders want a made good and state a price in food.
  if ('techniqueLimits' in view) {
    const made = view.codex.resources.filter(item => !item.zones.length).map(item => item.id);
    const want = made[view.year % Math.max(1, made.length)] ?? ids[0];
    return { events: [{ kind: 'traders', zone: null, severity: 1, text: 'Traders camp by the ford.', reach: 'none', damage: null, effects: null, arrivals: null,
      trade: { wants: [want], offers: ['food'], seasons: 4, prices: [{ want, offer: 'food', per: 3 }] } }], note: 'Visitors.' };
  }
  return { events: [{ kind: 'traders', zone: null, severity: 1, text: 'Traders camp by the ford.', reach: 'none', damage: null, effects: null, arrivals: null,
    trade: { wants: ids.slice(0, 1), offers: ids.slice(-1), seasons: 4 } }], note: 'Visitors.' };
}
/**
 * The fixture compiler: a plain-language pact to pool food becomes a stock move into a store the parties own, or, with no
 * store, from the second party's household to the first's (the helper sends food); anything else compiles to a record only.
 */
export function studyCompile(view: ReturnType<typeof compileView>): RuleCompile {
  const empty: RuleCompile = { who: 'the parties', what: view.rule.text, amount: '', when: '', breach: '', effects: [], note: '' };
  // Profile v12 compile views mark workplaces and upkeep: hands promised at a named place, or its upkeep shared, compile to those effects.
  const text = view.rule.text.toLowerCase();
  const named = view.places.find(place => text.includes(place.name.toLowerCase()));
  if (named && 'workplace' in named) {
    if (/sends a worker to/.test(text) && named.workplace) return { ...empty, amount: 'one worker', when: 'each season', breach: 'raised with the parties',
      effects: [{ kind: 'labour', from: null, to: null, resource: null, amount: 1, place: named.id, skill: null }] };
    if (/share the upkeep of/.test(text) && named.upkeepPerYear?.length) return { ...empty, amount: 'half', when: 'each year', breach: 'raised with the parties',
      effects: [{ kind: 'upkeep', from: null, to: null, resource: null, amount: .5, place: named.id, skill: null }] };
  }
  if (!/pool|common|share/.test(view.rule.text.toLowerCase())) return empty;
  const houses = [...new Set(view.parties.map(item => item.household))];
  const store = view.places.find(place => place.status === 'in_use' && place.owners.some(owner => houses.includes(owner.id)) && 'food' in place.holdings);
  const move = store ? { from: null, to: store.id } : houses.length > 1 ? { from: houses[1], to: houses[0] } : null;
  if (!move) return empty;
  return { ...empty, amount: 'one unit', when: 'each season', breach: 'raised with the parties',
    effects: [{ kind: 'stock_move', ...move, resource: 'food', amount: 1, place: null, skill: null }] };
}
export const studyAgents: ScriptedAgents = { resident: studyResident, ruling: studyRuling, worldTurn: studyWorldTurn, narrator: fixtureNarrator, compile: studyCompile };

/**
 * A chatty stand-in modelled on the phase 3 live runs: every turn it answers every thread (often by restating a
 * position or repeating a counter it already made), opens conversation threads, sends a social message, and keeps
 * proposing shared undertakings that need other seats' consent. Some of its counters genuinely change terms. It exists
 * to measure call volume and pacing offline; the engine treats it exactly like the model.
 */
export function chattyResident(view: View): ResidentTurn {
  const turn = studyResident(view);
  const me = view.you;
  const salt = me.id + ':' + view.when.year + ':' + view.when.season;
  turn.replies = [];
  for (const thread of view.threads.filter(item => item.awaitingYou)) {
    const roll = hash(salt + thread.id) % 10;
    const terms_ = thread.current.terms;
    const trust = me.relationships.find(item => item.id === thread.current.by)?.trust ?? 0;
    if (!terms_) { turn.replies.push({ thread: thread.id, kind: 'say', text: 'I hear you. Let us keep talking about it.', terms: null }); continue; }
    if (roll < 3) turn.replies.push({ thread: thread.id, kind: 'say', text: 'I have said where I stand on this.', terms: null });
    else if (roll < 5) turn.replies.push({ thread: thread.id, kind: 'counter', text: 'As I said before.', terms: { ...terms_ } });
    else if (roll < 7 && thread.roundsLeft > 1) turn.replies.push({ thread: thread.id, kind: 'counter', text: 'Only with a fair share for us.',
      terms: { ...terms_, offer: terms_.offer?.share === 'some' ? { ...terms_.offer, share: 'most' } : { stock: 'food', share: 'some' } } });
    else turn.replies.push({ thread: thread.id, kind: trust < -1 && roll === 9 ? 'decline' : 'accept', text: 'Agreed.', terms: null });
  }
  const others = view.others;
  if (me.seat && others.length) {
    const first = others[hash(salt) % others.length], second = others[hash(salt + 'b') % others.length];
    turn.messages = [{ to: [first.id], topic: 'How the season is going', text: 'Shall we talk about the harvest and the stores?' }];
    if (hash(salt + 'm') % 3 === 0 && second.id !== first.id) turn.messages.push({ to: [second.id], topic: 'Old grievances', text: 'I want to talk about what was said.' });
    turn.social = { to: first.id, text: 'Good to see you.', tone: hash(salt + 's') % 4 === 0 ? 'cold' : 'warm' };
    if (!turn.initiative && hash(salt + 'i') % 3 !== 0) {
      const partner = others[hash(salt + 'p') % others.length];
      const place = view.places.find(item => item.owners.includes(view.household.id) && ['in_use', 'damaged'].includes(item.status));
      const zone = view.zones.filter(item => item.freeSlots > 0).sort((a, b) => a.id.localeCompare(b.id))[hash(salt + 'z') % Math.max(1, view.zones.length)] ?? view.zones.find(item => item.freeSlots > 0);
      const resources = Object.keys(view.household.stocks).filter(id => (view.household.stocks[id] ?? 0) > 1).sort();
      const pick = hash(salt + 'k') % 5;
      if (pick === 0 && place) turn.initiative = terms({ verb: 'set_rule', object: 'shares at the ' + place.name.toLowerCase(), people: [me.id, partner.id], place: place.id,
        rule: { kind: 'access', who: 'named', households: [view.household.id, partner.household], share: 'some' } });
      else if (pick === 1) {
        // Profile v12 views (place life): a resident with a workplace or a worn place may promise hands there, or a shared upkeep, instead of food.
        const helper = (others.find(item => item.household !== view.household.id) ?? partner).id;
        const workplace = 'stakes' in view ? view.household.labourTargets.find(item => 'workers' in item && item.workers) : undefined;
        const worn = 'stakes' in view ? view.places.find(item => (item as { life?: { upkeepLapsedLastYear: boolean } | null }).life?.upkeepLapsedLastYear) : undefined;
        // A model that reads the rules in force does not write the same pact again for the same place.
        const pacted = (name: string) => view.rules.some(rule => rule.text.includes(name));
        const wording = workplace && hash(salt + 'w') % 2 === 0 && !pacted(workplace.name) ? 'Each of our households sends a worker to ' + workplace.name + ' every season.'
          : worn && !pacted(worn.name) ? 'Our households share the upkeep of ' + worn.name + '.' : 'Each of our households pools some food in the common store every season.';
        turn.initiative = { ...terms({ verb: 'form_agreement', object: 'help each other at harvest', people: [me.id, helper] }), ...('shortfalls' in view.household ? { wording } : {}) };
      }
      else if (pick === 2 && zone) turn.initiative = terms({ verb: 'build', object: 'a shared workshop', people: [me.id, partner.id], zone: zone.id });
      else if (pick === 3 && 'shortfalls' in view.household && resources.length && partner.household !== view.household.id) turn.initiative = { ...terms({ verb: 'open_trade', object: 'an exchange between our households', people: [me.id, partner.id] }),
        offer: { stock: resources[hash(salt + 'o') % resources.length], share: 'some' }, want: { stock: 'food', share: 'some' } };
      else turn.initiative = terms({ verb: 'teach', object: me.skills[0]?.name ?? 'farming', people: [me.id, partner.id] });
      turn.why = whyFor(view, 'This is how I want us to live');
    }
  }
  return turn;
}
export const chattyAgents: ScriptedAgents = { ...studyAgents, resident: chattyResident };

/**
 * Profile v15 views (the settlement block): what a household that speaks for itself gives to joint work, as a model that
 * reads its own stocks might: a few of a building stock it holds plenty of, and a hand when it has hands to spare.
 */
function pledgeFor(view: View, salt: string): Pledge | null {
  if (!('settlement' in view) || !view.household.youSpeakForIt) return null;
  const spare = Object.entries(view.household.stocks).filter(([id, amount]) => id !== 'food' && (amount ?? 0) > 4).map(([id]) => id).sort();
  if (!spare.length) return null;
  const adults = view.household.members.filter(member => member.age >= 16).length;
  return { stocks: [{ stock: spare[hash(salt) % spare.length], amount: 2 + hash(salt + 'n') % 3 }], hands: adults > 1 && hash(salt + 'h') % 2 === 0 ? 1 : 0 };
}
/** The chatty resident on v15 views: accepts of joint work carry a pledge, and a shortfall several households share draws a proposal for all of them. */
export function jointResident(view: View): ResidentTurn {
  const turn = chattyResident(view);
  if (!('settlement' in view)) return turn;
  const me = view.you;
  const salt = me.id + ':' + view.when.year + ':' + view.when.season;
  const settlement = (view as unknown as { settlement: { sharedShortfalls: { short: string; households: string[] }[]; offices: { id: string; yours: boolean }[]; sharedPlaces: unknown[] } }).settlement;
  for (const reply of turn.replies) {
    const thread = view.threads.find(item => item.id === reply.thread);
    if (['accept', 'counter'].includes(reply.kind) && thread?.current.terms && ['build', 'repair', 'repurpose'].includes(thread.current.terms.verb)) reply.pledge = pledgeFor(view, salt + reply.thread);
  }
  if (turn.initiative && ['build', 'repair'].includes(turn.initiative.verb) && turn.initiative.people.length > 1) turn.pledge = pledgeFor(view, salt + 'own');
  const office = settlement.offices.find(item => item.yours);
  const zone = view.zones.filter(item => item.freeSlots > 0).sort((a, b) => a.id.localeCompare(b.id))[0];
  if (me.mayInitiate && zone && settlement.sharedShortfalls.length && settlement.sharedPlaces.length < 3 && hash(salt + 'j') % 3 === 0) {
    const short = settlement.sharedShortfalls[hash(salt) % settlement.sharedShortfalls.length].short;
    const others = view.others.filter(item => item.household !== view.household.id);
    turn.initiative = { ...terms({ verb: 'build', object: (short === 'food' ? 'a common granary' : short === 'shelter' ? 'a common hall' : 'a common store of ' + short) + ' for every household', people: [me.id, ...others.slice(0, 2).map(item => item.id)], zone: zone.id }),
      ...(office ? { office: office.id } : {}) };
    turn.pledge = pledgeFor(view, salt + 'own');
    turn.why = whyFor(view, 'Several households are short of the same thing');
  }
  return turn;
}
export const jointAgents: ScriptedAgents = { ...studyAgents, resident: jointResident };
