import { readFileSync } from 'node:fs';
import { seedNumber } from '../scenarios/index.ts';
import type { World } from '../contracts/index.ts';
import { verbs } from '../contracts/settlement.ts';
import type { Verb } from '../contracts/settlement.ts';
import { behaviorProfileSchema } from '../contracts/settlement.ts';
import type { BehaviorProfile, ProfileRef } from '../contracts/settlement.ts';

// Stream B: behavior profiles. Every prompt and trait description is data in packages/scenarios/profiles/:
// `<id>.json` holds the current version of a profile, and `<id>@<version>.json` keeps a version a run has recorded
// once the current file moves on. A run records the id and version it used, so replay and comparison stay exact.

/** New runs use this profile version. Versions 1 (the rules '3' text, verbatim), 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17 and 18 are archived as default@<version>.json. */
export const defaultProfileRef: ProfileRef = { id: 'default', version: '19' };
const directory = new URL('../scenarios/profiles/', import.meta.url);
const loaded = new Map<string, BehaviorProfile>();

function read(name: string) {
  try { return JSON.parse(readFileSync(new URL(name, directory), 'utf8')) as unknown; } catch { return null; }
}
/** Loads a profile at an exact version: the archived `<id>@<version>.json` if it exists, else the current `<id>.json` when its version matches. */
export function loadProfile(id: string, version: string): BehaviorProfile {
  const key = id + '@' + version;
  const cached = loaded.get(key);
  if (cached) return cached;
  if (!/^[a-z0-9-]{1,40}$/.test(id) || !/^[a-z0-9.-]{1,20}$/.test(version)) throw new Error('Invalid behavior profile reference ' + key + '.');
  const raw = read(key + '.json') ?? read(id + '.json');
  if (!raw) throw new Error('No behavior profile ' + id + '.');
  const profile = behaviorProfileSchema.parse(raw);
  if (profile.id !== id || profile.version !== version) throw new Error('Behavior profile ' + id + ' is at version ' + profile.version + ', not ' + version + '.');
  loaded.set(key, profile);
  return profile;
}
/** The profile a run uses (recorded in its state), or the default for runs that predate profiles. */
export const profileOf = (world: World): BehaviorProfile => {
  const ref = world.settlement?.profile ?? defaultProfileRef;
  return loadProfile(ref.id, ref.version);
};

/** The live seat count, written into the resident instructions where the profile says `{seats}` (A3: never a fixed count). */
export function seatPhrase(world: World) {
  const seats = Object.values(world.settlement?.seats ?? {});
  const held = seats.filter(seat => seat.holder && world.people?.[seat.holder]?.alive).length;
  return seats.length + (seats.length === 1 ? ' seat' : ' seats') + (held === seats.length ? '' : ' (' + held + ' held)');
}
/** A profile's resident instructions for this world: placeholders filled from live state, nothing else changed. */
export function residentInstructionsFor(world: World, profile: BehaviorProfile = profileOf(world)) {
  return profile.residentInstructions.replaceAll('{seats}', seatPhrase(world));
}

/**
 * M3 (wave 2): the verbs a resident's view lists, in an order drawn from the run seed and the call's id (a seeded
 * Fisher-Yates shuffle), so no verb comes first by construction. The order is a pure function of recorded state, so
 * replay sees the same list; `verbsShuffled` is recorded in the view itself.
 */
// PLUMBING A4 (Stream B): the order is seeded per call; the verb list itself stays the fixed plumbing list.
export function verbOrder(world: World, callId: string): Verb[] {
  const list = [...verbs];
  for (let index = list.length - 1; index > 0; index--) {
    const pick = seedNumber(world.seed + ':verbs:' + callId + ':' + index) % (index + 1);
    [list[index], list[pick]] = [list[pick], list[index]];
  }
  return list;
}
