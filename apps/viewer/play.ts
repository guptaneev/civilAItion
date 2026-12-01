import { adultAge, eraYears } from '../../packages/contracts/settlement.ts';
import type { ForkChange, ForkOptions, HazardLevel, MomentMarker, HouseholdSummary, Moment, MomentKind, PersonId, PersonSummary, SeatSummary } from '../../packages/contracts/settlement.ts';
import type { ForkRequest, PlaceSummary } from './api.ts';

// Pure helpers for the phase 5 play surface. Everything here works from recorded data; nothing writes story text.

// ---------------------------------------------------------------- year slider

export type SliderTick = { year: number; kind: 'era' | 'generation' | 'handover'; label: string };
export type SliderMarker = { year: number; id: string; record: string; template: MomentTemplate | null; text: string };

/**
 * Era ticks every `eraYears` up to the horizon; a generation tick at the first recorded birth of each later generation;
 * a handover tick wherever a seat changed hands. All but the era ticks come from the records.
 */
export function sliderTicks(horizon: number, people: Pick<PersonSummary, 'born' | 'generation'>[] = [], seats: Pick<SeatSummary, 'history'>[] = []): SliderTick[] {
  const ticks: SliderTick[] = [];
  for (let year = 0, era = 1; year <= horizon; year += eraYears, era++) ticks.push({ year, kind: 'era', label: 'Era ' + era });
  const firstBirth = new Map<number, number>();
  for (const person of people) if (person.generation > 1 && person.born >= 0) firstBirth.set(person.generation, Math.min(firstBirth.get(person.generation) ?? Infinity, person.born));
  for (const [generation, year] of [...firstBirth].sort((a, b) => a[0] - b[0])) if (year <= horizon) ticks.push({ year, kind: 'generation', label: 'Generation ' + generation });
  const handovers = [...new Set(seats.flatMap(seat => seat.history.slice(1).map(entry => entry.from)))].filter(year => year <= horizon);
  for (const year of handovers) ticks.push({ year, kind: 'handover', label: 'Seat handover' });
  const order = { era: 0, generation: 1, handover: 2 };
  return ticks.sort((a, b) => a.year - b.year || order[a.kind] - order[b.kind]);
}
/** Event markers for the slider: every recorded moment up to the scene (GET /saves/:id/moments/index), one per moment. */
export function sliderMarkers(markers: MomentMarker[]): SliderMarker[] {
  return markers.map(marker => ({ year: marker.year, id: marker.id, record: marker.record, template: templateOf[marker.kind] ?? null, text: marker.title }));
}
/**
 * What the views load for a slider position: following the head uses the head scene (`?at=`), a jumped-back year uses
 * `?year=` (the last scene at or before it). `key` changes whenever a reload is needed.
 */
export function yearView(pinned: number | null, headYear: number, revision: number) {
  if (pinned === null || pinned >= headYear) return { year: headYear, following: true, query: { at: revision } as { at?: number; year?: number }, key: 'at:' + revision };
  const year = Math.max(0, Math.round(pinned));
  return { year, following: false, query: { year } as { at?: number; year?: number }, key: 'year:' + year + '@' + revision };
}
/** Slider input to pinned state: the head year (or beyond) means follow the head again. */
export const pinYear = (next: number, headYear: number) => next >= headYear ? null : next;
/** Position of a year on the slider track, in percent. */
export const trackPercent = (year: number, max: number) => max <= 0 ? 0 : Math.max(0, Math.min(100, year / max * 100));
export const eraOf = (year: number) => Math.floor(year / eraYears);
/** The year the generation diff compares against: the last era boundary strictly before `year` (0 at the start). */
export const baselineYear = (year: number) => Math.max(0, Math.ceil(year / eraYears) * eraYears - eraYears);
/**
 * The year the map's "since" line compares with: the era boundary before `year`, or the one before that when the
 * boundary is under ten years back (at year 76 the map says what changed since year 50, not since year 75).
 */
export const compareYear = (year: number) => { const base = baselineYear(year); return year - base >= 10 ? base : Math.max(0, base - eraYears); };

// ---------------------------------------------------------------- generation diff

export type DiffKind = 'new' | 'damaged' | 'abandoned';
export type DiffEntry = { id: string; name: string; kind: DiffKind; detail: string };
const standing = (place: PlaceSummary) => place.status === 'in_use' || place.status === 'damaged' || place.status === 'repurposed';
/** A drop in condition this large counts as damage even without a status change. */
export const damageDrop = .25;

/** A plan abandoned before it was ever built, as the places route marks it (`PlaceView.neverStood`). */
export const neverStood = (place: object & { neverStood?: boolean }) => place.neverStood === true;
/** Plans given up before they stood, between two snapshots (shown as one count in the diff, not one row each). */
export const unbuiltSince = (previous: PlaceSummary[], current: PlaceSummary[]) => {
  const before = new Map(previous.map(place => [place.id, place]));
  return current.filter(place => neverStood(place) && before.get(place.id)?.status !== 'abandoned').length;
};
/** What is new, damaged or abandoned in `current` compared with `previous` (two places lists). */
export function generationDiff(previous: PlaceSummary[], current: PlaceSummary[]): DiffEntry[] {
  const before = new Map(previous.map(place => [place.id, place]));
  const now = new Set(current.map(place => place.id));
  const entries: DiffEntry[] = [];
  for (const place of current) {
    const old = before.get(place.id);
    // A plan abandoned before it ever stood was never part of the settlement: counted by `unbuiltSince`, not listed.
    if (neverStood(place)) continue;
    if (place.status === 'abandoned') {
      if (old?.status !== 'abandoned') entries.push({ id: place.id, name: place.name, kind: 'abandoned', detail: old ? 'was ' + old.status.replace('_', ' ') : 'abandoned before it stood' });
      continue;
    }
    if (standing(place) && (!old || !standing(old))) { entries.push({ id: place.id, name: place.name, kind: 'new', detail: old ? 'was ' + old.status.replace('_', ' ') : 'not present' }); continue; }
    if (!old) { if (place.status !== 'planned' && place.status !== 'building') entries.push({ id: place.id, name: place.name, kind: 'new', detail: 'not present' }); continue; }
    if (place.status === 'damaged' && old.status !== 'damaged') entries.push({ id: place.id, name: place.name, kind: 'damaged', detail: 'was ' + old.status.replace('_', ' ') });
    else if (old.condition - place.condition >= damageDrop) entries.push({ id: place.id, name: place.name, kind: 'damaged', detail: 'condition ' + Math.round(old.condition * 100) + '% to ' + Math.round(place.condition * 100) + '%' });
  }
  for (const old of previous) if (!now.has(old.id) && old.status !== 'abandoned') entries.push({ id: old.id, name: old.name, kind: 'abandoned', detail: 'no longer recorded' });
  const order: DiffKind[] = ['new', 'damaged', 'abandoned'];
  return entries.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- map: labels

type LabelPlace = Pick<PlaceSummary, 'id' | 'status' | 'capacity'> & { founding?: boolean };
const labelRank = (place: LabelPlace) => place.status === 'in_use' || place.status === 'damaged' || place.status === 'repurposed' ? (place.founding ? 1 : 0)
  : place.status === 'building' || place.status === 'planned' ? 2 : 3;
/** Places in the order their map labels claim space: the selected place, standing built places, founding camps, sites in progress, ruins. */
export function labelOrder<T extends LabelPlace>(places: T[], selected?: string | null): T[] {
  return [...places].sort((a, b) => Number(b.id === selected) - Number(a.id === selected) || labelRank(a) - labelRank(b) || b.capacity - a.capacity || a.id.localeCompare(b.id));
}
export type LabelBox = { id: string; inView: boolean; x: number; y: number; w: number; h: number };
/** Greedy de-overlap: in the given order, a label is shown when it is in view and does not overlap a label already shown. */
export function visibleLabels(boxes: LabelBox[], gap = 2): Set<string> {
  const placed: LabelBox[] = [];
  for (const box of boxes) {
    if (!box.inView) continue;
    if (placed.some(other => box.x < other.x + other.w + gap && other.x < box.x + box.w + gap && box.y < other.y + other.h + gap && other.y < box.y + box.h + gap)) continue;
    placed.push(box);
  }
  return new Set(placed.map(box => box.id));
}

// ---------------------------------------------------------------- map: wear, villagers, rule markers

/** 0 (fresh) to 1 (ruined): low condition dominates, age adds slow weathering over about a century. */
export function weathering(condition: number, age = 0, status?: string) {
  if (status === 'abandoned') return 1;
  const fromCondition = 1 - Math.max(0, Math.min(1, condition));
  const fromAge = Math.max(0, Math.min(1, age / 100)) * .35;
  return Math.min(1, fromCondition * .85 + fromAge);
}
export type Villager = { id: PersonId; name: string; household: string; x: number; z: number; color: string; child: boolean; elder: boolean; age: number };
/** Display only: the age from which a villager is drawn stooped and grey-haired. */
export const elderAge = 60;
const palette = ['#e7b37a', '#9fd0b4', '#b7a6ee', '#e79a98', '#8fb9df', '#d6d07b', '#c99bd8', '#7fd0cf'];
export function householdColor(households: { id: string }[], id: string) {
  const index = households.findIndex(household => household.id === id);
  return palette[(index < 0 ? 0 : index) % palette.length];
}
type LayoutPlace = Pick<PlaceSummary, 'id' | 'position'> & Partial<Pick<PlaceSummary, 'owners' | 'status' | 'archetype' | 'capacity'>>;
/** The standing dwellings a household owns at that year: where its people live on the map. */
export function householdDwellings(household: Pick<HouseholdSummary, 'id' | 'home'>, places: LayoutPlace[]) {
  const owned = places.filter(place => place.archetype === 'dwelling' && (place.status === 'in_use' || place.status === 'damaged' || place.status === 'repurposed')
    && place.owners?.some(owner => owner.kind === 'household' && owner.id === household.id));
  // The recorded home first, so a household of one dwelling stays where it always was.
  return owned.sort((a, b) => Number(b.id === household.home) - Number(a.id === household.home) || a.id.localeCompare(b.id));
}
/**
 * Each living person at home: a household's people are spread over the dwellings it owns at that year (about as many
 * per dwelling as it shelters, the rest at the home), clustered in front of each door, so a household of 35 reads as a
 * neighbourhood of houses with people at them rather than a ring around one place. A household with no standing
 * dwelling gathers at its recorded home place, or its zone centre.
 */
export function villagerLayout(people: PersonSummary[], households: HouseholdSummary[], places: LayoutPlace[],
  zones: Record<string, { center: [number, number] }>): Villager[] {
  const placeAt = new Map(places.map(place => [place.id, place.position]));
  const villagers: Villager[] = [];
  households.forEach((household, index) => {
    const home = (household.home && placeAt.get(household.home)) || zones[household.zone]?.center;
    const dwellings = householdDwellings(household, places);
    if (!home && !dwellings.length) return;
    const members = people.filter(person => person.household === household.id && person.alive);
    // Fill each dwelling up to its shelter (at least 3), round robin, then the rest share the dwellings evenly.
    const slots: [number, number][] = [];
    const room = dwellings.map(place => Math.max(3, place.capacity ?? 3));
    for (let n = 0; n < members.length; n++) {
      if (!dwellings.length) { slots.push(home!); continue; }
      const open = dwellings.findIndex((_, d) => slots.filter(slot => slot === dwellings[d].position).length < room[d]);
      slots.push(dwellings[open >= 0 ? open : n % dwellings.length].position);
    }
    const seen = new Map<[number, number], number>();
    members.forEach((person, n) => {
      const at = slots[n], k = seen.get(at) ?? 0;
      seen.set(at, k + 1);
      // In front of the door (toward the river, +z) in a small fan; a crowded home grows a wider fan.
      const angle = Math.PI / 2 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * .55 + index * .1, radius = 1.15 + .22 * Math.floor(k / 6);
      villagers.push({ id: person.id, name: person.name, household: household.id, x: at[0] + Math.cos(angle) * radius, z: at[1] + Math.sin(angle) * radius,
        color: householdColor(households, household.id), child: person.age < adultAge, elder: person.age >= elderAge, age: person.age });
    });
  });
  return villagers;
}
export type HouseholdMarker = { id: string; name: string; color: string; x: number; z: number; living: number; dwellings: number };
/** One marker per living household at the centre of its people, sized by how many live in it. */
export function householdMarkers(households: Pick<HouseholdSummary, 'id' | 'name'>[], villagers: Villager[], places: LayoutPlace[] = []): HouseholdMarker[] {
  return households.flatMap(household => {
    const mine = villagers.filter(villager => villager.household === household.id);
    if (!mine.length) return [];
    const x = mine.reduce((sum, item) => sum + item.x, 0) / mine.length, z = mine.reduce((sum, item) => sum + item.z, 0) / mine.length;
    return [{ id: household.id, name: household.name, color: householdColor(households, household.id), x, z, living: mine.length,
      dwellings: householdDwellings({ id: household.id, home: null }, places).length }];
  });
}
/** Places governed by a rule (the list route's `access` holds the rule id). */
export const ruledPlaces = (places: PlaceSummary[]) => new Map(places.filter(place => place.access).map(place => [place.id, place.access!]));

// ---------------------------------------------------------------- moment templates

export const momentTemplates = ['build', 'repair', 'damage', 'abandon', 'gathering', 'dispute', 'succession', 'arrival', 'departure',
  'ceremony', 'invention', 'trade', 'event', 'teaching'] as const;
export type MomentTemplate = typeof momentTemplates[number];
/** Every recorded moment kind (contracts `momentKinds`) plays one of the templates. */
export const templateOf: Record<MomentKind, MomentTemplate> = {
  build: 'build', repair: 'repair', damage: 'damage', flood: 'damage', abandon: 'abandon', gathering: 'gathering', dispute: 'dispute',
  succession: 'succession', arrival: 'arrival', birth: 'arrival', departure: 'departure', death: 'departure', teaching: 'teaching',
};
/** Generic fallback by render family, for a new codex kind: a place of meaning gets a ceremony, a dock a trade, the rest a build. */
export const familyTemplate: Record<string, MomentTemplate> = {
  dwelling: 'build', store: 'build', water: 'build', field: 'build', workshop: 'build', wall: 'build', path: 'build',
  hall: 'ceremony', shrine: 'ceremony', dock: 'trade',
};
/** Generic fallback by story-beat category (Stream G's six families). */
export const beatTemplate: Record<string, MomentTemplate> = {
  politics: 'dispute', economy: 'trade', culture: 'ceremony', memory: 'gathering', survival: 'damage', unusual: 'event',
};
/** Event kinds the damage template draws a specific effect for; any other world event plays the generic event template. */
export const hazardEffects = ['flood', 'fire', 'storm', 'drought', 'blight'] as const;
export type TemplateInput = Pick<Moment, 'kind' | 'lines'> & { source?: string; family?: string | null; beatCategory?: string | null; eventKind?: string | null; codexKind?: string | null };
/**
 * The animation template for a moment. Never null: a codex kind plays its family's template (a brand-new kind plays
 * `invention` when it has no place yet), a beat plays its category's, a compiled rule a ceremony, an open-ended event
 * the damage template when it is a known hazard and the generic event template otherwise; then the recorded kind; then
 * whether lines were recorded.
 */
export function momentTemplate(moment: TemplateInput & { places?: unknown[] }): MomentTemplate {
  if (moment.source === 'codex') return moment.places && moment.places.length ? familyTemplate[moment.family ?? ''] ?? 'build' : 'invention';
  if (moment.source === 'beat') return beatTemplate[moment.beatCategory ?? ''] ?? 'event';
  if (moment.source === 'rule') return 'ceremony';
  if (moment.eventKind && !(hazardEffects as readonly string[]).includes(moment.eventKind) && !['rich_seam', 'trader', 'newcomers'].includes(moment.eventKind)) {
    return moment.kind === 'arrival' ? 'arrival' : 'event';
  }
  if (moment.eventKind === 'trader') return 'trade';
  const known = templateOf[moment.kind as MomentKind];
  if (known === 'build' && moment.family && familyTemplate[moment.family] === 'ceremony') return 'ceremony';
  if (known === 'build' && moment.family === 'dock') return 'trade';
  return known ?? (moment.lines.length ? 'gathering' : moment.family ? familyTemplate[moment.family] ?? 'build' : 'event');
}
/** 3 to 8 seconds: the route's suggested length when given, else by template (speech grows with the recorded lines). */
export function momentDuration(template: MomentTemplate | null, lines = 0, suggestedMs?: number) {
  const base: Record<MomentTemplate, number> = { build: 6, repair: 5, damage: 5, abandon: 4, gathering: 3, dispute: 3, succession: 6, arrival: 5, departure: 4,
    ceremony: 5, invention: 6, trade: 5, event: 4, teaching: 4 };
  const seconds = suggestedMs ? suggestedMs / 1000 : template === 'gathering' || template === 'dispute' || template === 'teaching' ? base[template] + lines * 1.2 : template ? base[template] : 3;
  return Math.max(3, Math.min(8, seconds));
}
export type MomentFrame = { caption: string; speaker?: string; line?: string };
const statusText = (state: { status: string; condition: number } | null) => state ? state.status.replace('_', ' ') + ' ' + Math.round(state.condition * 100) + '%' : 'not standing';
/**
 * The label a moment is shown with, the same in the moments list, the slider and the player: its recorded kind ("teaching",
 * "birth"), or for a synthetic moment what it is about (a new kind of place, a rule, a story beat).
 */
export function momentLabel(moment: Pick<Moment, 'kind'> & { source?: string; beatCategory?: string | null }) {
  if (moment.source === 'codex') return 'New kind of place';
  if (moment.source === 'rule') return 'Rule';
  if (moment.source === 'beat') return 'Story beat' + (moment.beatCategory ? ' · ' + (beatCategoryLabels[moment.beatCategory] ?? moment.beatCategory) : '');
  return moment.kind.replaceAll('_', ' ').replace(/^./, initial => initial.toUpperCase());
}
/** Storyboard frames for a moment, all from its record: when, where and who; each recorded line; then the recorded result. */
export function momentFrames(moment: Moment): MomentFrame[] {
  const who = moment.people.map(person => person.name).join(', ');
  const where = moment.places.map(place => place.name).join(', ');
  const frames: MomentFrame[] = [{ caption: ['Year ' + moment.year + ' · season ' + (moment.season + 1), where, who].filter(Boolean).join(' · ') }];
  for (const line of moment.lines.slice(0, 6)) frames.push({ caption: line.name, speaker: line.name, line: line.text });
  if (!moment.lines.length) {
    const outgoing = moment.people.find(person => person.part === 'outgoing'), heir = moment.people.find(person => person.part === 'heir');
    if (outgoing && heir) frames.push({ caption: outgoing.name + ' → ' + heir.name });
  }
  const changed = moment.places.filter(place => place.before?.status !== place.after?.status || place.before?.condition !== place.after?.condition)
    .map(place => place.name + ': ' + statusText(place.before) + ' → ' + statusText(place.after));
  frames.push({ caption: [moment.title, ...changed].join(' · ') });
  return frames;
}

// ---------------------------------------------------------------- people panel

export type TreeNode = { person: PersonSummary; children: TreeNode[]; partners: PersonSummary[] };
/** A family tree from parent links: roots have no recorded parent in the list; each child sits under its first listed parent. */
export function familyTree(people: PersonSummary[]): TreeNode[] {
  const byId = new Map(people.map(person => [person.id, person]));
  const nodes = new Map(people.map(person => [person.id, { person, children: [] as TreeNode[], partners: [] as PersonSummary[] }]));
  const roots: TreeNode[] = [];
  for (const person of people) {
    const node = nodes.get(person.id)!;
    const parents = person.parents.filter(parent => byId.has(parent));
    if (!parents.length) { roots.push(node); continue; }
    const first = nodes.get(parents[0])!;
    first.children.push(node);
    for (const other of parents.slice(1)) if (!first.partners.some(partner => partner.id === other)) first.partners.push(byId.get(other)!);
  }
  // A second parent with no parents and no first-parent children of their own is shown beside their partner, not again at the root.
  const partnered = new Set([...nodes.values()].flatMap(node => node.partners.map(partner => partner.id)));
  const shownRoots = roots.filter(node => !(partnered.has(node.person.id) && !node.children.length));
  const sort = (list: TreeNode[]) => { list.sort((a, b) => a.person.born - b.person.born || a.person.name.localeCompare(b.person.name)); list.forEach(node => sort(node.children)); return list; };
  return sort(shownRoots);
}
export type Teaching = { teacher: PersonId; teacherName: string; learner: PersonId; learnerName: string; skill: string; year: number; level: number };
export function teachings(people: PersonSummary[]): Teaching[] {
  const names = new Map(people.map(person => [person.id, person.name]));
  return people.flatMap(person => person.skills.filter(skill => skill.teacher).map(skill => ({
    teacher: skill.teacher!, teacherName: skill.teacherName ?? names.get(skill.teacher!) ?? skill.teacher!, learner: person.id, learnerName: person.name,
    skill: skill.name, year: skill.year, level: skill.level })))
    .sort((a, b) => a.year - b.year || a.skill.localeCompare(b.skill));
}
/** When the current holder of a seat took it, and why, from its succession history. */
export function seatTenure(seat: SeatSummary) {
  const entry = [...seat.history].reverse().find(item => item.holder === seat.holder && item.to === null) ?? seat.history[seat.history.length - 1];
  return { from: entry?.from ?? 0, reason: entry?.reason ?? '' };
}

// ---------------------------------------------------------------- fork from here

export type ForkDraft = { label: string; mode: 'scripted' | 'live'; change: ForkChange['kind'];
  person: PersonId; temperament: string; values: string; skills: { name: string; level: number }[]; hazard: HazardLevel; project: string; outcome: 'success' | 'partial' | 'failure';
  thread: string; status: 'agreed' | 'refused' };
export function forkDraft(label: string, mode: ForkDraft['mode'], options?: ForkOptions | null): ForkDraft {
  const first = options?.people[0];
  return { label, mode, change: options?.projects.length ? 'outcome' : options?.threads.length ? 'thread' : 'hazard',
    person: first?.id ?? '', temperament: first?.temperament ?? '', values: first?.values.join('\n') ?? '', skills: first?.skills.map(skill => ({ ...skill })) ?? [],
    hazard: options?.hazard ?? 'normal', project: options?.projects[0]?.id ?? '', outcome: 'success', thread: options?.threads[0]?.id ?? '', status: 'agreed' };
}
/** The POST /saves/:id/forks/settlement body. Only the fields of the chosen change are sent; unchanged traits are left out. */
export function forkRequest(at: number, draft: ForkDraft, options?: ForkOptions | null): ForkRequest | null {
  const base = { at, label: draft.label.trim(), mode: draft.mode };
  if (draft.change === 'hazard') return { ...base, change: { kind: 'hazard', hazard: draft.hazard } };
  if (draft.change === 'outcome') return draft.project ? { ...base, change: { kind: 'outcome', project: draft.project, outcome: draft.outcome } } : null;
  if (draft.change === 'thread') return draft.thread ? { ...base, change: { kind: 'thread', thread: draft.thread, status: draft.status } } : null;
  if (!draft.person) return null;
  const current = options?.people.find(person => person.id === draft.person);
  const change: Extract<ForkChange, { kind: 'founder' }> = { kind: 'founder', person: draft.person };
  const temperament = draft.temperament.trim();
  const values = draft.values.split('\n').map(value => value.trim()).filter(Boolean).slice(0, 4);
  if (temperament !== (current?.temperament ?? '')) change.temperament = temperament;
  if (values.join('\n') !== (current?.values.join('\n') ?? '')) change.values = values;
  // Skills: only rows whose level changed or that are new; level 0 removes a skill.
  const had = new Map((current?.skills ?? []).map(skill => [skill.name, skill.level]));
  const skills = draft.skills.map(skill => ({ name: skill.name.trim(), level: Math.max(0, Math.min(5, Math.round(skill.level))) }))
    .filter(skill => skill.name && (had.has(skill.name) ? had.get(skill.name) !== skill.level : skill.level > 0)).slice(0, 6);
  if (skills.length) change.skills = skills;
  return change.temperament === undefined && change.values === undefined && change.skills === undefined ? null : { ...base, change };
}

// ---------------------------------------------------------------- spend cap

/** The new cap must be above the current one; returns microdollars or an error. */
export function nextSpendCap(dollars: number, current?: number): { ok: true; spendCap: number } | { ok: false; error: string } {
  const spendCap = Math.round(dollars * 1_000_000);
  if (!Number.isFinite(spendCap) || spendCap < 10_000) return { ok: false, error: 'Enter a dollar cap of at least $0.01.' };
  if (current !== undefined && spendCap <= current) return { ok: false, error: 'Choose a cap above the current $' + (current / 1_000_000).toFixed(2) + '.' };
  return { ok: true, spendCap };
}
/** Raise the cap, then resume playback. Resume is skipped if the raise fails. */
export async function raiseAndResume(raise: (spendCap: number) => Promise<unknown>, resume: () => Promise<unknown> | void, dollars: number, current?: number) {
  const next = nextSpendCap(dollars, current);
  if (!next.ok) throw new Error(next.error);
  await raise(next.spendCap);
  await resume();
  return next.spendCap;
}

// ---------------------------------------------------------------- codex-driven variation

/** A small deterministic string hash (FNV-1a), so the same kind always looks the same. */
export function hashText(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); }
  return hash >>> 0;
}
export const roofStyles = ['gable', 'flat', 'hip', 'dome'] as const;
export const decorations = ['none', 'chimney', 'banner', 'fence', 'pots', 'lantern'] as const;
export type Variation = { width: number; height: number; roof: typeof roofStyles[number]; hue: number; decoration: typeof decorations[number]; seed: number };
/**
 * Visual variation for a place, derived only from its codex kind's name and description (or, for a place with no
 * codex kind, its own name and purpose): proportions, roof style, a colour shift and one decoration. Purely cosmetic;
 * every place of one kind looks alike, and two kinds in one render family look different.
 */
export function kindVariation(name: string, description = ''): Variation {
  const seed = hashText(name.trim().toLowerCase() + '|' + description.trim().toLowerCase());
  const pick = (shift: number, count: number) => (seed >>> shift) % count;
  return { seed, width: .82 + pick(0, 9) * .05, height: .8 + pick(4, 9) * .06, roof: roofStyles[pick(8, roofStyles.length)],
    hue: (pick(12, 13) - 6) * .025, decoration: decorations[pick(18, decorations.length)] };
}
/** The variation source for a place summary: its codex kind when it has one, else its own name and purpose. */
export function placeVariation(place: { name: string; purpose?: string; kind?: { name: string; description: string } | null }) {
  return place.kind ? kindVariation(place.kind.name, place.kind.description) : kindVariation(place.name, place.purpose ?? '');
}

// ---------------------------------------------------------------- generation diff: people

export type PeopleDiff = { born: PersonSummary[]; died: PersonSummary[] };
/** People born and died after `baseline` and up to `year`, from one year's people list (it keeps the dead). */
export function peopleDiff(people: PersonSummary[], baseline: number, year: number): PeopleDiff {
  const within = (value: number | null | undefined) => value !== null && value !== undefined && value > baseline && value <= year;
  const byName = (a: PersonSummary, b: PersonSummary) => a.name.localeCompare(b.name);
  return { born: people.filter(person => within(person.born) && person.generation > 1).sort(byName),
    died: people.filter(person => within(person.died)).sort(byName) };
}

// ---------------------------------------------------------------- story beats

/** Display labels for Stream G's beat categories (the timeline filters). */
export const beatCategoryLabels: Record<string, string> = {
  politics: 'Politics', economy: 'Invention & economy', culture: 'Culture', memory: 'Memory', survival: 'Survival & collapse', unusual: 'Unusual',
};
export function filterBeats<T extends { category: string }>(beats: T[], off: Set<string>) { return beats.filter(beat => !off.has(beat.category)); }
/** Beats up to and including a year (the list under the timeline follows the year slider). */
export function beatsUpTo<T extends { year: number }>(beats: T[], year: number) { return beats.filter(beat => beat.year <= year); }

// ---------------------------------------------------------------- map: how a place looks (family, kind, material, size)

export const materials = ['timber', 'stone', 'reed', 'clay'] as const;
export type Material = typeof materials[number];
/** Wall colour by material; the roof colour comes from the kind, so two kinds of one family differ at a glance. */
export const materialColors: Record<Material, number> = { timber: 0xa47a52, stone: 0x9a978c, reed: 0xc9b27a, clay: 0xb9825e };
/** Roof colours a kind picks from (deterministic by its name): eight clearly different hues. */
export const roofColors = [0x9d4b3b, 0x4f6f8f, 0x6d8a4a, 0x8a5a8c, 0xc28a3a, 0x3f7f78, 0x7a5a3a, 0xb0644f] as const;
/** Each render family's default look: shape, roof style and wall material before the kind's own description refines it. */
export const familyLooks: Record<string, { roof: 'gable' | 'flat' | 'hip' | 'dome' | 'none'; material: Material; raised: boolean }> = {
  dwelling: { roof: 'gable', material: 'timber', raised: false }, store: { roof: 'hip', material: 'timber', raised: true },
  workshop: { roof: 'flat', material: 'stone', raised: false }, hall: { roof: 'gable', material: 'timber', raised: false },
  shrine: { roof: 'none', material: 'stone', raised: false }, water: { roof: 'none', material: 'stone', raised: false },
  field: { roof: 'none', material: 'clay', raised: false }, wall: { roof: 'none', material: 'stone', raised: false },
  dock: { roof: 'none', material: 'timber', raised: false }, path: { roof: 'none', material: 'clay', raised: false },
};
export type BuildingStyle = {
  family: string; material: Material; wall: number; roof: number; roofStyle: 'gable' | 'flat' | 'hip' | 'dome' | 'none';
  /** On posts (a raised store or shelter). */
  raised: boolean;
  /** Footprint scale from capacity (1 for a place sheltering nobody, up to about 1.9). */
  size: number;
  decoration: Variation['decoration'] | 'smoke' | 'anvil' | 'sacks';
  /** A kind the world wrote after the founding: the place marks it until an era has passed. */
  invented: boolean;
};
const words = (text: string, list: string[]) => list.some(word => new RegExp('\\b' + word, 'i').test(text));
/**
 * How a place is drawn, from its render family, its codex kind (name and description) and its capacity. Material comes
 * from the description's words (timber, stone, reed, clay); the roof colour from the kind's name, so a riverside
 * dwelling and a high-ground shelter, both dwellings, differ; size grows with capacity; a decoration says what the
 * place is for (a workshop smokes and has an anvil, a food store has sacks). Display only.
 */
export function buildingStyle(place: { archetype: string; capacity: number; name: string; purpose?: string;
  kind?: { id?: string; name: string; description: string; since?: number | null; invented?: boolean } | null }, year?: number, roofs?: Map<string, number>): BuildingStyle {
  const look = familyLooks[place.archetype] ?? familyLooks.dwelling;
  const text = (place.kind ? place.kind.name + ' ' + place.kind.description : place.name + ' ' + (place.purpose ?? ''));
  const material: Material = words(text, ['stone', 'mason', 'rock', 'slate']) ? 'stone' : words(text, ['reed', 'thatch', 'rush', 'wattle']) ? 'reed'
    : words(text, ['clay', 'mud', 'brick', 'adobe', 'earth']) ? 'clay' : words(text, ['timber', 'wood', 'log', 'plank']) ? 'timber' : look.material;
  const variation = place.kind ? kindVariation(place.kind.name, place.kind.description) : kindVariation(place.name, place.purpose ?? '');
  const raised = look.raised || words(text, ['raised', 'stilt', 'posts']);
  const decoration = place.archetype === 'workshop' ? (words(text, ['repair', 'fix', 'mend']) ? 'anvil' : 'smoke')
    : place.archetype === 'store' && words(text, ['food', 'grain', 'harvest']) ? 'sacks' : variation.decoration;
  const invented = !!place.kind?.invented && (year === undefined || place.kind.since == null || year - place.kind.since < eraYears);
  return { family: place.archetype, material, wall: materialColors[material], roof: roofs?.get(place.kind?.id ?? 'family:' + place.archetype) ?? roofColors[variation.seed % roofColors.length], roofStyle: look.roof === 'none' ? 'none' : place.archetype === 'dwelling' && variation.roof === 'flat' ? 'gable' : look.roof === 'gable' ? (variation.seed % 3 === 0 ? 'hip' : 'gable') : look.roof,
    raised, size: 1 + Math.min(.9, Math.sqrt(Math.max(0, place.capacity)) * .28), decoration, invented };
}
/**
 * One roof colour per kind, distinct within the run: kinds take colours in the order the world wrote them (by `since`,
 * then id), each starting from its name's hash and moving to the next free colour, so a kind written later never
 * changes the colour of one written before it and the map keeps its colours as the slider moves.
 */
export function kindRoofs(places: { archetype: string; name: string; purpose?: string; kind?: { id: string; name: string; description: string; since?: number | null } | null }[]) {
  const kinds = new Map<string, { since: number; seed: number }>();
  for (const place of places) {
    const key = place.kind?.id ?? 'family:' + place.archetype;
    if (kinds.has(key)) continue;
    kinds.set(key, { since: place.kind?.since ?? 0, seed: (place.kind ? kindVariation(place.kind.name, place.kind.description) : kindVariation(place.archetype)).seed });
  }
  const roofs = new Map<string, number>(), used = new Set<number>();
  // Codex kinds first (in the order the world wrote them), then places with no codex kind, by family.
  const family = (key: string) => Number(key.startsWith('family:'));
  for (const [key, { seed }] of [...kinds].sort((a, b) => family(a[0]) - family(b[0]) || a[1].since - b[1].since || a[0].localeCompare(b[0]))) {
    let index = seed % roofColors.length;
    for (let step = 0; step < roofColors.length && used.has(index); step++) index = (index + 1) % roofColors.length;
    used.add(index);
    roofs.set(key, roofColors[index]);
  }
  return roofs;
}
/** The first standing place of each kind (by build year): where an invention's marker goes, so a dozen stores do not all wear it. */
export function firstOfKinds<T extends { id: string; built?: number | null; status: string; kind?: { id: string } | null }>(places: T[]) {
  const first = new Map<string, T>();
  for (const place of places) {
    if (!place.kind || place.status === 'abandoned' || place.status === 'planned') continue;
    const kept = first.get(place.kind.id);
    if (!kept || (place.built ?? Infinity) < (kept.built ?? Infinity) || ((place.built ?? Infinity) === (kept.built ?? Infinity) && place.id < kept.id)) first.set(place.kind.id, place);
  }
  return new Set([...first.values()].map(place => place.id));
}

// ---------------------------------------------------------------- map: paths and fields that grow with use

type GrowthPlace = Pick<PlaceSummary, 'id' | 'position' | 'status' | 'archetype'> & { built?: number | null; name?: string; kind?: { name: string; description: string } | null };
const standingNow = (place: { status: string }) => place.status === 'in_use' || place.status === 'damaged' || place.status === 'repurposed';
export type PathSegment = { from: string; to: string; a: [number, number]; b: [number, number]; wear: number };
/**
 * Footpaths between the places in use: a minimum spanning tree over standing places (each place joined to its nearest
 * neighbour already on the network), so the network grows as the settlement does. `wear` (0 to 1) is how long both
 * ends have stood, so old paths are wide and worn and new ones faint.
 */
export function settlementPaths(places: GrowthPlace[], year: number): PathSegment[] {
  const nodes = places.filter(place => standingNow(place) && place.archetype !== 'path');
  if (nodes.length < 2) return [];
  const joined = [nodes[0]], left = nodes.slice(1), segments: PathSegment[] = [];
  const distance = (a: GrowthPlace, b: GrowthPlace) => Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);
  while (left.length) {
    let best: [number, number, number] = [0, 0, Infinity];
    left.forEach((candidate, i) => joined.forEach((node, j) => { const d = distance(candidate, node); if (d < best[2]) best = [i, j, d]; }));
    const [next] = left.splice(best[0], 1), node = joined[best[1]];
    joined.push(next);
    const age = year - Math.max(next.built ?? 0, node.built ?? 0);
    segments.push({ from: node.id, to: next.id, a: node.position, b: next.position, wear: Math.max(0, Math.min(1, age / 50)) });
  }
  return segments;
}
export type FieldPlot = { id: string; x: number; z: number; width: number; depth: number; angle: number; rows: number };
/** A worked plot beside each standing food store (food stores are where harvests go), so fields spread as stores do. */
export function fieldPlots(places: GrowthPlace[]): FieldPlot[] {
  return places.filter(place => standingNow(place) && (place.archetype === 'field' || (place.archetype === 'store' && /food|grain|harvest/i.test((place.kind?.name ?? '') + ' ' + (place.kind?.description ?? '') + ' ' + (place.name ?? '')))))
    .filter(place => place.archetype !== 'field').map(place => {
      const seed = hashText(place.id);
      const angle = (seed % 4) * Math.PI / 2 + .3;
      return { id: place.id, x: place.position[0] + Math.cos(angle) * 2.4, z: place.position[1] - Math.abs(Math.sin(angle)) * 2.2, width: 2.2 + (seed % 3) * .4, depth: 1.5, angle: (seed % 7) * .2, rows: 4 };
    });
}
/** A short label for what a place is ("Wood food store", "Basic workshop"): its kind's name, else its family. */
export const kindLabel = (place: { archetype: string; kind?: { name: string } | null }) => place.kind?.name ?? place.archetype.replace(/^./, c => c.toUpperCase());

// ---------------------------------------------------------------- moments on the map

export type MomentStage = 'gather' | 'act' | 'settle';
/** The moment's phases over its length: people walk in (0 to 0.3), act (0.3 to 0.8), then the result holds. */
export function momentPhase(t: number): { stage: MomentStage; local: number } {
  if (t < .3) return { stage: 'gather', local: t / .3 };
  if (t < .8) return { stage: 'act', local: (t - .3) / .5 };
  return { stage: 'settle', local: Math.min(1, (t - .8) / .2) };
}
/** Where a moment happens on the map: its first place, else the centre of the people in it, else the settlement's centre. */
export function momentFocus(moment: Pick<Moment, 'places' | 'people'>, villagers: Pick<Villager, 'id' | 'x' | 'z'>[], fallback: [number, number] = [6, -6]): [number, number] {
  if (moment.places[0]) return moment.places[0].position;
  const here = moment.people.map(person => villagers.find(villager => villager.id === person.id)).filter((item): item is Pick<Villager, 'id' | 'x' | 'z'> => !!item);
  if (here.length) return [here.reduce((sum, item) => sum + item.x, 0) / here.length, here.reduce((sum, item) => sum + item.z, 0) / here.length];
  return fallback;
}
/** Each person's spot when the moment acts: a ring around the focus, a teacher in the middle, two sides for a dispute. */
export function momentSpots(template: MomentTemplate, people: Pick<Moment['people'][number], 'id' | 'part'>[], focus: [number, number]): Map<string, [number, number]> {
  const spots = new Map<string, [number, number]>();
  const [x, z] = focus, count = Math.max(1, people.length);
  people.forEach((person, n) => {
    if (template === 'teaching' && person.part === 'speaker') { spots.set(person.id, [x, z + 1.6]); return; }
    if (template === 'dispute') { const side = n % 2 ? 1 : -1, row = Math.floor(n / 2); spots.set(person.id, [x + side * 1.5, z + 1.6 + row * .7 - .35]); return; }
    if (template === 'succession') { spots.set(person.id, [x + (person.part === 'heir' ? 1.2 : -1.2), z + 1.6]); return; }
    const angle = Math.PI / 2 + (n - (count - 1) / 2) * Math.min(.55, 2.6 / count), radius = template === 'teaching' ? 2.6 : 2.1;
    spots.set(person.id, [x + Math.cos(angle) * radius, z + Math.sin(angle) * radius]);
  });
  return spots;
}
/** The caption the map shows at time t (0 to 1): the opening line, each recorded line in turn, then the result. */
export function momentCaption(frames: MomentFrame[], t: number): MomentFrame {
  if (!frames.length) return { caption: '' };
  const index = Math.min(frames.length - 1, Math.floor(Math.max(0, t) * frames.length));
  return frames[index];
}
export const seasonNames = ['spring', 'summer', 'autumn', 'winter'] as const;
