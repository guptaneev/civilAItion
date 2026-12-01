import type { World } from '../../packages/contracts/index.ts';
import type { Thread, Wake } from '../../packages/contracts/settlement.ts';
import { st, threadScope } from '../../packages/sim/settlement-core.ts';
import type { TurnRequest } from '../../packages/sim/settlement.ts';

// Wave 11 (hybrid resident reasoning): which resident turns are high-stakes. Under the `hybrid` reasoning setting a live
// resident call is sent with low reasoning when its business shapes the society, and with none otherwise. The setting
// only changes the live call (the effort is recorded with the call's result); the engine never reads this module, so
// replay is unaffected.

/** PLUMBING B3 (wave 11): a seat holder's first years in the seat count as high-stakes (the year they took it and the next). */
export const seatFirstYears = 1;
/** The thread a reason concerns (`Reply in thread thread:12:3: topic`), or null. Thread ids end before the colon that starts the topic. */
export const threadOfReason = (reason: string) => { const match = /\bthread (\S+)/.exec(reason); return match ? match[1].replace(/:$/, '') : null; };

/** The stake a pending wake addressed to `person` carries, or null for routine wakes. */
function wakeStake(world: World, person: string, wake: Wake): string | null {
  switch (wake.kind) {
    case 'founding': return 'founding';
    case 'succession': return /last turn/i.test(wake.reason) ? 'dying holder' : 'succession';
    // Only the youth's own wake (forming their values); the holder told of it is routine.
    case 'coming_of_age': return wake.subject === person ? 'coming of age' : null;
    case 'partner': return 'partner ask';
    // An heir's review names the person who died or left; a crowded household's split names the new household.
    case 'inheritance': return wake.subject && world.people?.[wake.subject] ? 'inheritance review' : wake.subject && world.households?.[wake.subject] ? 'household split' : null;
    case 'shortage': case 'denied': return 'crisis: ' + wake.kind;
    case 'damage': return wake.cause ? 'crisis: damage' : null;
    default: return null;
  }
}
/** Whether a household other than `person`'s has declined or countered in a thread (a counter is a revision by someone else). */
function opposed(world: World, thread: Thread, person: string) {
  const home = world.people?.[person]?.household;
  const other = (id: string) => !!world.people?.[id] && world.people[id].household !== home;
  return Object.entries(thread.responses ?? {}).some(([id, kind]) => (kind === 'decline' || kind === 'counter') && other(id))
    || (thread.recent ?? []).some(message => (message.kind === 'decline' || message.kind === 'counter') && other(message.from))
    || thread.revisions.slice(1).some(revision => revision.by !== thread.proposer && other(revision.by));
}
/** The stake a thread carries for a person replying in it, or null. */
function threadStake(world: World, thread: Thread, person: string): string | null {
  if (thread.tier === 'contested') return 'contested thread';
  const scope = threadScope(world, thread);
  if (scope === 'constitution' || scope === 'seats') return 'thread on ' + scope;
  if (thread.revisions.at(-1)?.terms?.verb === 'move_household') return 'household move';
  if (opposed(world, thread, person)) return 'opposed thread';
  return null;
}
/**
 * The high-stakes reasons in a resident's business this round (empty: routine). Thread rounds that are contested, decide
 * the constitution or seats, move a household, or met a decline or counter from another household; wakes for founding,
 * succession and handover (a dying holder's last turn), coming of age (the youth's own), a partner ask, an heir's
 * inheritance review, a household split, and crises (shortage, a denied withdrawal, damage from an event); and the first
 * year in an inherited seat. Every wake addressed to the person is part of their business (a called resident handles all of it).
 */
export function residentStakes(world: World, turn: Pick<TurnRequest, 'person' | 'reasons'>): string[] {
  const stakes = new Set<string>();
  for (const reason of turn.reasons) {
    const id = threadOfReason(reason);
    const thread = id ? world.threads?.[id] : undefined;
    const stake = thread ? threadStake(world, thread, turn.person) : null;
    if (stake) stakes.add(stake);
  }
  for (const wake of st(world).wakes ?? []) if (wake.person === turn.person) { const stake = wakeStake(world, turn.person, wake); if (stake) stakes.add(stake); }
  const seat = world.people?.[turn.person]?.seat;
  const held = seat ? st(world).seats?.[seat]?.history.at(-1) : undefined;
  if (held && held.holder === turn.person && held.to === null && held.reason !== 'founder' && st(world).clock.year - held.from <= seatFirstYears) stakes.add('new seat holder');
  return [...stakes];
}
