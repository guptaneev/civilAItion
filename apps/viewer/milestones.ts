import { adultAge } from '../../packages/contracts/settlement.ts';
import type { EraSummary, MomentMarker, PersonSummary } from '../../packages/contracts/settlement.ts';
import type { BeatView, MomentView } from './api.ts';
import { prose } from './display.ts';

// Pure helpers for the production run page: which recorded moments are milestones, how each plays on the map, era bands,
// and the jumps between them. Everything is derived from recorded data; nothing here writes story text of its own.

/** How a milestone plays on the map. */
export const effects = ['rise', 'invention', 'collapse', 'birth', 'lantern', 'coming_of_age', 'banner', 'glow', 'arrival', 'departure', 'council',
  'flood', 'storm', 'shake', 'repair', 'teaching', 'dispute', 'trade', 'event'] as const;
export type Effect = typeof effects[number];
export type MilestoneKind = 'invention' | 'build' | 'ruin' | 'birth' | 'death' | 'coming_of_age' | 'succession' | 'technique' | 'arrival' | 'departure' | 'council' | 'flood' | 'storm' | 'damage' | 'teaching' | 'claim';
export type Milestone = {
  id: string; kind: MilestoneKind; year: number; season: number; title: string;
  /** The record to load the recorded moment from (absent for a milestone derived from the people list). */
  record: string | null;
  /** 1 (minor) to 5 (defining): the timeline draws heavier milestones larger, and a scrub plays the heaviest one passed. */
  weight: number;
  effect: Effect;
  /** Records to try, in order, when `record` has no moment (a beat's kind or its own synthetic moment). */
  fallbacks?: string[];
  /** For a milestone derived from people rather than the journal: who it is about. */
  person?: { id: string; name: string; household: string };
};
export const milestoneLabels: Record<MilestoneKind, string> = {
  invention: 'New kind of building', build: 'Built', ruin: 'Fell to ruin', birth: 'Birth', death: 'Death', coming_of_age: 'Coming of age', succession: 'New voice on the council',
  technique: 'New technique', arrival: 'Arrival', departure: 'Departure', council: 'Shared decision', flood: 'Flood', storm: 'Storm', damage: 'Damage', teaching: 'Knowledge passed on', claim: 'Rival claims',
};
/** Colour family per milestone kind (CSS custom property names in prod.css). */
export const milestoneTone: Record<MilestoneKind, 'build' | 'life' | 'loss' | 'power' | 'world' | 'craft'> = {
  invention: 'craft', build: 'build', ruin: 'loss', birth: 'life', death: 'loss', coming_of_age: 'life', succession: 'power', technique: 'craft',
  arrival: 'life', departure: 'loss', council: 'power', flood: 'world', storm: 'world', damage: 'world', teaching: 'craft', claim: 'power',
};

const councilWords = /\b(rule|council|custom|constitution|office|law|amend|succession for|seat)\b/i;
const newKindWords = /new kind of place|a new kind/i;
/**
 * The milestone a moment marker is, or null for an everyday moment (most teachings, gatherings and repairs). Councils
 * are gatherings or disputes that set or changed a rule; a teaching counts the first time each skill is passed on.
 */
export function markerMilestone(marker: MomentMarker, taught: Set<string>): Milestone | null {
  const base = { id: marker.id, year: marker.year, season: marker.season, title: marker.title, record: marker.record };
  switch (marker.kind) {
    case 'build': return newKindWords.test(marker.title) ? { ...base, kind: 'invention', weight: 5, effect: 'invention' } : { ...base, kind: 'build', weight: 2, effect: 'rise' };
    case 'abandon': return { ...base, kind: 'ruin', weight: 3, effect: 'collapse' };
    case 'birth': return { ...base, kind: 'birth', weight: 2, effect: 'birth' };
    case 'death': return { ...base, kind: 'death', weight: 3, effect: 'lantern' };
    case 'succession': return { ...base, kind: 'succession', weight: 4, effect: 'banner' };
    case 'arrival': return { ...base, kind: 'arrival', weight: 4, effect: 'arrival' };
    case 'departure': return { ...base, kind: 'departure', weight: 3, effect: 'departure' };
    case 'flood': return { ...base, kind: 'flood', weight: 4, effect: 'flood' };
    case 'damage': return /\bflood/i.test(marker.title) ? { ...base, kind: 'flood', weight: 4, effect: 'flood' }
      : /storm|wind|gale|lightning/i.test(marker.title) ? { ...base, kind: 'storm', weight: 4, effect: 'storm' } : { ...base, kind: 'damage', weight: 2, effect: 'shake' };
    case 'gathering': case 'dispute': return /^thread agreed/i.test(marker.title) && councilWords.test(marker.title) ? { ...base, kind: 'council', weight: 3, effect: 'council' } : null;
    case 'teaching': {
      const skill = /^completed:\s*([^·]+)/i.exec(marker.title)?.[1]?.trim().toLowerCase();
      if (!skill || taught.has(skill)) return null;
      taught.add(skill);
      return { ...base, kind: 'teaching', weight: 2, effect: 'teaching' };
    }
    default: return null;
  }
}
/** "A custom was founded as Ulka came of age." → "Ulka came of age, and a custom was begun to mark it". */
export function riteTitle(summary: string) {
  const match = /^a custom was founded as (.+?) came of age\.?$/i.exec(summary.trim());
  if (!match) return summary;
  const names = match[1].split(/\s*,\s*|\s+and\s+/).filter(Boolean);
  const who = names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
  return who + ' came of age, and the family began a custom to mark it';
}
/** A beat that is a milestone the journal does not mark as one: a coming-of-age rite, a new technique or kind of place. */
export function beatMilestone(beat: BeatView): Milestone | null {
  const base = { id: beat.id, year: beat.year, season: beat.season, title: beat.summary ?? beat.kind, record: beat.id };
  // A new kind of place: play the build that first raised it (the beat's project record), with the invention's glow.
  if (beat.kind === 'new_kind') {
    const project = beat.records.find(record => record.startsWith('project:'));
    const kindId = beat.records.find(record => !record.includes(':'));
    return project ? { ...base, fallbacks: [...(kindId ? [kindId] : []), beat.id], title: 'A new kind of building: ' + (beat.summary ?? '').replace(/^a kind the world had never seen:\s*/i, '').replace(/\.$/, ''), record: project, kind: 'invention', weight: 5, effect: 'invention' } : null;
  }
  if (beat.kind === 'ritual_coming_of_age') return { ...base, title: riteTitle(base.title), kind: 'coming_of_age', weight: 4, effect: 'coming_of_age' };
  if (/technique/i.test(beat.kind)) return { ...base, kind: 'technique', weight: 4, effect: 'glow' };
  if (beat.kind === 'governance_invented' || beat.kind === 'succession_rewritten') return { ...base, kind: 'council', weight: 4, effect: 'council' };
  return null;
}
/** Each later-generation person who reached adulthood alive, from one people list (it keeps the dead). */
export function comingOfAge(people: PersonSummary[], until: number): Milestone[] {
  return people.filter(person => person.generation > 1 && person.born >= 0 && person.born + adultAge <= until
    && (person.died === null || person.died >= person.born + adultAge) && (person.left == null || person.left >= person.born + adultAge))
    .map(person => ({ id: 'coming-of-age:' + person.id, kind: 'coming_of_age' as const, year: person.born + adultAge, season: 1, title: person.name + ' came of age',
      record: null, weight: 1, effect: 'coming_of_age' as const, person: { id: person.id, name: person.name, household: person.household } }));
}
/** Every milestone of a run in time order: journal markers, beats and comings of age (one per person). */
export function collectMilestones(markers: MomentMarker[], beats: BeatView[] = [], people: PersonSummary[] = [], until = Infinity): Milestone[] {
  const taught = new Set<string>();
  const ordered = [...markers].sort((a, b) => a.scene - b.scene || a.id.localeCompare(b.id));
  const list = ordered.flatMap(marker => markerMilestone(marker, taught) ?? []);
  const rites = beats.flatMap(beat => beatMilestone(beat) ?? []);
  const ritePeople = new Set(rites.filter(item => item.kind === 'coming_of_age').map(item => item.year));
  // A recorded rite already marks its year's coming of age; the derived ones fill the other years.
  const derived = comingOfAge(people, until).filter(item => !ritePeople.has(item.year));
  return [...list, ...rites, ...derived].filter(item => item.year <= until)
    .sort((a, b) => a.year - b.year || a.season - b.season || b.weight - a.weight || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- jumps

export const nextMilestone = (list: Milestone[], year: number, minWeight = 3) => list.find(item => item.year > year && item.weight >= minWeight) ?? null;
export const previousMilestone = (list: Milestone[], year: number, minWeight = 3) => [...list].reverse().find(item => item.year < year && item.weight >= minWeight) ?? null;
/** The milestone a scrub from `from` to `to` should play: the heaviest one passed going forward (the latest of equals). */
export function passedMilestone(list: Milestone[], from: number, to: number): Milestone | null {
  if (to <= from) return null;
  let best: Milestone | null = null;
  for (const item of list) if (item.year > from && item.year <= to && (!best || item.weight >= best.weight)) best = item;
  return best && best.weight >= 2 ? best : null;
}
/** Thin milestones for drawing: at most `perBucket` in each `bucket`-year bucket, heaviest first, always keeping weight 5. */
export function thinMilestones(list: Milestone[], horizon: number, buckets: number, perBucket = 2): Milestone[] {
  const size = Math.max(1, horizon / Math.max(1, buckets));
  const groups = new Map<number, Milestone[]>();
  for (const item of list) { const key = Math.floor(item.year / size); groups.set(key, [...(groups.get(key) ?? []), item]); }
  return [...groups.values()].flatMap(group => [...group].sort((a, b) => b.weight - a.weight || a.year - b.year).filter((item, index) => index < perBucket || item.weight >= 5))
    .sort((a, b) => a.year - b.year || b.weight - a.weight);
}

// ---------------------------------------------------------------- eras

/** A narrator's era title, unless it only restates the span ("Era 1 summary (years 25 to 49)"). */
const usefulTitle = (title?: string | null) => {
  const trimmed = title?.replace(/^\s*era\s+\d+\s*[:·.\-–—]\s*/i, '').trim();
  return trimmed && !/^era\s+\d+\b|\bsummary\b/i.test(trimmed) ? trimmed : null;
};
/** The record-built era title without its span: "Years 0 to 24: Ari and Tam build the first wood store" → the headline. */
export const recordTitle = (title?: string | null) => /^\s*years\s+\d+\s+to\s+\d+\s*:\s*\S/i.test(title ?? '') ? title!.replace(/^\s*years\s+\d+\s+to\s+\d+\s*:\s*/i, '').trim() : null;
export type EraBand = { era: number; from: number; to: number; title: string; summary: string; narrated: boolean };
/**
 * Era bands for the timeline. A curated title (gallery.json, passed in as the era's narration with `curated: true`) wins;
 * otherwise the title comes from the records, which name people and what they did ("Ari and Tam build the first wood
 * store"), ahead of the narrator's topic list ("Early settlement growth and grove-edge claims"); the span is the last resort.
 * The summary is the curated or narrated one, else the one assembled from the records.
 */
export function eraBands(eras: EraSummary[]): EraBand[] {
  return eras.map(era => {
    const curated = !!(era.narration as { curated?: boolean } | null)?.curated;
    const fromRecords = recordTitle(prose(era.title));
    const title = (curated ? usefulTitle(prose(era.narration?.title)) : null) ?? fromRecords ?? usefulTitle(prose(era.narration?.title))
      ?? (era.era === 0 ? 'The founding years' : 'Years ' + era.from + ' to ' + era.to);
    return { era: era.era, from: era.from, to: era.to, narrated: !!era.narration, title, summary: prose(era.narration?.summary ?? era.summary) };
  });
}

// ---------------------------------------------------------------- how a moment plays on the map

/** The map effect for a recorded moment, given the milestone that opened it (if any). */
export function momentEffect(moment: Pick<MomentView, 'kind' | 'title'> & { source?: string }, hint?: Effect | null): Effect {
  if (hint) return hint;
  if (moment.source === 'codex') return 'invention';
  switch (moment.kind) {
    case 'death': return 'lantern';
    case 'birth': return 'birth';
    case 'succession': return 'banner';
    case 'arrival': return 'arrival';
    case 'departure': return 'departure';
    case 'abandon': return 'collapse';
    case 'flood': return 'flood';
    case 'damage': return /\bflood/i.test(moment.title) ? 'flood' : /storm|wind|gale/i.test(moment.title) ? 'storm' : 'shake';
    case 'build': return newKindWords.test(moment.title) ? 'invention' : 'rise';
    case 'repair': return 'repair';
    case 'teaching': return 'teaching';
    case 'gathering': return councilWords.test(moment.title) ? 'council' : 'event';
    case 'dispute': return councilWords.test(moment.title) ? 'council' : 'dispute';
    default: return 'event';
  }
}
/** The light a moment plays in: a death at dusk, a storm or flood under cloud. */
export const effectMood = (effect: Effect) => effect === 'lantern' ? 'dusk' as const : effect === 'storm' || effect === 'flood' ? 'storm' as const : 'day' as const;

/** Population living at the end of a year, from one people list. */
export const livingAt = (people: Pick<PersonSummary, 'born' | 'died' | 'left'>[], year: number) =>
  people.filter(person => person.born <= year && (person.died == null || person.died > year) && (person.left == null || person.left > year)).length;
/** Highest living population over the run, and the year it was reached. */
export function peakPopulation(people: Pick<PersonSummary, 'born' | 'died' | 'left'>[], until: number) {
  let peak = 0, at = 0;
  for (let year = 0; year <= until; year++) { const living = livingAt(people, year); if (living > peak) { peak = living; at = year; } }
  return { peak, year: at };
}
