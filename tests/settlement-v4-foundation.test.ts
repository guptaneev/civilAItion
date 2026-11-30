import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { behaviorProfileSchema, founderProfileSchema, ruleCompileSchema, seatSchema, settlementVersions, stocks } from '../packages/contracts/settlement.ts';
import type { KindEntry } from '../packages/contracts/settlement.ts';
import { providerSchema, settlementShapes, shapeLimits } from '../packages/agency/provider.ts';
import { grainStoreSeed, grainStoreSetup } from '../packages/scenarios/grain-store.ts';
import { Journal, reduce, worldHash } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement } from '../packages/sim/settlement.ts';
import { currentEngine } from '../packages/sim/settlement-engine.ts';
import { loadProfile, profileOf } from '../packages/sim/settlement-profiles.ts';
import { narratorInstructions, residentTurnInstructions, worldRulingInstructions, worldTurnInstructions } from '../packages/sim/settlement-views.ts';
import * as r3views from '../packages/sim/settlement-r3/settlement-views.ts';

// Day-1 foundation for the rules '4' streams: the codex registers, behavior profiles, open seat ids and the new shapes.

const smokehouse: KindEntry = { id: 'kind:smokehouse', name: 'Smokehouse', renderFamily: 'workshop', cost: [{ resource: 'timber', amount: 3 }], labor: 4, seasons: 2,
  upkeep: [{ resource: 'timber', amount: 1 }], wear: .01, capacity: 10, holds: ['food'], inputs: [{ resource: 'food', amount: 2 }], outputs: [{ resource: 'food', amount: 2.5 }],
  relieves: ['food'], vulnerability: { fire: 1.5, flood: .5 }, createdBy: 'project:1:1', version: 1 };

test('a rules 4 world carries the codex registers, and the journal diffs, reduces and hashes them like any register', () => {
  const world = initialSettlement(grainStoreSeed, grainStoreSetup);
  assert.equal(world.settlement!.versions.rules, settlementVersions.rules);
  assert.deepEqual(Object.keys(world.codexResources!).sort(), [...stocks].sort());
  // Stream A (P3): the terrain's founding camp is the one kind at founding.
  assert.deepEqual(Object.keys(world.codexKinds!), ['camp']);
  const journal = new Journal(world, 1);
  const event = journal.emit({ category: 'ruling', title: 'Codex: new kind', detail: 'test' }, draft => { draft.codexKinds![smokehouse.id] = smokehouse; });
  assert.deepEqual(Object.keys(event.change), ['codexKinds']);
  assert.deepEqual(reduce(world, event).codexKinds, { ...world.codexKinds, [smokehouse.id]: smokehouse });
  assert.notEqual(worldHash(journal.world), worldHash(world));
  const revised = journal.emit({ category: 'ruling', title: 'Codex: correction', detail: 'test' }, draft => { draft.codexKinds![smokehouse.id].version = 2; });
  assert.equal(revised.change.codexKinds![smokehouse.id].version, 2);
  assert.equal(world.codexKinds![smokehouse.id], undefined, 'drafts never reach the world they came from');
});

test('instructions are data in the default behavior profile, verbatim, and a run records the profile it used', () => {
  const raw = JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default.json', import.meta.url), 'utf8'));
  const profile = behaviorProfileSchema.parse(raw);
  assert.deepEqual([profile.id, profile.version], ['default', '1']);
  // Moved, not rewritten: the strings are the ones rules '3' shipped with.
  assert.equal(profile.residentInstructions, r3views.residentTurnInstructions);
  assert.equal(profile.worldRulingInstructions, r3views.worldRulingInstructions);
  assert.equal(profile.worldTurnInstructions, r3views.worldTurnInstructions);
  assert.equal(profile.narratorInstructions, r3views.narratorInstructions);
  assert.deepEqual([residentTurnInstructions, worldRulingInstructions, worldTurnInstructions, narratorInstructions],
    [profile.residentInstructions, profile.worldRulingInstructions, profile.worldTurnInstructions, profile.narratorInstructions]);
  const world = initialSettlement('profile-1', { years: 4, hazard: 'calm', founders: defaultFounders });
  assert.deepEqual(world.settlement!.profile, { id: 'default', version: '1' });
  assert.equal(profileOf(world), loadProfile('default', '1'));
  assert.equal(currentEngine.instructions(world).resident, profile.residentInstructions);
  assert.throws(() => loadProfile('default', '99'), /not 99/);
  assert.throws(() => initialSettlement('profile-2', { years: 4, hazard: 'calm', founders: defaultFounders, profile: { id: 'missing', version: '1' } }), /No behavior profile missing/);
});

test('seat ids are open strings, founding still creates the four seats', () => {
  const world = initialSettlement('seats-1', { years: 4, hazard: 'calm', founders: defaultFounders });
  assert.deepEqual(Object.keys(world.settlement!.seats), ['seat-1', 'seat-2', 'seat-3', 'seat-4']);
  assert.equal(seatSchema.safeParse('seat-5').success, true);
  assert.equal(seatSchema.safeParse('seat-elders').success, true);
  assert.equal(seatSchema.safeParse('council').success, false);
  assert.equal(founderProfileSchema.safeParse({ ...defaultFounders[0], relationships: [{ seat: 'seat-9', score: 1 }] }).success, true);
});

test('the rule_compile shape is registered as a strict world-purpose settlement shape', () => {
  assert.ok(settlementShapes.includes('rule_compile'));
  const limits = shapeLimits('rule_compile');
  assert.equal(limits.input, 40_000);
  assert.equal(limits.output, limits.visible + limits.reasoning);
  assert.equal((providerSchema('rule_compile') as { additionalProperties?: boolean }).additionalProperties, false);
  assert.equal(ruleCompileSchema.safeParse({ who: 'every household', what: 'a tithe', amount: 'some', when: 'each harvest', breach: 'raised at the next review',
    effects: [{ kind: 'stock_move', from: 'h-ari', to: 'place:1:1', resource: 'food', amount: 1, place: null, skill: null }], note: '' }).success, true);
  assert.equal(ruleCompileSchema.safeParse({ who: 'x', what: 'y', amount: 'z', when: 'w', breach: 'b',
    effects: [{ kind: 'trust', from: null, to: null, resource: null, amount: 1, place: null, skill: null }], note: '' }).success, false, 'compiled effects never touch trust');
});
