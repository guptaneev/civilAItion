import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { behaviorProfileSchema, founderProfileSchema, ruleCompileSchema, seatSchema, settlementVersions, stocks, verbs } from '../packages/contracts/settlement.ts';
import type { KindEntry } from '../packages/contracts/settlement.ts';
import { providerSchema, settlementShapes, shapeLimits } from '../packages/agency/provider.ts';
import { grainStoreSeed, grainStoreSetup } from '../packages/scenarios/grain-store.ts';
import { Journal, reduce, worldHash } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement } from '../packages/sim/settlement.ts';
import { currentEngine } from '../packages/sim/settlement-engine.ts';
import { defaultProfileRef, loadProfile, profileOf, residentInstructionsFor } from '../packages/sim/settlement-profiles.ts';
import { exampleObjects } from './evals/settlement-lint.ts';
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

test('instructions are data in versioned behavior profiles: v1 archives the rules 3 text verbatim, the current one holds no example object, and a run records its profile', () => {
  // Version 1 is the rules '3' text, moved verbatim and archived for runs that recorded it.
  const v1 = loadProfile('default', '1');
  assert.equal(v1.residentInstructions, r3views.residentTurnInstructions);
  assert.equal(v1.worldRulingInstructions, r3views.worldRulingInstructions);
  assert.equal(v1.worldTurnInstructions, r3views.worldTurnInstructions);
  assert.equal(v1.narratorInstructions, r3views.narratorInstructions);
  // The current file is the version new runs record, and it carries no example object anywhere.
  const raw = JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default.json', import.meta.url), 'utf8'));
  const profile = behaviorProfileSchema.parse(raw);
  assert.deepEqual([profile.id, profile.version], [defaultProfileRef.id, defaultProfileRef.version]);
  assert.notEqual(profile.version, '1');
  const texts = [profile.residentInstructions, profile.worldRulingInstructions, profile.worldTurnInstructions, profile.narratorInstructions, profile.compilerInstructions, ...Object.values(profile.traitDescriptions)];
  assert.deepEqual(texts.flatMap(text => exampleObjects(text, verbs)), []);
  // The views module serves the current profile's text, and a run's calls use the profile it recorded.
  assert.deepEqual([residentTurnInstructions, worldRulingInstructions, worldTurnInstructions, narratorInstructions],
    [profile.residentInstructions, profile.worldRulingInstructions, profile.worldTurnInstructions, profile.narratorInstructions]);
  const world = initialSettlement('profile-1', { years: 4, hazard: 'calm', founders: defaultFounders });
  assert.deepEqual(world.settlement!.profile, defaultProfileRef);
  assert.equal(profileOf(world), loadProfile(defaultProfileRef.id, defaultProfileRef.version));
  assert.equal(currentEngine.instructions(world).resident, residentInstructionsFor(world, profile));
  assert.ok(!currentEngine.instructions(world).resident.includes('{seats}'), 'the seat count is filled from live state');
  // Every archived version still loads at its own number (old runs replay with the text they recorded).
  for (const file of readdirSync(new URL('../packages/scenarios/profiles/', import.meta.url)).filter(name => /^default@\d+\.json$/.test(name))) {
    const version = file.slice('default@'.length, -'.json'.length);
    assert.equal(loadProfile('default', version).version, version);
  }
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
