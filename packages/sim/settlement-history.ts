import type { World, WorldEvent } from '../contracts/index.ts';
import type { Place, Thread, ThreadMessage } from '../contracts/settlement.ts';
import { describeTerms } from './settlement.ts';

// Read-side helpers for the jump-back: place histories, ranked linked threads, and thread transcripts.
// Everything is assembled locally from the saved run; browsing never calls the model.

const tierWeight = { routine: 0, consequential: 2, contested: 4 } as const;
/** Locally computed significance used to rank the threads that explain a place. */
export function threadSignificance(world: World, thread: Thread, place?: Place) {
  const producedHere = !!place && (thread.produced.place === place.id || (thread.produced.project !== undefined && world.settlementProjects?.[thread.produced.project]?.place === place.id));
  const ruleHere = !!place && thread.produced.rule !== undefined && (place.access === thread.produced.rule || world.settlementRules?.[thread.produced.rule]?.places.includes(place.id));
  return Math.round((thread.rounds + thread.parties.length + tierWeight[thread.tier] + 2 * thread.reopenings.count + thread.charge * .25 +
    (producedHere ? 4 : 0) + (ruleHere ? 4 : 0) + (thread.status === 'agreed' ? 1 : 0)) * 100) / 100;
}
export function threadRole(world: World, thread: Thread, place: Place): 'built' | 'rule' | 'claim' | 'other' {
  if (thread.produced.place === place.id || (thread.produced.project && world.settlementProjects?.[thread.produced.project]?.place === place.id)) return 'built';
  if (thread.produced.rule && (place.access === thread.produced.rule || world.settlementRules?.[thread.produced.rule]?.places.includes(place.id))) return 'rule';
  if (thread.kind === 'claim') return 'claim';
  return 'other';
}
export function placeHistory(world: World, id: string) {
  const place = world.places?.[id];
  if (!place) return null;
  const linked = new Set(place.history.flatMap(line => line.threads));
  for (const thread of Object.values(world.threads ?? {})) if (thread.places.includes(id) || thread.produced.place === id) linked.add(thread.id);
  const threads = [...linked].map(threadId => world.threads?.[threadId]).filter((thread): thread is Thread => !!thread).map(thread => ({
    id: thread.id, topic: thread.topic, status: thread.status, tier: thread.tier, rounds: thread.rounds, parties: thread.parties,
    significance: threadSignificance(world, thread, place), role: threadRole(world, thread, place),
  })).sort((a, b) => b.significance - a.significance || a.id.localeCompare(b.id));
  const year = world.settlement!.clock.year;
  const maintenance = place.maintainers.map(item => ({ ...item,
    text: 'Maintained years ' + item.from + ' to ' + (item.to ?? 'present (year ' + year + ')') + ' by ' + (world.households?.[item.by.id]?.name ?? world.people?.[item.by.id]?.name ?? item.by.id) +
      (item.agreement && world.threads?.[item.agreement] ? ' under the agreement in "' + world.threads[item.agreement].topic + '"' : '') }));
  return { place, history: place.history, maintenance, threads, rule: place.access ? world.settlementRules?.[place.access] ?? null : null };
}
export function placesAt(world: World) {
  return Object.values(world.places ?? {}).map(place => ({ id: place.id, name: place.name, archetype: place.archetype, zone: place.zone, position: place.position,
    status: place.status, condition: place.condition, capacity: place.capacity, owners: place.owners, access: place.access, built: place.built,
    threads: new Set([...place.history.flatMap(line => line.threads), ...Object.values(world.threads ?? {}).filter(thread => thread.places.includes(place.id)).map(thread => thread.id)]).size }));
}
/** Full transcript of a thread rebuilt from the journal (snapshots keep only the most recent messages). */
export function threadTranscript(world: World, id: string, events: WorldEvent[]) {
  const thread = world.threads?.[id];
  if (!thread) return null;
  const messages: (ThreadMessage & { scene: number })[] = [];
  for (const event of events) {
    const recent = event.change.threads?.[id]?.recent;
    if (event.category !== 'message' || event.subject !== id || !recent?.length) continue;
    messages.push({ ...recent.at(-1)!, scene: event.scene });
  }
  const people = Object.fromEntries(thread.parties.map(person => [person, world.people?.[person]?.name ?? person]));
  return { thread, messages, revisions: thread.revisions.map(revision => ({ ...revision, text: describeTerms(world, revision.terms) })), produced: thread.produced, people };
}
