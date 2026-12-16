import { readdirSync, readFileSync } from 'node:fs';
import type { World } from '../contracts/index.ts';
import { seatIds } from '../contracts/settlement.ts';
import type { FounderProfile, SeatAgent, SettlementSetup } from '../contracts/settlement.ts';
import { lineOf } from '../sim/settlement-agents.ts';
import { defaultProfileRef, loadProfile, profileOf, residentInstructionsFor } from '../sim/settlement-profiles.ts';
import { digest } from './index.ts';
import { scenarioById } from './settlement-scenarios.ts';

// Bench: prompt strategies. Each is a plain text file in strategies/, tuned by editing it. The header says whether the
// text is added after the profile's resident instructions or replaces them (`mode`), which profile version a replacement
// was written for (`profile`), and whether the line's founder has a backstory (`backstories`). A strategy never changes
// the view or the answer's schema, and a run records its residents' answers, so editing a file never breaks a replay;
// `strategyDigest` says which text a result was measured with.

export type Strategy = { name: string; mode: 'add' | 'replace'; text: string; backstories: boolean; profile?: string };
const directory = new URL('./strategies/', import.meta.url);
export const strategyNames: readonly string[] = readdirSync(directory).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3)).sort();
const loaded = new Map<string, Strategy>();

export function loadStrategy(name: string): Strategy {
  const cached = loaded.get(name);
  if (cached) return cached;
  if (!strategyNames.includes(name)) throw new Error('Unknown strategy ' + name + '. The strategies are ' + strategyNames.join(', ') + '.');
  const parts = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(readFileSync(new URL(name + '.md', directory), 'utf8'));
  const header = Object.fromEntries((parts?.[1] ?? '').split('\n').map(line => line.split(/:\s*/, 2) as [string, string]));
  const unknown = Object.keys(header).filter(key => !['mode', 'profile', 'backstories'].includes(key));
  if (!parts || unknown.length || header.mode !== 'add' && header.mode !== 'replace') throw new Error('The strategy file ' + name + '.md needs a header with mode: add or mode: replace' + (unknown.length ? ', and has an unknown line: ' + unknown.join(', ') : '') + '.');
  const strategy: Strategy = { name, mode: header.mode, text: parts[2].trim(), backstories: header.backstories === 'true', ...(header.profile ? { profile: header.profile } : {}) };
  if (strategy.mode === 'replace' && (!strategy.text || !strategy.profile)) throw new Error('The strategy file ' + name + '.md replaces the prompt, so it needs a text and the profile it was written for.');
  loaded.set(name, strategy);
  return strategy;
}

const stories = new Map<string, Record<string, string>>();
/** A scenario's backstories by founder name (empty when the scenario has none). */
export function backstoriesOf(scenario: string): Record<string, string> {
  if (!scenarioById(scenario)) return {};
  let found = stories.get(scenario);
  if (!found) {
    try { found = JSON.parse(readFileSync(new URL('backstories/' + scenario + '.json', directory), 'utf8')) as Record<string, string>; }
    catch (failure) { if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure; found = {}; }
    stories.set(scenario, found);
  }
  return found;
}
/** Identifies a strategy's exact text (its backstories included). */
export function strategyDigest(name: string): string {
  const strategy = loadStrategy(name);
  return digest({ ...strategy, ...(strategy.backstories ? { stories: Object.fromEntries(readdirSync(new URL('backstories/', directory)).filter(file => file.endsWith('.json')).map(file => [file, backstoriesOf(file.slice(0, -5))])) } : {}) });
}

const person = (founder: FounderProfile | undefined) => founder && digest([founder.name, founder.age, founder.values, founder.temperament, founder.skills, founder.relationships, founder.household]);
/** The backstory of a line's founder. A story belongs to the scenario's own founder: one the setup has changed has none. */
export function backstoryFor(setup: SettlementSetup, line: number): string | null {
  const original = setup.scenario ? scenarioById(setup.scenario)?.setup.founders[line] : undefined, founder = setup.founders[line];
  return original && person(original) === person(founder) ? backstoriesOf(setup.scenario!)[founder.name] ?? null : null;
}
/** Why a strategy cannot play a founding line of this setup, in plain words, or null when it can. */
export function strategyProblem(setup: SettlementSetup, name: string, line: number): string | null {
  if (!strategyNames.includes(name)) return 'Unknown strategy ' + name + '. The strategies are ' + strategyNames.join(', ') + '.';
  const strategy = loadStrategy(name), profile = setup.profile ?? defaultProfileRef, used = profile.id + '@' + profile.version;
  // A rewording is faithful to one text: a later profile with the same resident instructions may still use it.
  const reworded = strategy.profile?.split('@');
  if (reworded && loadProfile(reworded[0], reworded[1]).residentInstructions !== loadProfile(profile.id, profile.version).residentInstructions)
    return 'The strategy ' + name + ' rewords the prompt of profile ' + strategy.profile + ', and the prompt of ' + used + ' is different.';
  if (strategy.backstories && !backstoryFor(setup, line)) return 'The strategy ' + name + ' has no backstory for ' + setup.founders[line].name + ': it needs a scenario with backstories and that scenario\'s own founders, unchanged.';
  return null;
}

/**
 * Bench ablation (`talk: false`): what residents are told when the settlement has no conversation. The engine side is
 * `withoutTalk` (settlement-agents.ts), which drops the same fields before an answer is recorded.
 */
export const silentInstructions = 'The people of this settlement do not speak with each other, and nobody expects it: no messages, no social messages, no words sent along with an act. Leave messages empty and social null, and leave empty the text of a reply, the text of a partner request, and the message and promises of a handover. Answer a thread by accepting it, declining it or countering with changed terms; a reply that only says something is not heard. The why of an initiative stays with you. People learn what you want from what you propose, accept, pledge and do.';

/** Whether a person descends, through any parent, from the household a founding line began with. */
function ofFamily(world: World, id: string, origin: string, seen: ReadonlySet<string> = new Set()): boolean {
  const record = world.people?.[id];
  if (!record || seen.has(id)) return false;
  return record.origin === origin || record.parents.some(parent => ofFamily(world, parent, origin, new Set([...seen, id])));
}
/**
 * A resident's instructions: the profile's own, with the person's strategy added or put in its place, the founder's
 * backstory for the founder and their family (a newcomer who only drew the line by lot is told no family story), and the
 * no-talk note. Without an agent and with talk on, the profile's instructions unchanged.
 */
export function residentPrompt(world: World, setup: SettlementSetup, id: string, agent: SeatAgent | null, base: string): string {
  const parts = [base];
  if (agent) {
    const strategy = loadStrategy(agent.strategy);
    if (strategy.mode === 'replace') parts[0] = residentInstructionsFor(world, { ...profileOf(world), residentInstructions: strategy.text });
    else if (strategy.text) parts.push(strategy.text);
    if (strategy.backstories) {
      const line = lineOf(world, id), founder = world.settlement!.seats[seatIds[line]]?.history[0]?.holder, story = backstoryFor(setup, line);
      // A fork may have put someone else in the founder's place; the story is not theirs.
      if (story && founder && world.people?.[founder]?.name === setup.founders[line].name) {
        if (founder === id) parts.push('Your own story, as one who knows you well would tell it: ' + story);
        else if (world.people[founder].origin && ofFamily(world, id, world.people[founder].origin)) parts.push('The story told in your family about ' + setup.founders[line].name + ', who was there at the founding: ' + story);
      }
    }
  }
  if (setup.talk === false) parts.push(silentInstructions);
  return parts.join('\n');
}
