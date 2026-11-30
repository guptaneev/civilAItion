import type { World } from '../contracts/index.ts';
import type { ActionTerms, BudgetNote, ReopenCondition, Reply, ResidentTurn, Thread, Tier, Wake } from '../contracts/settlement.ts';
import { consequentialPerSeason } from './settlement-budget.ts';
import {
  clamp, describeTerms, eraOf, feedback, isAdult, markUseful, nameOf, order, ownerless, ownersHouseholds, placeOwnerVoices, seatHolderOf, seatHolders, st, voiceOf, voicesActive, w, when,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { execute, nameHeir } from './settlement-actions.ts';
import { closeOutDying } from './settlement-people.ts';
import {
  maxRoundsPerSeason, reopenLimitPerEra, reviewEvery, roundCaps, thriftConsequentialRounds, tierRank, tooSmallExemptVerbs, tooSmallPattern, trustLimit, trustStep,
} from './settlement-laws.ts';
import { prepareSettlement } from './settlement.ts';

// Stream B (agency): turns, replies, threads and their rounds, conflicts, and the pacing glue that decides who is
// called this round. Residents decide what every turn says and does; this module only records it and decides when
// a thread has run its course.

// ---------------------------------------------------------------- who has business this round

export function reviewDue(world: World) {
  const s = st(world);
  return s.clock.season === 0 && s.clock.year > 0 && s.clock.year % reviewEvery(s.thrift) === 0 && s.lastReview !== s.clock.year;
}
/** A thread gets at most one round per season. */
// PLUMBING G5 (Stream B): one round per season per thread; the plan allows up to 3 for consequential and contested threads.
export const threadDue = (world: World, thread: Thread) => thread.lastRound !== world.minute;
/** A thread with terms on the table. A talk thread (no terms) never wakes anyone: its parties answer at their next call. */
export const hasTerms = (thread: Thread) => !!thread.revisions.at(-1)?.terms;
/**
 * Thrift mode: a routine thread closes on the proposer's terms with no call when a party's standing
 * stance on that kind of action already agrees.
 */
// HARDCODED A12 -> removed (Stream B): one accept of a verb becomes a standing yes that thrift uses to close routine threads.
export function standingAccepts(world: World) {
  if (!st(world).thrift) return [];
  return Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && thread.tier === 'routine' && threadDue(world, thread)).flatMap(thread => {
    const verb = thread.revisions.at(-1)!.terms?.verb;
    return verb ? thread.awaiting.filter(person => world.people?.[person]?.memory.stances[verb] === 'agree').map(person => ({ thread: thread.id, person })) : [];
  });
}
/**
 * What a piece of business is worth to the pacing governor. Priority (contested threads, succession and coming of age,
 * crisis wakes) always gets a call; consequential and routine thread rounds, trigger wakes and strategic reviews are
 * rationed when the season's allowance runs short.
 */
export type BusinessClass = 'priority' | 'consequential' | 'routine' | 'trigger' | 'review';
export type BusinessItem = { person: string; reason: string; cls: BusinessClass; thread?: string; wake?: number };
/** Wakes that keep their call even when the era envelope is spent (and the founding turns). Damage counts only when an event caused it. */
export const crisisWake = (wake: Wake) => ['founding', 'succession', 'coming_of_age', 'shortage', 'denied'].includes(wake.kind ?? '') || (wake.kind === 'damage' && !!wake.cause);
/** All business before pacing: thread rounds that are due, wakes and a strategic review. */
export function businessItems(world: World): BusinessItem[] {
  const items: BusinessItem[] = [];
  const auto = new Set(standingAccepts(world).map(item => item.thread + '|' + item.person));
  for (const thread of Object.values(world.threads ?? {})) {
    if (thread.status !== 'open' || !hasTerms(thread) || !threadDue(world, thread)) continue;
    const cls: BusinessClass = thread.tier === 'contested' ? 'priority' : thread.tier === 'consequential' ? 'consequential' : 'routine';
    for (const person of thread.awaiting) if (!auto.has(thread.id + '|' + person)) items.push({ person, reason: 'Reply in thread ' + thread.id + ': ' + thread.topic, cls, thread: thread.id });
  }
  st(world).wakes.forEach((wake, index) => items.push({ person: wake.person, reason: wake.reason, cls: crisisWake(wake) ? 'priority' : 'trigger', wake: index }));
  if (reviewDue(world)) for (const person of seatHolders(world)) items.push({ person, reason: 'Strategic review for year ' + st(world).clock.year + '.', cls: 'review' });
  return items.filter(item => world.people?.[item.person]?.alive);
}
/**
 * The pacing governor. Within the season's allowance (allowance + carried bank - calls used) everything runs. When the
 * allowance runs short it sheds, in order: routine thread rounds (deferred to the next season), consequential rounds
 * beyond the per-season cap, strategic reviews off the four-year cadence, then trigger wakes (deferred). Priority
 * business always runs. An exhausted envelope keeps only priority business. Residents still decide what every turn
 * says and does; the governor only decides when turns happen.
 */
export function governBusiness(world: World) {
  const raw = businessItems(world);
  const g = st(world).governor;
  const calls = (items: BusinessItem[]) => new Set(items.filter(item => callable(world, item.person)).map(item => item.person)).size;
  let kept = raw;
  if (g && g.season === world.minute) {
    if (g.exhausted) kept = raw.filter(item => item.cls === 'priority');
    else {
      const available = Math.max(0, g.allowance + g.bank - g.used);
      const over = () => calls(kept) > available;
      if (over()) kept = kept.filter(item => item.cls !== 'routine');
      if (over()) {
        const room = Math.max(0, consequentialPerSeason - g.consequential);
        const threads = [...new Set(kept.filter(item => item.cls === 'consequential').map(item => item.thread!))];
        const overflow = new Set(threads.slice(room));
        kept = kept.filter(item => !(item.cls === 'consequential' && overflow.has(item.thread!)));
      }
      if (over() && st(world).clock.year % 4 !== 0) kept = kept.filter(item => item.cls !== 'review');
      if (over()) {
        const triggerOnly = order(world, kept.filter(item => item.cls === 'trigger').map(item => item.person)).filter(person => kept.every(item => item.person !== person || item.cls === 'trigger'));
        for (const person of triggerOnly.reverse()) { if (!over()) break; kept = kept.filter(item => item.person !== person); }
      }
    }
  }
  const called = new Set(kept.filter(item => callable(world, item.person)).map(item => item.person));
  // A called resident handles all of their business in one call: deferred items and talk threads ride along for free.
  const reasons = new Map<string, string[]>();
  const add = (person: string, reason: string) => {
    if (!reasons.has(person)) reasons.set(person, []);
    if (!reasons.get(person)!.includes(reason)) reasons.get(person)!.push(reason);
  };
  for (const item of raw) if (called.has(item.person)) add(item.person, item.reason);
  for (const thread of Object.values(world.threads ?? {})) {
    if (thread.status !== 'open' || hasTerms(thread) || !threadDue(world, thread)) continue;
    for (const person of thread.awaiting) if (called.has(person)) add(person, 'Reply in thread ' + thread.id + ': ' + thread.topic);
  }
  const keptSet = new Set(kept);
  const dropped = raw.filter(item => !keptSet.has(item));
  const consequential = [...new Set(raw.filter(item => item.cls === 'consequential' && called.has(item.person)).map(item => item.thread!))];
  return { reasons, raw, kept, dropped, called, consequential, reviewSkipped: raw.some(item => item.cls === 'review') && !kept.some(item => item.cls === 'review') };
}
/** Who has business this round, after pacing: called residents and every reason they are handling. */
export function pendingBusiness(world: World) {
  return governBusiness(world).reasons;
}
/** Coming of age: a person who just turned 16 gets one turn of their own (from the exempt allowance). */
export const comingOfAgeWake = (world: World, person: string) => st(world).wakes.some(item => item.person === person && item.kind === 'coming_of_age');
const exemptLeft = (world: World) => (st(world).exempt?.used ?? 0) < (st(world).exempt?.cap ?? 0);
/**
 * Who can be called. Seat holders always; other adults only as extra voices (a named party awaited in a thread,
 * behind the voices flag and its cap) or once when they come of age.
 */
// LAW G2 (Stream B): only seat holders take initiatives; other adults reply as extra voices or speak once at coming of age. Plan: every adult gets a yearly initiative.
export function callable(world: World, person: string) {
  const record = world.people?.[person];
  if (!record?.alive) return false;
  if (record.seat) return true;
  if (!isAdult(world, record)) return false;
  if (comingOfAgeWake(world, person) && exemptLeft(world)) return true;
  return voicesActive(world) && Object.values(world.threads ?? {}).some(thread => thread.status === 'open' && thread.awaiting.includes(person));
}
/** Open threads waiting only on people who cannot be called (dead, voices exhausted): a round with no calls settles them. */
export function staleThreads(world: World) {
  return Object.values(world.threads ?? {}).filter(thread => thread.status === 'open' && threadDue(world, thread) && thread.awaiting.length && !thread.awaiting.some(id => callable(world, id)));
}

// ---------------------------------------------------------------- turns, replies and threads

/** The five-year test: would anyone care about this choice five years later? */
export function tooSmall(terms: ActionTerms) {
  if (tooSmallExemptVerbs.includes(terms.verb)) return false;
  return tooSmallPattern.test(terms.object.toLowerCase());
}

function cleanTerms(world: World, person: string, terms: ActionTerms): { terms?: ActionTerms; problem?: string } {
  const people = [...new Set([person, ...terms.people])].filter(id => world.people?.[id]?.alive);
  const unknown = terms.people.filter(id => !world.people?.[id]?.alive);
  if (unknown.length) return { problem: 'Unknown or absent people: ' + unknown.join(', ') + '.' };
  if (terms.zone && !st(world).zones[terms.zone]) return { problem: 'Unknown zone ' + terms.zone + '.' };
  if (terms.place && !world.places?.[terms.place]) return { problem: 'Unknown place ' + terms.place + '.' };
  const succession = terms.rule?.kind === 'succession';
  if (succession && !['set_rule', 'change_rule'].includes(terms.verb)) return { problem: 'A succession rule is set with set_rule or change_rule.' };
  if (succession && terms.place) return { problem: 'A succession rule concerns the seats, not a place; leave the place empty.' };
  if (['repair', 'abandon', 'repurpose', 'set_rule', 'change_rule'].includes(terms.verb) && !terms.place && !succession) return { problem: 'Name the place this ' + terms.verb.replace('_', ' ') + ' concerns.' };
  if (['set_rule', 'change_rule'].includes(terms.verb) && !terms.rule) return { problem: 'Give the rule terms (who may use it and how much: some, most or all).' };
  if (terms.verb === 'build' && !terms.zone) return { problem: 'Name a zone for the build.' };
  if (terms.verb === 'claim' && !terms.zone && !terms.place) return { problem: 'Name the zone (or the ownerless place) being claimed.' };
  if (terms.verb === 'claim' && terms.place && !ownerless(world, world.places![terms.place])) return { problem: 'That place still has living owners; ask them instead of claiming it.' };
  if (terms.verb === 'move_household' && !terms.zone && !terms.rule?.households.length) return { problem: 'Name a zone to move to, or the household to join (rule households).' };
  if (terms.rule) for (const house of terms.rule.households) if (!world.households?.[house]) return { problem: 'Unknown household ' + house + '.' };
  return { terms: { ...terms, people } };
}
// HARDCODED A9 -> residents: a seat claim is a take_role whose object says 'seat'.
const seatClaim = (terms: ActionTerms) => terms.verb === 'take_role' && /\bseat\b/i.test(terms.object);
/** People whose consent the action needs, other than the proposer. */
export function affectedParties(world: World, person: string, terms: ActionTerms) {
  const parties = new Set<string>();
  const proposer = world.people![person];
  for (const id of terms.people) { if (id === person) continue; const voice = voiceOf(world, id); if (voice) parties.add(voice); }
  // Someone without a seat acts with their household's stocks and name, so its seat holder is asked (moving out is their own affair).
  if (!proposer.seat && terms.verb !== 'move_household') { const own = seatHolderOf(world, proposer.household); if (own) parties.add(own); }
  // Rules about the seats themselves, a claim on a vacant seat, or on an ownerless place concern every seat.
  if (terms.rule?.kind === 'succession' || seatClaim(terms) || (terms.verb === 'claim' && terms.place)) for (const holder of seatHolders(world)) parties.add(holder);
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (place) for (const voice of placeOwnerVoices(world, place)) parties.add(voice);
  if (terms.rule) for (const house of terms.rule.households) { const voice = seatHolderOf(world, house); if (voice) parties.add(voice); }
  const zone = terms.zone ? st(world).zones[terms.zone] : undefined;
  const home = world.people![person].household;
  if (zone && ['build', 'claim'].includes(terms.verb) && zone.claimedBy.length && !zone.claimedBy.includes(home)) {
    for (const house of zone.claimedBy) { const voice = seatHolderOf(world, house); if (voice) parties.add(voice); }
  }
  parties.delete(person);
  return order(world, parties);
}
// PLUMBING G4: thread tiers come from fixed rules (any party can escalate with a counter).
export function initialTier(world: World, person: string, terms: ActionTerms | null, kind: Thread['kind']): Tier {
  if (!terms) return 'routine';
  if (kind === 'claim') return 'consequential';
  const place = terms.place ? world.places?.[terms.place] : undefined;
  if (terms.rule?.kind === 'succession' || seatClaim(terms)) return 'contested';
  if (place && (ownerless(world, place) || place.owners.some(owner => {
    const ownerPerson = owner.kind === 'person' ? world.people?.[owner.id] : undefined;
    return ownerPerson && !ownerPerson.alive;
  })) && ['set_rule', 'change_rule', 'claim', 'take_role', 'hand_over_role'].includes(terms.verb)) return 'contested';
  if (['take_role', 'hand_over_role'].includes(terms.verb) && /\b(seat|heir|succession|successor)\b/i.test(terms.object)) return 'contested';
  const shared = place && new Set(ownersHouseholds(place)).size > 1;
  if (['set_rule', 'change_rule'].includes(terms.verb) || shared || (place && !ownersHouseholds(place).includes(world.people![person].household))) return 'consequential';
  return 'routine';
}
const maxTier = (a: Tier, b: Tier) => tierRank[a] >= tierRank[b] ? a : b;
export function roundCap(thread: Thread, thrift: boolean) {
  return thrift && thread.tier === 'consequential' ? thriftConsequentialRounds : roundCaps[thread.tier];
}
function reopenConditions(thread: Thread, world: World): ReopenCondition[] {
  const conditions: ReopenCondition[] = [{ kind: 'raised' }];
  for (const place of thread.places) conditions.push({ kind: 'withdrawal_denied', place }, { kind: 'damage', place });
  for (const party of thread.parties) { const house = world.people?.[party]?.household; if (house) conditions.push({ kind: 'shortage', household: house }); }
  return conditions;
}
export function threadMessage(ctx: Ctx, thread: string, from: string, kind: Thread['recent'][number]['kind'], text: string) {
  const draftThread = w(ctx).threads![thread];
  const id = thread + ':m' + (draftThread.messageCount + 1);
  ctx.journal.emit({ category: 'message', title: nameOf(w(ctx), from) + ' · ' + kind, detail: text, person: from, subject: thread, links: [thread] }, draft => {
    const record = draft.threads![thread];
    record.messageCount++;
    record.recent = [...record.recent, { id, from, kind, text, ...when(draft), revision: record.revisions.at(-1)?.n ?? 0 }].slice(-12);
  });
}
/**
 * Extra voices: adults without a seat who are named in a consequential or contested thread get a say of their own
 * (behind the voices flag, capped per century). Otherwise their household's seat holder answers for them.
 */
export function extraVoices(world: World, terms: ActionTerms | null, tier: Tier, existing: string[]) {
  if (!terms || tier === 'routine' || !voicesActive(world)) return [];
  return terms.people.filter(id => !existing.includes(id) && !world.people?.[id]?.seat && isAdult(world, world.people?.[id]));
}
/** Parties whose answer the thread waits on: living seat holders, anyone who has answered, and callable extra voices. */
export function consenting(world: World, thread: Thread) {
  return thread.parties.filter(id => {
    const person = world.people?.[id];
    if (!person?.alive) return false;
    return !!person.seat || thread.responses[id] !== undefined || (isAdult(world, person) && voicesActive(world));
  });
}
export function openThread(ctx: Ctx, proposer: string, terms: ActionTerms | null, partiesIn: string[], kind: Thread['kind'], topic: string, text: string, claimants?: string[]) {
  const world = w(ctx);
  const id = 'thread:' + ctx.number + ':' + (Object.keys(world.threads ?? {}).filter(key => key.startsWith('thread:' + ctx.number + ':')).length + 1);
  const places = terms?.place ? [terms.place] : [];
  const tier = initialTier(world, proposer, terms, kind);
  const parties = [...partiesIn, ...extraVoices(world, terms, tier, [proposer, ...partiesIn])];
  ctx.journal.emit({ category: 'agreement', title: 'Thread opened: ' + topic, detail: describeTerms(world, terms) + ' (' + tier + ')', person: proposer, subject: id, links: [id, ...places] }, draft => {
    draft.threads![id] = {
      id, topic, kind, tier, status: 'open', proposer, parties: order(draft, [proposer, ...parties]), awaiting: parties,
      responses: { [proposer]: 'accept' }, revisions: [{ n: 1, by: proposer, terms, ...when(draft) }], rounds: 0,
      reopenings: { era: eraOf(st(draft).clock.year), count: 0 }, reopen: [], places, opened: when(draft), closed: null, charge: 0,
      recent: [], messageCount: 0, produced: {}, ...(claimants ? { claimants } : {}),
    };
    if (terms) draft.people![proposer].memory.stances[terms.verb] = 'agree';
  });
  threadMessage(ctx, id, proposer, 'open', text || describeTerms(world, terms));
  return id;
}

function applyTurn(ctx: Ctx, person: string, turn: ResidentTurn, presented: Map<string, Set<string>>, initiatives: { person: string; terms: ActionTerms }[], counters: Map<string, { person: string; terms: ActionTerms; text: string }>, mayInitiate = true) {
  const frozen = ctx.frozen;
  ctx.journal.emit({ category: 'decision', title: nameOf(frozen, person) + ' took a turn', detail: [
    turn.replies.length + ' replies', turn.initiative ? 'initiative: ' + describeTerms(frozen, turn.initiative) : 'no initiative',
    turn.messages.length + ' messages'].join(' · '), person }, draft => {
    const s = st(draft);
    s.counters.residentTurns++;
    const era = String(eraOf(s.clock.year)), generation = String(draft.people![person].generation ?? 1);
    const decisions = s.decisions ?? { byEra: {}, byGeneration: {} };
    s.decisions = { byEra: { ...decisions.byEra, [era]: (decisions.byEra[era] ?? 0) + 1 }, byGeneration: { ...decisions.byGeneration, [generation]: (decisions.byGeneration[generation] ?? 0) + 1 } };
    const memory = draft.people![person].memory;
    // The turn has read what was in the snapshot; messages delivered earlier in this same round wait for the next turn.
    const read = new Set(frozen.people![person].memory.inbox.map(item => JSON.stringify(item)));
    memory.inbox = memory.inbox.filter(item => !read.has(JSON.stringify(item)));
    memory.feedback = [];
  });
  for (const reply of turn.replies.slice(0, 8)) applyReply(ctx, person, reply, presented, counters);
  if (turn.initiative && !mayInitiate) feedback(ctx, person, 'You were asked as an extra voice in a thread; only seat holders (and someone just come of age) take initiatives.');
  else if (turn.initiative) initiatives.push({ person, terms: turn.initiative });
  const seat = w(ctx).people![person].seat;
  if (turn.handover && seat) {
    const handover = turn.handover;
    const heir = handover.heir && handover.heir !== person && w(ctx).people?.[handover.heir]?.alive ? handover.heir : null;
    ctx.journal.emit({ category: 'decision', title: 'Handover words from ' + nameOf(w(ctx), person), detail: handover.message || 'No message.', person, subject: seat, audience: [] }, draft => {
      st(draft).seats[seat].handover = { heir, message: handover.message, promises: handover.promises.slice(0, 4), year: st(draft).clock.year };
    });
    if (heir && heir !== st(w(ctx)).seats[seat].heir) { nameHeir(ctx, seat, heir, null); markUseful(ctx, person); }
  }
  for (const message of turn.messages.slice(0, 3)) {
    const to = message.to.filter(id => id !== person && w(ctx).people?.[id]?.alive);
    if (!to.length) { feedback(ctx, person, 'A message had no living recipient.'); continue; }
    if (message.topic) {
      const parties = order(w(ctx), to.map(id => voiceOf(w(ctx), id)).filter((id): id is string => !!id && id !== person));
      if (parties.length) openThread(ctx, person, null, parties, 'talk', message.topic, message.text);
    } else {
      ctx.journal.emit({ category: 'message', title: nameOf(w(ctx), person) + ' wrote to ' + to.map(id => nameOf(w(ctx), id)).join(', '), detail: message.text, person }, draft => {
        for (const id of to) draft.people![id].memory.inbox = [...draft.people![id].memory.inbox, { from: person, text: message.text, tone: 'neutral' as const, ...when(draft) }].slice(-6);
      });
    }
  }
  if (turn.social && turn.social.to !== person && w(ctx).people?.[turn.social.to]?.alive) {
    const social = turn.social;
    ctx.journal.emit({ category: 'message', title: 'Social message from ' + nameOf(w(ctx), person), detail: social.text + ' (' + social.tone + ')', person }, draft => {
      const recipient = draft.people![social.to];
      recipient.memory.inbox = [...recipient.memory.inbox, { from: person, text: social.text, tone: social.tone, ...when(draft) }].slice(-6);
      const delta = social.tone === 'warm' ? trustStep : social.tone === 'cold' ? -trustStep : 0;
      recipient.memory.relationships[person] = clamp((recipient.memory.relationships[person] ?? 0) + delta, -trustLimit, trustLimit);
    });
  }
  if (turn.note) {
    const note = turn.note;
    ctx.journal.emit({ category: 'decision', title: 'Private note', detail: note.kind + ': ' + note.text, person, audience: [] }, draft => {
      const memory = draft.people![person].memory;
      memory.notes = [...memory.notes, { ...note, year: st(draft).clock.year }].slice(-12);
    });
  }
}
export function reopen(ctx: Ctx, threadId: string, reason: string, cause: string | null, raisedBy?: string) {
  const thread = w(ctx).threads![threadId];
  const era = eraOf(st(w(ctx)).clock.year);
  const count = thread.reopenings.era === era ? thread.reopenings.count : 0;
  if (count >= reopenLimitPerEra) return false;
  ctx.journal.emit({ category: 'agreement', title: 'Thread reopened: ' + thread.topic, detail: reason, subject: threadId, links: [threadId, ...thread.places], causes: cause ? [cause] : [] }, draft => {
    const record = draft.threads![threadId];
    record.status = 'open';
    record.rounds = 0;
    record.reopenings = { era, count: count + 1 };
    record.responses = raisedBy ? { [raisedBy]: 'accept' } : {};
    record.awaiting = consenting(draft, record).filter(id => id !== raisedBy);
    for (const party of record.parties) {
      const memory = draft.people?.[party]?.memory;
      if (memory) memory.openMatters = memory.openMatters.filter(id => id !== threadId);
    }
  });
  return true;
}
function applyReply(ctx: Ctx, person: string, reply: Reply, presented: Map<string, Set<string>>, counters: Map<string, { person: string; terms: ActionTerms; text: string }>) {
  const thread = w(ctx).threads?.[reply.thread];
  if (!thread || !thread.parties.includes(person)) { feedback(ctx, person, 'There is no thread ' + reply.thread + ' that includes you.'); return; }
  if (thread.status === 'agreed' || thread.status === 'refused') { feedback(ctx, person, 'Thread ' + thread.id + ' is already ' + thread.status + '. Start a new initiative instead.', [thread.id]); return; }
  if (thread.status === 'parked') {
    // Raising an open matter reopens it; the other parties answer next round.
    if (!reopen(ctx, thread.id, nameOf(w(ctx), person) + ' raised the open matter again.', null, person)) { feedback(ctx, person, 'Thread ' + thread.id + ' has been reopened too often this era.', [thread.id]); return; }
    threadMessage(ctx, thread.id, person, reply.kind, reply.text || reply.kind);
    if (reply.kind === 'counter' && reply.terms) {
      const cleaned = cleanTerms(w(ctx), person, reply.terms);
      if (cleaned.terms && !thread.revisions.some(revision => sameTerms(revision.terms, cleaned.terms))) {
        ctx.journal.emit({ category: 'agreement', title: 'New terms from ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), cleaned.terms), person, subject: thread.id, links: [thread.id] },
          draft => revise(draft, thread.id, person, cleaned.terms!));
        markUseful(ctx, person, 'thread');
      }
    }
    return;
  }
  threadMessage(ctx, thread.id, person, reply.kind, reply.text || reply.kind);
  if (reply.kind === 'counter') {
    if (!reply.terms) { feedback(ctx, person, 'A counter needs changed terms.', [thread.id]); return; }
    const cleaned = cleanTerms(w(ctx), person, reply.terms);
    if (!cleaned.terms) { feedback(ctx, person, 'The counter was not recorded: ' + cleaned.problem, [thread.id]); return; }
    if (sameTerms(thread.revisions.at(-1)!.terms, cleaned.terms)) {
      // Countering with the terms already on the table is agreeing to them.
      ctx.journal.emit({ category: 'agreement', title: nameOf(w(ctx), person) + ' accepts', detail: thread.topic + ' (a counter with the current terms)', person, subject: thread.id, links: [thread.id] }, draft => {
        draft.threads![thread.id].responses[person] = 'accept';
        draft.people![person].memory.stances[cleaned.terms!.verb] = 'agree';
      });
      return;
    }
    if (thread.revisions.some(revision => sameTerms(revision.terms, cleaned.terms))) {
      feedback(ctx, person, 'Those terms are already on the table in thread ' + thread.id + '; a counter needs changed terms, so yours is kept as a message.', [thread.id]);
      return;
    }
    if (counters.has(thread.id)) { feedback(ctx, person, 'Another counter reached thread ' + thread.id + ' first this round; yours is kept as a message.', [thread.id]); return; }
    counters.set(thread.id, { person, terms: cleaned.terms, text: reply.text });
    return;
  }
  if (reply.kind === 'accept' || reply.kind === 'decline') {
    const verb = thread.revisions.at(-1)?.terms?.verb;
    ctx.journal.emit({ category: 'agreement', title: nameOf(w(ctx), person) + (reply.kind === 'accept' ? ' accepts' : ' declines'), detail: thread.topic, person, subject: thread.id, links: [thread.id] }, draft => {
      draft.threads![thread.id].responses[person] = reply.kind;
      if (verb) draft.people![person].memory.stances[verb] = reply.kind === 'accept' ? 'agree' : 'oppose';
    });
  }
}

/** A counter: new revision by its author, who accepts it; every other party must answer it. Counters and new parties escalate. */
function revise(draft: World, threadId: string, by: string, terms: ActionTerms) {
  const thread = draft.threads![threadId];
  const added = terms.people.map(id => voiceOf(draft, id)).filter((id): id is string => !!id && !thread.parties.includes(id));
  const placeAdded = terms.place && !thread.places.includes(terms.place) ? [terms.place] : [];
  thread.revisions = [...thread.revisions, { n: thread.revisions.length + 1, by, terms, ...when(draft) }];
  const tier = maxTier(thread.tier, maxTier('consequential', initialTier(draft, by, terms, thread.kind)));
  added.push(...extraVoices(draft, terms, tier, [...thread.parties, ...added]));
  thread.parties = order(draft, [...thread.parties, ...added]);
  thread.places = [...thread.places, ...placeAdded];
  thread.responses = { [by]: 'accept' };
  thread.tier = tier;
  thread.awaiting = consenting(draft, thread).filter(id => id !== by);
}
/**
 * One round of a thread. Convergence: a thread earns another round only when this one changed its terms (a counter
 * with different terms, which may add a party). Saying something or repeating a position earns nothing. Parties who
 * have not yet been asked about the current terms still get their first answer; otherwise the thread settles or parks.
 */
function resolveThread(ctx: Ctx, threadId: string, presentedParties: Set<string>, counter: { person: string; terms: ActionTerms; text: string } | undefined, budget?: BudgetNote) {
  const before = w(ctx).threads![threadId];
  if (before.status !== 'open') return;
  const thrift = !!budget?.thrift;
  ctx.journal.emit({ category: 'agreement', title: 'Round ' + (before.rounds + 1) + ' of ' + before.topic, detail: presentedParties.size + ' parties had a turn.', subject: threadId, links: [threadId] }, draft => {
    const thread = draft.threads![threadId];
    thread.rounds++;
    thread.charge += presentedParties.size;
    thread.lastRound = draft.minute;
    if (counter) { revise(draft, threadId, counter.person, counter.terms); return; }
    const missing = consenting(draft, thread).filter(id => !thread.responses[id]);
    // Only parties not yet asked about these terms are still awaited; a party who answered has given their position.
    thread.awaiting = missing.filter(id => !presentedParties.has(id));
  });
  if (counter) markUseful(ctx, counter.person, 'thread');
  const thread = w(ctx).threads![threadId];
  const live = consenting(w(ctx), thread);
  const latest = thread.revisions.at(-1)!;
  if (!counter && live.every(id => thread.responses[id] === 'accept')) {
    if (latest.terms) for (const id of presentedParties) if (thread.responses[id] === 'accept') markUseful(ctx, id, 'thread');
    return closeThread(ctx, threadId, 'agreed');
  }
  if (!counter && (thread.responses[latest.by] === 'decline' || (thread.tier === 'routine' && Object.values(thread.responses).includes('decline')))) return closeThread(ctx, threadId, 'refused');
  const keepGoing = thread.rounds < roundCap(thread, thrift) && thread.awaiting.length > 0 && (!!counter || !Object.values(thread.responses).includes('decline'));
  if (!keepGoing) {
    if (thread.kind === 'talk' && !latest.terms) return closeThread(ctx, threadId, Object.values(thread.responses).includes('decline') ? 'parked' : 'agreed');
    return closeThread(ctx, threadId, 'parked');
  }
}
export function closeThread(ctx: Ctx, threadId: string, status: 'agreed' | 'refused' | 'parked') {
  const thread = w(ctx).threads![threadId];
  const conditions = status === 'parked' ? reopenConditions(thread, w(ctx)) : [];
  const disputed = thread.tier === 'contested' || thread.revisions.length > 1 || Object.values(thread.responses).includes('decline') || thread.reopenings.count > 0;
  const worthAMoment = thread.tier !== 'routine' || (status === 'agreed' && !!thread.revisions.at(-1)!.terms);
  ctx.journal.emit({ category: 'agreement', title: 'Thread ' + status + ': ' + thread.topic,
    ...(worthAMoment ? { moment: { kind: disputed ? 'dispute' as const : 'gathering' as const, record: threadId, people: thread.parties.map(id => ({ id, part: 'party' as const })) } } : {}),
    detail: status === 'parked' ? 'Left open after ' + thread.rounds + ' rounds. It reopens on: ' + [...new Set(conditions.map(item => item.kind.replace('_', ' ')))].join(', ') + '.' : 'After ' + thread.rounds + ' rounds.',
    subject: threadId, links: [threadId, ...thread.places] }, draft => {
    const record = draft.threads![threadId];
    record.status = status;
    record.awaiting = [];
    record.closed = when(draft);
    record.reopen = conditions;
    // Snapshots keep only what views need (the full transcript is rebuilt from the journal): a parked thread keeps the
    // messages its parties see when it comes back, a closed one its last word. This keeps a century's state small.
    record.recent = record.recent.slice(status === 'parked' ? -6 : -1);
    const latestTerms = record.revisions.at(-1)!.terms;
    for (const party of record.parties) {
      const memory = draft.people?.[party]?.memory;
      if (!memory) continue;
      memory.openMatters = status === 'parked' ? [...new Set([...memory.openMatters, threadId])] : memory.openMatters.filter(id => id !== threadId);
      // An agreement is a promise between its parties; keeping or breaking it moves trust.
      if (status === 'agreed' && latestTerms) memory.promises = [...(memory.promises ?? []), { to: record.parties.filter(id => id !== party), text: describeTerms(draft, latestTerms),
        thread: threadId, year: st(draft).clock.year, kept: null }].slice(-8);
    }
  });
  const latest = thread.revisions.at(-1)!;
  if (status === 'agreed' && latest.terms) execute(ctx, thread.proposer, latest.terms, threadId);
}const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/^\s*(a|an|the)\s+/, '').trim();
/** Two sets of terms are the same position: same verb, people, place, zone, offer and rule, and the same object wording. */
export function sameTerms(a: ActionTerms | null | undefined, b: ActionTerms | null | undefined) {
  if (!a || !b) return false;
  const key = (terms: ActionTerms) => JSON.stringify([terms.verb, words(terms.object), [...new Set(terms.people)].sort(), terms.zone, terms.place, terms.offer,
    terms.rule ? { ...terms.rule, households: [...terms.rule.households].sort() } : null]);
  return key(a) === key(b);
}

// ---------------------------------------------------------------- a conversation round

function detectConflicts(ctx: Ctx, initiatives: { person: string; terms: ActionTerms }[]) {
  const world = w(ctx);
  const byZone = new Map<string, { person: string; terms: ActionTerms }[]>();
  for (const item of initiatives) {
    if (!item.terms.zone || !['claim', 'build'].includes(item.terms.verb)) continue;
    byZone.set(item.terms.zone, [...(byZone.get(item.terms.zone) ?? []), item]);
  }
  const conflicted = new Set<{ person: string; terms: ActionTerms }>();
  for (const [zoneId, items] of byZone) {
    const houses = new Set(items.map(item => world.people![item.person].household));
    if (houses.size < 2) continue;
    const zone = st(world).zones[zoneId];
    const free = zone.slots - Object.values(world.places ?? {}).filter(place => place.zone === zoneId && place.status !== 'abandoned').length;
    const claims = items.filter(item => item.terms.verb === 'claim');
    const contestedClaims = claims.length >= 2 && new Set(claims.map(item => world.people![item.person].household)).size >= 2;
    if (!contestedClaims && free >= items.filter(item => item.terms.verb === 'build').length) continue;
    // LAW G7 (pending, Stream C): claim conflicts pick the first claimant in seat order; the law is a seeded order.
    const ordered = items.slice().sort((a, b) => order(world, [a.person, b.person])[0] === a.person ? -1 : 1);
    const claimants = order(world, ordered.map(item => item.person));
    for (const item of ordered) { conflicted.add(item); markUseful(ctx, item.person); }
    const first = ordered[0];
    openThread(ctx, first.person, first.terms, claimants.filter(id => id !== first.person), 'claim', 'Competing claims on the ' + zone.name.toLowerCase(),
      'Conflicting claims: ' + ordered.map(item => nameOf(world, item.person) + ' wants to ' + describeTerms(world, item.terms)).join('; ') + '. The claimants must settle it.', claimants);
  }
  return initiatives.filter(item => !conflicted.has(item));
}
function applyInitiative(ctx: Ctx, person: string, raw: ActionTerms) {
  const cleaned = cleanTerms(w(ctx), person, raw);
  if (!cleaned.terms) { feedback(ctx, person, 'Your initiative was not taken up: ' + cleaned.problem); return; }
  const terms = cleaned.terms;
  const parties = affectedParties(w(ctx), person, terms);
  markUseful(ctx, person);
  if (!parties.length) {
    ctx.journal.emit({ category: 'decision', title: 'Solo decision by ' + nameOf(w(ctx), person), detail: describeTerms(w(ctx), terms), person }, () => undefined);
    execute(ctx, person, terms, null);
    return;
  }
  openThread(ctx, person, terms, parties, 'action', terms.verb.replaceAll('_', ' ') + ' ' + terms.object, describeTerms(w(ctx), terms));
}

/** Records what the governor deferred (once per thread or wake per season) and a skipped strategic review. */
export function recordPacing(ctx: Ctx, governed: ReturnType<typeof governBusiness>) {
  const world = ctx.frozen, minute = world.minute;
  const threads = [...new Set(governed.dropped.filter(item => item.thread && !governed.called.has(item.person)).map(item => item.thread!))]
    .filter(id => world.threads![id].deferredAt !== minute);
  const wakes = [...new Set(governed.dropped.filter(item => item.wake !== undefined && !governed.called.has(item.person)).map(item => item.wake!))]
    .filter(index => st(world).wakes[index].deferredAt !== minute);
  const g = st(world).governor;
  if (!g || (!threads.length && !wakes.length && !governed.reviewSkipped)) return;
  ctx.journal.emit({ category: 'world', title: 'Pacing: turns deferred', detail: [threads.length ? threads.length + ' thread round' + (threads.length > 1 ? 's' : '') + ' deferred to next season' : '',
    wakes.length ? wakes.length + ' wake' + (wakes.length > 1 ? 's' : '') + ' deferred' : '', governed.reviewSkipped ? 'the strategic review moves to the four-year cadence' : ''].filter(Boolean).join('; ') + '.' }, draft => {
    const s = st(draft), gov = s.governor!;
    for (const id of threads) draft.threads![id].deferredAt = minute;
    s.wakes = s.wakes.map((wake, index) => wakes.includes(index) ? { ...wake, deferredAt: minute } : wake);
    s.governor = { ...gov, deferrals: gov.deferrals + threads.length + wakes.length, reviewsSkipped: gov.reviewsSkipped + (governed.reviewSkipped ? 1 : 0),
      rationedSeasons: gov.rationedSeasons + (gov.rationed ? 0 : 1), rationed: true };
    if (governed.reviewSkipped) s.lastReview = s.clock.year;
  });
}
export function runRound(ctx: Ctx) {
  const plan = prepareSettlement(ctx.frozen, ctx.number);
  if (plan.kind !== 'round') throw new Error('The scene input is a round but no resident has business.');
  const governed = governBusiness(ctx.frozen);
  const called = new Set(plan.turns.map(turn => turn.person));
  const stale = new Set(staleThreads(ctx.frozen).map(thread => thread.id));
  const auto = new Set(standingAccepts(ctx.frozen).map(item => item.thread));
  // A thread has its round when a party it awaits is called (at most once a season), or when it can settle without a call.
  const presented = new Map<string, Set<string>>();
  for (const thread of Object.values(ctx.frozen.threads ?? {})) {
    if (thread.status !== 'open' || !thread.awaiting.length || !threadDue(ctx.frozen, thread)) continue;
    const parties = thread.awaiting.filter(id => called.has(id));
    if (parties.length || stale.has(thread.id) || auto.has(thread.id)) presented.set(thread.id, new Set(parties));
  }
  const initiatives: { person: string; terms: ActionTerms }[] = [];
  const counters = new Map<string, { person: string; terms: ActionTerms; text: string }>();
  ctx.useful = { thread: new Set(), other: new Set() };
  recordPacing(ctx, governed);
  const consequentialRounds = governed.consequential.filter(id => presented.has(id)).length;
  ctx.journal.emit({ category: 'world', title: 'Conversation round', detail: plan.turns.length + ' residents called from one frozen snapshot: ' + plan.turns.map(turn => nameOf(ctx.frozen, turn.person)).join(', ') + '.' }, draft => {
    const s = st(draft);
    s.counters.rounds++;
    s.roundsThisSeason++;
    if (reviewDue(ctx.frozen)) s.lastReview = s.clock.year;
    s.wakes = s.wakes.filter(item => !called.has(item.person));
    if (s.governor && s.governor.season === draft.minute) s.governor = { ...s.governor, used: s.governor.used + plan.turns.length, consequential: s.governor.consequential + consequentialRounds };
    for (const turn of plan.turns) {
      const person = ctx.frozen.people![turn.person];
      if (person.dying || (!person.seat && comingOfAgeWake(ctx.frozen, turn.person) && exemptLeft(ctx.frozen))) s.exempt = { cap: s.exempt?.cap ?? 0, used: (s.exempt?.used ?? 0) + 1 };
      else if (!person.seat) s.voices = { cap: s.voices?.cap ?? 0, used: (s.voices?.used ?? 0) + 1 };
    }
  });
  for (const item of standingAccepts(ctx.frozen)) {
    ctx.journal.emit({ category: 'agreement', title: nameOf(ctx.frozen, item.person) + ' accepts by standing stance', detail: 'Thrift mode: a routine thread closed on the proposer’s terms without a call.', person: item.person, subject: item.thread, links: [item.thread] }, draft => {
      draft.threads![item.thread].responses[item.person] = 'accept';
      st(draft).counters.autoAccepted = (st(draft).counters.autoAccepted ?? 0) + 1;
    });
  }
  const kindsFor = (person: string) => {
    const kinds = new Set<string>(st(ctx.frozen).wakes.filter(item => item.person === person).map(item => item.kind ?? 'other'));
    if (governed.raw.some(item => item.person === person && item.cls === 'review')) kinds.add('review');
    if ([...presented].some(([, parties]) => parties.has(person))) kinds.add('thread');
    return [...kinds];
  };
  for (const turn of plan.turns) {
    const result = ctx.input.turns[turn.id];
    if (!result?.value) {
      ctx.journal.emit({ category: 'failure', title: 'No decision from ' + nameOf(ctx.frozen, turn.person), detail: result?.error ?? 'The turn has no recorded result.', person: turn.person }, () => undefined);
      continue;
    }
    const record = ctx.frozen.people![turn.person];
    applyTurn(ctx, turn.person, result.value, presented, initiatives, counters, !!record.seat || comingOfAgeWake(ctx.frozen, turn.person));
  }
  const remaining = detectConflicts(ctx, initiatives);
  for (const item of remaining) {
    if (tooSmall(item.terms)) {
      ctx.journal.emit({ category: 'failure', title: 'Too small to matter', detail: describeTerms(w(ctx), item.terms), person: item.person }, draft => { st(draft).counters.tooSmall++; });
      // HARDCODED A2 -> removed (Stream B): this feedback lists verbs, a second menu; it should state the five-year test only.
      feedback(ctx, item.person, '"' + item.terms.object + '" is too small to matter in five years; try a society-scale version (build, set a rule, form an agreement, teach, claim land).');
      continue;
    }
    applyInitiative(ctx, item.person, item.terms);
  }
  for (const [threadId, counter] of counters) if (!presented.has(threadId)) feedback(ctx, counter.person, 'Thread ' + threadId + ' has had its round this season; your counter is kept as a message and you can raise it again next season.', [threadId]);
  for (const [threadId, parties] of presented) resolveThread(ctx, threadId, parties, counters.get(threadId), ctx.input.budget);
  // Usefulness: a wake counts as useful only if the turn changed state beyond messages (terms, an agreement, an action, a rule).
  for (const turn of plan.turns) {
    const kinds = kindsFor(turn.person);
    const answered = !!ctx.input.turns[turn.id]?.value, useful = ctx.useful;
    const changedFor = (kind: string) => answered && (useful.thread.has(turn.person) || (kind !== 'thread' && useful.other.has(turn.person)));
    ctx.journal.emit({ category: 'world', title: 'Trigger tally', detail: kinds.map(kind => kind + (changedFor(kind) ? ' (changed state)' : ' (no change)')).join(', '), person: turn.person }, draft => {
      const tally = { ...(st(draft).triggers ?? {}) };
      for (const kind of kinds) tally[kind] = { wakes: (tally[kind]?.wakes ?? 0) + 1, changed: (tally[kind]?.changed ?? 0) + (changedFor(kind) ? 1 : 0) };
      st(draft).triggers = tally;
    });
  }
  ctx.useful = undefined;
  // A dying seat holder has had their last turn: now the seat passes on.
  closeOutDying(ctx, called);
}