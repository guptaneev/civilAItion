import type { World, WorldEvent } from '../contracts/index.ts';
import { beatCategories } from '../contracts/settlement.ts';
import type { Beat, BeatCategory, MomentPlace } from '../contracts/settlement.ts';
import { detectBeats } from './settlement-beats.ts';
import { beatKinds, codexMoment, momentPerson, placeMoment, ruleMoment } from './settlement-read.ts';
import type { MomentView } from './settlement-read.ts';

// Stream D: the read side of story beats (timeline, beat moments, live feed). Kept apart from settlement-read.ts so
// that no prompt or view builder can reach settlement-beats.ts through an import (Stream G's gate): only the server's
// read routes import this file.


/** A beat as the timeline shows it. `category` is always one of the six families, even from a stub that omits it. */
export type BeatView = Beat & { category: BeatCategory };
const isCategory = (value: unknown): value is BeatCategory => typeof value === 'string' && (beatCategories as readonly string[]).includes(value);
/**
 * Story beats up to the scene, sorted by time. Tolerant of an unfinished detector: a throw yields no beats, a beat with
 * no recognised category is shown as unusual, and malformed entries are dropped.
 */
export function beatsAt(world: World, events?: WorldEvent[]): BeatView[] {
  let beats: Beat[];
  try { beats = detectBeats(world, events); } catch { return []; }
  if (!Array.isArray(beats)) return [];
  return beats.filter(beat => beat && typeof beat.id === 'string' && typeof beat.year === 'number')
    .map(beat => ({ ...beat, season: beat.season ?? 0, records: beat.records ?? [], people: beat.people ?? [], summary: beat.summary ?? beat.kind,
      category: isCategory(beat.category) ? beat.category : 'unusual' as BeatCategory }))
    .sort((a, b) => a.year - b.year || a.season - b.season || a.id.localeCompare(b.id));
}

export function beatMoment(world: World, beat: BeatView, scene: number): MomentView {
  const places = beat.records.filter(id => id.startsWith('place:')).map(id => placeMoment(world, id)).filter((item): item is MomentPlace => !!item);
  return { id: beat.id + '@beat', kind: beatKinds[beat.category], record: beat.id, scene, year: beat.year, season: beat.season, title: beat.summary,
    places, people: beat.people.slice(0, 8).map(id => momentPerson(world, id, 'subject')), lines: [], thread: beat.records.find(id => id.startsWith('thread:')) ?? null,
    event: beat.records.find(id => id.startsWith('event:')) ?? null, project: beat.records.find(id => id.startsWith('project:')) ?? null, durationMs: 5000,
    source: 'beat', family: places[0]?.archetype ?? null, beatKind: beat.kind, beatCategory: beat.category };
}
/** Synthesizes a moment for a codex kind, a beat or a rule id; null when the record is none of these. */
export function syntheticMoment(world: World, record: string, scene: number, events?: WorldEvent[]): MomentView | null {
  if (world.codexKinds?.[record]) return codexMoment(world, record, scene);
  if (world.settlementRules?.[record]) return ruleMoment(world, record, scene);
  const beat = beatsAt(world, events).find(item => item.id === record);
  return beat ? beatMoment(world, beat, scene) : null;
}

