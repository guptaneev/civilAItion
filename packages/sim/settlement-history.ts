import type { World, WorldEvent } from '../contracts/index.ts';
import type { Place, PlaceSummary, RenderFamily, SettlementProject, Thread, ThreadMessage } from '../contracts/settlement.ts';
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
/** The codex kind a place is drawn from, as the viewer needs it (name and description drive deterministic variation). */
export type KindRef = { id: string; name: string; description: string; family: RenderFamily };
/** A stalled site: its project is stalled or waiting, with the reason from its latest history line. */
export type StallRef = { project: string; reason: string; since: number };
export type PlaceView = PlaceSummary & { kind: KindRef | null; stalled: StallRef | null; purpose: string;
  /** A founding condition (a household's founding camp): standing at the start, built by no resident decision. */
  founding: boolean };
/** A place no resident decided on: it stood at the founding (no project, no builders). The viewer and history label it a founding condition. */
export const isFoundingPlace = (place: Place) => !place.project && !place.builders.length;

/**
 * The codex kind of a place. Stream A records it on the place (`kind`) or on its project (`kind`); either may be absent
 * in older saves, in which case the place has no codex kind and the viewer varies it by its own name instead.
 */
export function kindOf(world: World, place: Place): KindRef | null {
  const loose = place as Place & { kind?: string | null };
  const project = place.project ? world.settlementProjects?.[place.project] as (SettlementProject & { kind?: string | null }) | undefined : undefined;
  const id = loose.kind ?? project?.kind ?? null;
  const entry = id ? world.codexKinds?.[id] : undefined;
  if (!entry) return null;
  return { id: entry.id, name: entry.name, description: entry.description ?? '', family: entry.renderFamily };
}
const waiting: SettlementProject['status'][] = ['stalled', 'infeasible'];
export function stallOf(world: World, place: Place): StallRef | null {
  if (place.status !== 'planned' && place.status !== 'building') return null;
  const project = place.project ? world.settlementProjects?.[place.project] : undefined;
  if (!project || !waiting.includes(project.status)) return null;
  const line = [...place.history].reverse().find(entry => entry.kind !== 'planned') ?? place.history.at(-1);
  return { project: project.id, reason: line?.text ?? project.status, since: line?.year ?? project.started?.year ?? 0 };
}
export function placesAt(world: World): PlaceView[] {
  return Object.values(world.places ?? {}).map(place => ({ id: place.id, name: place.name, archetype: place.archetype, zone: place.zone, position: place.position,
    status: place.status, condition: place.condition, capacity: place.capacity, owners: place.owners, access: place.access, built: place.built, purpose: place.purpose,
    kind: kindOf(world, place), stalled: stallOf(world, place), founding: isFoundingPlace(place),
    threads: new Set([...place.history.flatMap(line => line.threads), ...Object.values(world.threads ?? {}).filter(thread => thread.places.includes(place.id)).map(thread => thread.id)]).size }));
}
/** A transcript line: the recorded message, the scene it was recorded in, and how many times its speaker restated it word for word. */
export type TranscriptEntry = ThreadMessage & { scene: number; restated?: number };
/**
 * Full transcript of a thread rebuilt from the journal (snapshots keep only the most recent messages). Every message
 * carried by a journal event is read (not only the newest), each message id is kept once, and a speaker's word-for-word
 * restatement of their own previous line (same kind and text, as a standing reply repeated in a later round) is folded
 * into that line as `restated` rather than shown again.
 */
export function threadTranscript(world: World, id: string, events: WorldEvent[]) {
  const thread = world.threads?.[id];
  if (!thread) return null;
  const seen = new Set<string>();
  const messages: TranscriptEntry[] = [];
  const last = new Map<string, TranscriptEntry>();
  for (const event of events) {
    const recent = event.change.threads?.[id]?.recent as ThreadMessage[] | undefined;
    if (event.category !== 'message' || event.subject !== id || !recent?.length) continue;
    for (const message of recent) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      const previous = last.get(message.from);
      if (previous && previous.kind === message.kind && previous.text === message.text) { previous.restated = (previous.restated ?? 0) + 1; continue; }
      const entry: TranscriptEntry = { ...message, scene: event.scene };
      messages.push(entry);
      last.set(message.from, entry);
    }
  }
  messages.sort((a, b) => a.scene - b.scene || a.year - b.year || a.season - b.season || messageOrder(a.id) - messageOrder(b.id));
  const people = Object.fromEntries(thread.parties.map(person => [person, world.people?.[person]?.name ?? person]));
  return { thread, messages, revisions: thread.revisions.map(revision => ({ ...revision, text: describeTerms(world, revision.terms) })), produced: thread.produced, people };
}
const messageOrder = (id: string) => Number(/:m(\d+)$/.exec(id)?.[1] ?? 0);
