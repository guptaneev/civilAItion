// FROZEN. The contract values the rules '3' engine was recorded with. Saves whose state says
// `settlement.versions.rules === '3'` replay through this folder, so nothing here may change: a different
// value would change the hash of every recorded rules '3' scene. Types still come from the live contracts
// (they decide no outcome); if a later change to a live type breaks this folder's typecheck, adapt the
// type here with a cast, never the behaviour.

export type * from '../../contracts/settlement.ts';
import type { HazardLevel, Share, Tier, Verb } from '../../contracts/settlement.ts';

export const settlementEngine = 'settlement-v1' as const;
export const settlementVersions = { engine: settlementEngine, rules: '3', turn: '2', ruling: '1', worldTurn: '1', narrator: '1' } as const;
export const seasonsPerYear = 4;
export const eraYears = 25;
export const adultAge = 16;
export const seatIds = ['seat-1', 'seat-2', 'seat-3', 'seat-4'] as const;
export const stocks = ['food', 'timber', 'stone', 'reeds', 'clay', 'tools'] as const;
export const shareFraction: Record<Share, number> = { some: .25, most: .6, all: 1 };
export const physicalVerbs: readonly Verb[] = ['build', 'repair', 'repurpose', 'explore', 'open_trade', 'other'];
export const eventBudgets: Record<HazardLevel, number> = { calm: 5, normal: 12, harsh: 25 };
export const roundCaps: Record<Tier, number> = { routine: 1, consequential: 3, contested: 5 };
export const reopenLimitPerEra = 4;
export const physicalEffectKinds = ['capacity', 'condition', 'yield', 'storage', 'stock', 'duration', 'risk'] as const;
export const forbiddenEffectWords = ['agreement', 'rule', 'role', 'access', 'owner', 'ownership', 'maintainer', 'succession', 'heir', 'thread',
  'consent', 'relationship', 'trust', 'promise', 'law', 'custom', 'seat', 'term', 'vote'];

// ---------------------------------------------------------------- frozen provider schemas (rules '3' scene inputs)
// Copies of the provider schemas as recorded under rules '3', so importing an old export still validates after the
// live schemas change (packages/store/portable.ts accepts either).

import { z } from 'zod';
const idPattern = /^[a-zA-Z0-9_:-]+$/;
const recordId = z.string().min(1).max(90).regex(idPattern).refine(value => !Object.hasOwn(Object.prototype, value));
const personIdSchema = recordId;
const shareSchema = z.enum(['some', 'most', 'all']);
const stockSchema = z.enum(stocks);
const verbSchema = z.enum(['build', 'repair', 'abandon', 'repurpose', 'set_rule', 'change_rule', 'form_agreement', 'amend_agreement', 'end_agreement',
  'take_role', 'hand_over_role', 'refuse_role', 'teach', 'move_household', 'explore', 'claim', 'open_trade', 'found_custom', 'other']);
const archetypeSchema = z.enum(['dwelling', 'store', 'water', 'field', 'workshop', 'hall', 'shrine', 'wall', 'dock', 'path']);
const hazards = ['flood', 'blight', 'fire', 'drought', 'storm'] as const;
const eventKindSchema = z.enum([...hazards, 'rich_seam', 'trader', 'newcomers']);

const ruleTermsSchema = z.strictObject({
  /** succession: who holds a seat when its holder dies with no living named heir (owners: the holder's household; everyone: the other seats decide; named: the listed households). */
  kind: z.enum(['access', 'ownership', 'sharing', 'succession']),
  who: z.enum(['everyone', 'owners', 'named']),
  households: z.array(recordId).max(8),
  share: shareSchema,
});
const actionTermsSchema = z.strictObject({
  verb: verbSchema,
  object: z.string().trim().min(1).max(160),
  people: z.array(personIdSchema).min(1).max(8),
  zone: recordId.nullable(),
  place: recordId.nullable(),
  offer: z.strictObject({ stock: stockSchema, share: shareSchema }).nullable(),
  rule: ruleTermsSchema.nullable(),
});
const replySchema = z.strictObject({
  thread: recordId,
  kind: z.enum(['accept', 'decline', 'counter', 'say']),
  text: z.string().max(300),
  terms: actionTermsSchema.nullable(),
});
export const residentTurnSchemaR3 = z.strictObject({
  replies: z.array(replySchema).max(8),
  initiative: actionTermsSchema.nullable(),
  messages: z.array(z.strictObject({ to: z.array(personIdSchema).min(1).max(4), text: z.string().trim().min(1).max(300), topic: z.string().max(80).nullable() })).max(3),
  social: z.strictObject({ to: personIdSchema, text: z.string().trim().min(1).max(300), tone: z.enum(['warm', 'neutral', 'cold']) }).nullable(),
  note: z.strictObject({ kind: z.enum(['hope', 'grudge', 'promise']), text: z.string().trim().min(1).max(200), about: personIdSchema.nullable() }).nullable(),
  /** A seat holder's word to whoever holds the seat next: an heir to name (or null), and what to pass on. Kept until succession. */
  handover: z.strictObject({ heir: personIdSchema.nullable(), message: z.string().trim().max(400), promises: z.array(z.string().trim().min(1).max(160)).max(4) }).nullable(),
});

const effectSchema = z.strictObject({
  kind: z.string().min(1).max(40),
  target: z.string().max(90).nullable(),
  stock: z.string().max(40).nullable(),
  amount: z.number().min(-200).max(200).nullable(),
  seasons: z.number().int().min(0).max(40).nullable(),
});
export const worldRulingSchemaR3 = z.strictObject({
  feasible: z.boolean(),
  reason: z.string().max(300),
  objectClass: z.string().trim().min(1).max(40),
  archetype: archetypeSchema,
  seasons: z.number().int().min(1).max(16),
  cost: z.strictObject({ stocks: z.array(z.strictObject({ stock: stockSchema, amount: z.number().int().min(0).max(60) })).max(6), labor: z.number().int().min(0).max(40) }),
  odds: z.strictObject({ success: z.number().int().min(0).max(100), partial: z.number().int().min(0).max(100), failure: z.number().int().min(0).max(100) }),
  capacity: z.number().int().min(0).max(200),
  effects: z.array(effectSchema).max(6),
  risks: z.array(z.strictObject({ hazard: z.enum(hazards), note: z.string().max(160) })).max(4),
});
export const worldTurnSchemaR3 = z.strictObject({
  events: z.array(z.strictObject({ kind: eventKindSchema, zone: recordId.nullable(), severity: z.number().int().min(1).max(3), text: z.string().trim().min(1).max(240) })).max(2),
  note: z.string().max(200),
});
export const narratorSchemaR3 = z.strictObject({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().min(1).max(1400),
  cites: z.array(recordId).max(12),
});

