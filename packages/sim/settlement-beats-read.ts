import type { World, WorldEvent } from '../contracts/index.ts';
import { beatCategories } from '../contracts/settlement.ts';
import type { Beat, BeatCategory, MomentPlace } from '../contracts/settlement.ts';
import { detectBeats } from './settlement-beats.ts';
import { listNames, topicTitle } from './settlement-words.ts';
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
/** Rarely used verbs as a reader says them ("found_custom" → "starting a custom"). */
const rareVerbs: Record<string, string> = { found_custom: 'starting a custom', set_rule: 'setting a rule', change_rule: 'changing a rule', form_agreement: 'making a formal agreement',
  amend_agreement: 'changing an agreement', end_agreement: 'ending an agreement', take_role: 'taking on a role', hand_over_role: 'handing over a role', refuse_role: 'turning down a role',
  teach: 'teaching', explore: 'exploring', claim: 'claiming land', repair: 'repairing', repurpose: 'putting a building to new use', move_household: 'moving a household', abandon: 'giving something up',
  build: 'building', open_trade: 'trading', other: 'other plans' };
const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
/**
 * A beat's summary in plain words (polish): beats are detected in record-speak ("A rarely used action: found_custom (3 of
 * 303)", "Kalin (generation 2) amended an inherited rule unopposed."); the timeline and the run page read these.
 */
function named(world: World, beat: BeatView): BeatView {
  if (beat.kind === 'custom_outlives_founders') return outlived(world, beat);
  if (beat.kind === 'contested_claim') {
    const thread = beat.records.map(id => world.threads?.[id]).find(item => !!item);
    const what = thread ? /^competing claims on (.+)$/i.exec(thread.topic)?.[1] ?? null : null;
    const people = beat.people.map(id => world.people?.[id]?.name ?? id);
    return { ...beat, summary: listNames(people) + (people.length > 2 ? ' all' : ' both') + ' claimed ' + (what ?? 'the same place') + '.' };
  }
  if (beat.kind === 'amendment') {
    const match = /^(.+?) \(generation (\d+)\) amended an inherited rule unopposed\.?$/.exec(beat.summary);
    if (match) return { ...beat, summary: match[1] + ', of the ' + (ordinals[Number(match[2]) - 1] ?? match[2] + 'th') + ' generation, changed a rule inherited from their elders, and no one objected.' };
  }
  if (beat.kind === 'outlier_rule') return { ...beat, summary: beat.summary.replace(/^A rule unlike the others:\s*/i, 'An unusual rule: ').replace(/([^.…])$/, beat.summary.length >= 140 ? '$1…' : '$1.') };
  if (beat.kind === 'unprecedented_kind') return { ...beat, summary: beat.summary.replace(/^(.+?) is unlike any other kind\.?$/i, (_m, kind: string) => 'The ' + kind.toLowerCase() + ' is unlike any other building here.') };
  if (beat.kind === 'trade_network') return { ...beat, summary: beat.summary.replace(/^(\d+) trade ventures by (\d+) households\.?$/i, '$2 households made $1 trades with each other.') };
  if (!needsTopic.has(beat.kind)) return beat;
  const topics = [...new Set(beat.records.map(id => world.threads?.[id]?.topic).filter((topic): topic is string => !!topic))].map(topicTitle);
  const rare = /^A rarely used action: (\w+) \((\d+) of (\d+)\)\.?$/.exec(beat.summary);
  const lead = rare ? 'Something rarely done here: ' + (rareVerbs[rare[1]] ?? rare[1].replace(/_/g, ' ')) + ' (' + rare[2] + ' of ' + rare[3] + ' plans)' : beat.summary.replace(/\.$/, '');
  if (!topics.length) return { ...beat, summary: lead + '.' };
  const shown = topics.slice(0, 2).join('; ') + (topics.length > 2 ? '; and ' + (topics.length - 2) + ' more' : '');
  return { ...beat, summary: lead + ': ' + shown + '.' };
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
  const noun = ['custom', 'agreement', 'role'].includes(rule.kind) ? rule.kind : ({ access: 'rule on who may use it', ownership: 'rule on who owns it', sharing: 'rule on sharing' } as Record<string, string>)[rule.kind] ?? 'rule';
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

