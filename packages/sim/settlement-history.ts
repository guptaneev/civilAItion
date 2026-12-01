import type { World, WorldEvent } from '../contracts/index.ts';
import type { Place, PlaceSummary, RenderFamily, SettlementProject, Thread, ThreadMessage } from '../contracts/settlement.ts';
import { describeTerms } from './settlement.ts';
import { topicTitle } from './settlement-words.ts';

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
/**
 * How much a thread changed the settlement, for ranking era highlights (read side; it decides nothing in the world). It
 * counts consequences, not talk: a place that stood, a rule founded or reworded, a seat or a household moved, a repair
 * or other work done, how many households took part, and how many of them opposed it. Rounds, messages and charge do
 * not count, so a long run of routine trades no longer outranks the decisions that changed places, rules, seats or people.
 */
export function threadConsequence(world: World, thread: Thread) {
  const terms = thread.revisions.at(-1)?.terms ?? null;
  const agreed = thread.status === 'agreed';
  let score = 0;
  const place = thread.produced.place ? world.places?.[thread.produced.place] : undefined;
  const project = thread.produced.project ? world.settlementProjects?.[thread.produced.project] : undefined;
  const rule = thread.produced.rule ? world.settlementRules?.[thread.produced.rule] : undefined;
  const done = project && ['succeeded', 'partial'].includes(project.status);
  if (project?.verb === 'build' || project?.verb === 'repurpose') score += done && place && !neverStood(place) ? 6 : 1;
  else if (project) score += done ? 2.5 : .5;
  if (rule) score += (rule.thread === thread.id ? 4 : 2) + (rule.compiled?.effects.length ? 1 : 0);
  if (agreed && terms && (['take_role', 'hand_over_role', 'refuse_role', 'move_household', 'claim', 'abandon'].includes(terms.verb) || terms.seat || terms.heir)) score += 5;
  if (agreed && terms?.verb === 'open_trade' && !project) score += 1;
  const households = new Set([thread.proposer, ...thread.parties].map(id => world.people?.[id]?.household).filter(Boolean)).size;
  const opposed = Object.values(thread.responses).filter(kind => kind === 'decline' || kind === 'counter').length;
  score += Math.min(3, Math.max(0, households - 1)) + 1.5 * Math.min(3, opposed) + (thread.tier === 'contested' ? 1 : 0);
  return Math.round(score * 100) / 100;
}
export function threadRole(world: World, thread: Thread, place: Place): 'built' | 'rule' | 'claim' | 'other' {
  if (thread.produced.place === place.id || (thread.produced.project && world.settlementProjects?.[thread.produced.project]?.place === place.id)) return 'built';
  if (thread.produced.rule && (place.access === thread.produced.rule || world.settlementRules?.[thread.produced.rule]?.places.includes(place.id))) return 'rule';
  if (thread.kind === 'claim') return 'claim';
  return 'other';
}
/**
 * A plan that never stood: abandoned before it was ever built (a failed or forgotten project, not a ruin). Wave 4 saves
 * record it on the place (`neverStood`); older saves are read from the place itself: abandoned, with no build year and
 * no built or partial line in its history.
 */
export const neverStood = (place: Pick<Place, 'built' | 'status' | 'history'> & { neverStood?: boolean }) =>
  place.neverStood === true || (place.built === null && place.status === 'abandoned' && !place.history.some(line => line.kind === 'built' || line.kind === 'partial'));
const possessive = (name: string) => name + (/s$/i.test(name) ? "'" : "'s");
/**
 * A place's name as a reader sees it. Residents name what they build in their own voice ("More shelter for our household"),
 * which reads as nonsense on a shared map and makes every household's attempt look the same. When one household owns the
 * place, "my/our household" becomes that household's name and any other "my/our" its possessive. Deterministic; the
 * recorded name is kept on the place itself.
 */
export function displayName(world: World, place: Pick<Place, 'name' | 'owners'>) {
  const houses = [...new Set(place.owners.filter(owner => owner.kind === 'household').map(owner => owner.id))];
  if (houses.length !== 1 || !/\b(my|our)\b/i.test(place.name)) return place.name;
  const house = world.households?.[houses[0]]?.name;
  if (!house) return place.name;
  return place.name.replace(/\b(my|our) households?\b/gi, house).replace(/\b(my|our)\b/gi, possessive(house));
}
/** Owner ids as names (households and people), for a place's owner line. */
export const ownerNames = (world: World, place: Pick<Place, 'owners'>) =>
  place.owners.map(owner => owner.kind === 'household' ? world.households?.[owner.id]?.name ?? owner.id : world.people?.[owner.id]?.name ?? owner.id);
/** The place detail route's payload beyond PlaceDetail: the reader's name for the place, owner names and whether it ever stood. */
export type PlaceHistoryExtra = { ownerNames: string[]; neverStood: boolean };
export function placeHistory(world: World, id: string) {
  const stored = world.places?.[id];
  if (!stored) return null;
  const place = { ...stored, name: displayName(world, stored) };
  const linked = new Set(place.history.flatMap(line => line.threads));
  for (const thread of Object.values(world.threads ?? {})) if (thread.places.includes(id) || thread.produced.place === id) linked.add(thread.id);
  const threads = [...linked].map(threadId => world.threads?.[threadId]).filter((thread): thread is Thread => !!thread).map(thread => ({
    id: thread.id, topic: thread.topic, status: thread.status, tier: thread.tier, rounds: thread.rounds, parties: thread.parties, opened: thread.opened,
    significance: threadSignificance(world, thread, place), role: threadRole(world, thread, place),
  })).sort((a, b) => b.significance - a.significance || a.id.localeCompare(b.id));
  const year = world.settlement!.clock.year;
  // Upkeep of a place that has since been abandoned ended with it, even when no one recorded handing it back.
  const fell = place.status === 'abandoned' ? [...place.history].reverse().find(line => line.kind === 'abandoned')?.year ?? null : null;
  const maintenance = place.maintainers.map(item => ({ ...item,
    text: 'Kept up from year ' + item.from + ' to ' + (item.to ?? (fell !== null ? fell : 'now (year ' + year + ')')) + ' by ' + (world.households?.[item.by.id]?.name ?? world.people?.[item.by.id]?.name ?? item.by.id) +
      (item.agreement && world.threads?.[item.agreement] ? ', as agreed in "' + topicTitle(world.threads[item.agreement].topic) + '"' : '') +
      (item.to === null && fell !== null ? ' (abandoned in year ' + fell + ')' : '') }));
  return { place, history: place.history, maintenance, threads, rule: place.access ? world.settlementRules?.[place.access] ?? null : null,
    ownerNames: ownerNames(world, place), neverStood: neverStood(place) };
}
/** The codex kind a place is drawn from, as the viewer needs it (name and description drive deterministic variation). */
export type KindRef = { id: string; name: string; description: string; family: RenderFamily;
  /** The year the world wrote this kind (0 or null for kinds present at the founding). */
  since?: number | null;
  /** A kind the world wrote after the founding, for something residents set out to make: an invention the map marks. */
  invented?: boolean };
/** A stalled site: its project is stalled or waiting, with the reason from its latest history line. */
export type StallRef = { project: string; reason: string; since: number };
export type PlaceView = PlaceSummary & { kind: KindRef | null; stalled: StallRef | null; purpose: string;
  /** A founding condition (a household's founding camp): standing at the start, built by no resident decision. */
  founding: boolean;
  /** A plan abandoned before it ever stood: listed for its history, never drawn on the map as a building. */
  neverStood: boolean };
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
  const created = Object.values(world.codexRevisions ?? {}).find(item => item.entry.register === 'codexKinds' && item.entry.id === entry.id && item.change === 'created');
  const since = created?.year ?? (entry.createdBy === 'founding' ? 0 : null);
  return { id: entry.id, name: entry.name, description: entry.description ?? '', family: entry.renderFamily, since,
    invented: entry.createdBy !== 'founding' && (since ?? 0) > 0 };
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
  return Object.values(world.places ?? {}).map(place => ({ id: place.id, name: displayName(world, place), archetype: place.archetype, zone: place.zone, position: place.position,
    status: place.status, condition: place.condition, capacity: place.capacity, owners: place.owners, access: place.access, built: place.built, purpose: place.purpose,
    kind: kindOf(world, place), stalled: stallOf(world, place), founding: isFoundingPlace(place), neverStood: neverStood(place),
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
