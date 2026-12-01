import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { settlementVersions } from '../packages/contracts/settlement.ts';
import { Provider } from '../packages/agency/provider.ts';
import { grainStoreFoundersR3, grainStoreSeed, grainStoreSeedR3, grainStoreSetup, grainStoreSetupR3, playScripted } from '../packages/scenarios/grain-store.ts';
import { defaultProfileRef } from '../packages/sim/settlement-profiles.ts';
import { digest } from '../packages/scenarios/index.ts';
import { compareReplays } from '../packages/sim/index.ts';
import { currentEngine, engineFor, engineForRules } from '../packages/sim/settlement-engine.ts';
import { importSettlement } from '../packages/store/portable.ts';
import { Store } from '../packages/store/index.ts';
import { Simulation } from '../apps/server/simulation.ts';

// Recorded with the rules '3' engine at the settlement-v4 freeze (the frozen copy in packages/sim/settlement-r3/).
// The file must never be regenerated: it is the evidence that rules '3' saves still replay after the engine moves on.
type Manifest = { run: { seed: string; settlement: Parameters<typeof playScripted>[1] }; scenes: { hash: string; journalHash: string }[] };
const saved = JSON.parse(readFileSync(new URL('./fixtures/settlement-r3-saves.json', import.meta.url), 'utf8')) as { rules: string; grainStore: Manifest; study: Manifest };
const recordedHeads = {
  grainStore: 'f3b1fdf807c6c6699719f1980fa3719b08c450990bf0c1fb2f72931fa9474ab1',
  study: '7315814c5fdc3d41881d1436016e8507699dddb8c5a482b229a3651cfc4c329e',
};

test('rules 3 settlement saves recorded at the freeze still import, verify and replay through the frozen engine', () => {
  assert.equal(saved.rules, '3');
  assert.notEqual(settlementVersions.rules, '3', 'the live engine has moved on from rules 3');
  const store = new Store(':memory:');
  const simulation = new Simulation(store, new Provider(store), Date.now, false);
  for (const key of ['grainStore', 'study'] as const) {
    assert.equal(saved[key].scenes.at(-1)!.hash, recordedHeads[key]);
    // importSettlement replays every scene from the recorded inputs and checks each hash and journal.
    const run = importSettlement(store, saved[key], { mode: 'scripted' });
    const head = store.scene(run.id, run.head)!;
    assert.equal(head.hash, recordedHeads[key], key);
    assert.equal(head.state.settlement!.versions.rules, '3');
    assert.equal(engineFor(head.state).rules, '3');
    const replay = simulation.replay(run.id);
    assert.equal(replay.valid, true, key);
    assert.equal(replay.scenes.at(-1)!.actual, recordedHeads[key]);
  }
  store.close();
});

test('the frozen rules 3 engine still plays the grain-store scenario to the recorded hashes', () => {
  // The recording's founders, kept apart from the current scenario's (whose Ari no longer values an object).
  assert.deepEqual(saved.grainStore.run.settlement.founders, grainStoreFoundersR3);
  const scenes = playScripted(grainStoreSeedR3, grainStoreSetupR3, undefined, 4000, '3');
  assert.deepEqual(scenes.map(scene => scene.hash), saved.grainStore.scenes.map(scene => scene.hash));
  assert.deepEqual(scenes.map(scene => digest(scene.events)), saved.grainStore.scenes.map(scene => scene.journalHash));
  assert.equal(compareReplays(scenes).valid, true);
});

// Rules '4' differs from rules '3' on purpose (yearly reviews, profile v2+, G5 rounds, the codex economy), so there is no
// equivalence to check. What must hold instead: a new run records the rules and profile it used, and the live engine
// running in the same process never disturbs a rules '3' replay (no shared state leaks between the engines).
test('new runs record the current rules and profile, and never disturb a rules 3 replay in the same process', () => {
  const live = playScripted(grainStoreSeed, grainStoreSetup);
  const head = live.at(-1)!.state;
  assert.equal(head.settlement!.versions.rules, currentEngine.rules);
  assert.deepEqual(head.settlement!.versions, settlementVersions);
  assert.deepEqual(head.settlement!.profile, defaultProfileRef);
  assert.equal(engineFor(head).rules, currentEngine.rules);
  assert.equal(compareReplays(live).valid, true);
  const r3 = playScripted(grainStoreSeedR3, grainStoreSetupR3, undefined, 4000, '3');
  assert.deepEqual(r3.map(scene => scene.hash), saved.grainStore.scenes.map(scene => scene.hash));
  assert.deepEqual(r3.map(scene => digest(scene.events)), saved.grainStore.scenes.map(scene => scene.journalHash));
  assert.equal(r3.at(-1)!.state.settlement!.versions.rules, '3');
  assert.throws(() => engineForRules('2'), /No settlement engine for rules 2/);
});
