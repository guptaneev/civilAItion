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
  const shown = beats.filter(beat => beat && typeof beat.id === 'string' && typeof beat.year === 'number')
    .map(beat => ({ ...beat, season: beat.season ?? 0, records: beat.records ?? [], people: beat.people ?? [], summary: beat.summary ?? beat.kind,
      category: isCategory(beat.category) ? beat.category : 'unusual' as BeatCategory }))
    .sort((a, b) => a.year - b.year || a.season - b.season || a.id.localeCompare(b.id));
  return mergeRepeats(shown).map(beat => named(world, beat));
}
/**
 * One beat per story: beats of the same kind with the same summary in the same year are one event told several times
 * (four customs founded around one death read as "A custom was founded as Lio died." four times on the timeline). They
 * merge into the earliest, keeping its id and joining records and people.
 */
export function mergeRepeats(beats: BeatView[]): BeatView[] {
  const kept = new Map<string, BeatView>();
  const out: BeatView[] = [];
  for (const beat of beats) {
    const key = beat.kind + '|' + beat.year + '|' + beat.summary;
    const first = kept.get(key);
    if (!first) { const copy = { ...beat, records: [...beat.records], people: [...beat.people] }; kept.set(key, copy); out.push(copy); continue; }
    for (const record of beat.records) if (!first.records.includes(record)) first.records.push(record);
    for (const person of beat.people) if (!first.people.includes(person)) first.people.push(person);
  }
  return out;
}
/** Beat kinds whose summary names no subject; the topics of the threads behind them say what happened. */
const needsTopic = new Set(['rare_verb', 'ritual_death']);
function named(world: World, beat: BeatView): BeatView {
  if (beat.kind === 'custom_outlives_founders') return outlived(world, beat);
  if (!needsTopic.has(beat.kind)) return beat;
  const topics = [...new Set(beat.records.map(id => world.threads?.[id]?.topic).filter((topic): topic is string => !!topic))];
  if (!topics.length) return beat;
  const shown = topics.slice(0, 2).join('; ') + (topics.length > 2 ? '; and ' + (topics.length - 2) + ' more' : '');
  return { ...beat, summary: beat.summary.replace(/\.$/, '') + ': ' + shown + '.' };
}

/**
 * "A agreement still stands after everyone who made it is gone." neither reads as English nor says which rule: name
 * the rule by its wording (cut to a phrase) so the timeline line tells the player what outlived its makers.
 */
function outlived(world: World, beat: BeatView): BeatView {
  const rule = beat.records.map(id => world.settlementRules?.[id]).find(item => !!item);
  if (!rule) return { ...beat, summary: beat.summary.replace(/^A (?=[aeiou])/i, 'An ') };
  const words = rule.text.replace(/^Rule:\s*/i, '').trim().replace(/\s+/g, ' ');
  const phrase = words.length > 90 ? words.slice(0, 90).replace(/\s+\S*$/, '').replace(/[.,;:]$/, '') + '…' : words.replace(/\.$/, '');
  const noun = ['custom', 'agreement', 'role'].includes(rule.kind) ? rule.kind : rule.kind + ' rule';
  return { ...beat, summary: 'The ' + noun + ' "' + phrase + '" still stands after everyone who made it is gone.' };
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

