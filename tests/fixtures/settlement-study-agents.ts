import type { ActionTerms, ResidentTurn, WorldRuling, WorldTurn } from '../../packages/contracts/settlement.ts';
import type { ScriptedAgents } from '../../packages/scenarios/grain-store.ts';
import { fixtureNarrator } from '../../packages/scenarios/grain-store.ts';
import type { residentView, rulingView, worldTurnView } from '../../packages/sim/settlement-views.ts';
import { objectClass } from '../../packages/sim/settlement-world.ts';

// Generic deterministic stand-ins for the model, used only to test the study runner offline. They read the
// founders' values and the view, so different founders and seeds produce different first decades.

type View = ReturnType<typeof residentView>;
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const hash = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);

export function studyResident(view: View): ResidentTurn {
  const turn: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
  const me = view.you;
  const values = me.values.join(' ').toLowerCase();
  for (const thread of view.threads.filter(item => item.awaitingYou)) {
    const trust = view.you.relationships.find(item => item.id === thread.current.by)?.trust ?? 0;
    turn.replies.push({ thread: thread.id, kind: trust < -1 && thread.tier !== 'routine' ? 'decline' : 'accept', text: trust < -1 ? 'Not on those terms.' : 'Agreed.', terms: null });
  }
  if (!me.seat && !me.comingOfAge) return turn;
  if (me.comingOfAge && !me.seat) {
    const free = view.zones.filter(zone => zone.freeSlots > 0).sort((a, b) => a.id.localeCompare(b.id))[0];
    if (hash(me.id) % 2 === 0 && free) turn.initiative = terms({ verb: 'move_household', object: 'a household of my own', people: [me.id], zone: free.id });
    return turn;
  }
  const mine = view.places.filter(place => place.owners.includes(view.household.id));
  const zones = view.zones.filter(zone => zone.freeSlots > 0);
  const dry = zones.slice().sort((a, b) => (a.exposure === 'sheltered' ? 0 : 1) - (b.exposure === 'sheltered' ? 0 : 1) || a.id.localeCompare(b.id))[0];
  const rich = zones.slice().sort((a, b) => (b.exposure === 'exposed' ? 1 : 0) - (a.exposure === 'exposed' ? 1 : 0) || a.id.localeCompare(b.id))[0];
  const others = view.seats.filter(seat => !seat.yours && seat.holder).length;
  const busy = view.projects.some(project => ['awaiting_ruling', 'building'].includes(project.status)) || view.threads.some(thread => thread.current.by === me.id);
  if (!busy) {
    if (/common|shar|together/.test(values) && !view.places.some(place => place.archetype === 'store') && dry && others)
      turn.initiative = terms({ verb: 'build', object: 'a shared granary', people: [me.id, ...view.others.slice(0, 2).map(item => item.id)], zone: dry.id, rule: { kind: 'access', who: 'everyone', households: [], share: 'some' } });
    else if (!mine.some(place => place.archetype === 'field') && rich) turn.initiative = terms({ verb: 'build', object: hash(me.id + view.when.year) % 2 ? 'a barley field' : 'a bean garden', people: [me.id], zone: rich.id });
    else if (!mine.some(place => place.archetype === 'dwelling') && dry) turn.initiative = terms({ verb: 'build', object: /yours|first|family/.test(values) ? 'a stout timber house' : 'a longhouse', people: [me.id], zone: dry.id });
    else {
      const damaged = mine.find(place => place.status === 'damaged');
      if (damaged) turn.initiative = terms({ verb: 'repair', object: 'repair the ' + damaged.name.toLowerCase(), people: [me.id], place: damaged.id });
      else {
        const learner = view.household.members.find(member => member.id !== me.id && member.age >= 10 && !member.skills.length);
        const skill = me.skills[0]?.name;
        if (learner && skill) turn.initiative = terms({ verb: 'teach', object: skill, people: [me.id, learner.id] });
      }
    }
  }
  const heir = view.household.members.filter(member => member.id !== me.id && member.age >= 16).sort((a, b) => b.age - a.age)[0];
  if (heir && (me.dying || !view.seats.find(seat => seat.yours)?.heir)) turn.handover = { heir: heir.id, message: 'Look after ' + view.household.name + ' and keep what we agreed.', promises: [] };
  if (view.others[0] && view.when.year % 4 === 0) turn.social = { to: view.others[hash(me.id) % view.others.length].id, text: 'Good work this year.', tone: /independ/.test(values) ? 'neutral' : 'warm' };
  return turn;
}
export function studyRuling(view: ReturnType<typeof rulingView>): WorldRuling {
  const kind = objectClass(view.action.object);
  const archetype = view.target?.archetype ?? (({ store: 'store', field: 'field', dwelling: 'dwelling', water: 'water' } as const)[kind as 'store'] ?? 'workshop');
  const effects = archetype === 'field' ? [{ kind: 'yield', target: 'self', stock: 'food', amount: 2.5, seasons: null }] : archetype === 'store' ? [{ kind: 'storage', target: 'self', stock: 'food', amount: 40, seasons: null }] : [];
  return { feasible: true, reason: 'Within reach.', objectClass: kind, archetype, seasons: view.action.verb === 'repair' ? 1 : 2,
    cost: { stocks: archetype === 'field' ? [] : [{ stock: 'timber' as const, amount: 2 }], labor: 2 }, odds: { success: 65, partial: 25, failure: 10 },
    capacity: archetype === 'dwelling' ? 6 : archetype === 'field' ? 6 : 20, effects, risks: [] };
}
export function studyWorldTurn(view: ReturnType<typeof worldTurnView>): WorldTurn {
  if (!view.eventsRemaining || view.year % 6 !== 4) return { events: [], note: 'Quiet.' };
  const exposed = view.zones.find(zone => zone.exposure === 'exposed');
  return { events: [{ kind: view.year % 12 === 4 ? 'flood' : 'trader', zone: exposed?.id ?? null, severity: 2, text: 'The river rises.' }], note: 'A wet year.' };
}
export const studyAgents: ScriptedAgents = { resident: studyResident, ruling: studyRuling, worldTurn: studyWorldTurn, narrator: fixtureNarrator };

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
      const pick = hash(salt + 'k') % 4;
      if (pick === 0 && place) turn.initiative = terms({ verb: 'set_rule', object: 'shares at the ' + place.name.toLowerCase(), people: [me.id, partner.id], place: place.id,
        rule: { kind: 'access', who: 'named', households: [view.household.id, partner.household], share: 'some' } });
      else if (pick === 1) turn.initiative = terms({ verb: 'form_agreement', object: 'help each other at harvest', people: [me.id, partner.id] });
      else if (pick === 2 && zone) turn.initiative = terms({ verb: 'build', object: 'a shared workshop', people: [me.id, partner.id], zone: zone.id });
      else turn.initiative = terms({ verb: 'teach', object: me.skills[0]?.name ?? 'farming', people: [me.id, partner.id] });
    }
  }
  return turn;
}
export const chattyAgents: ScriptedAgents = { ...studyAgents, resident: chattyResident };
