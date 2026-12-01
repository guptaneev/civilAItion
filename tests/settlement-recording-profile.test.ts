import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementSetup } from '../packages/contracts/settlement.ts';
import { playScripted, scripts } from '../packages/scenarios/grain-store.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { defaultProfileRef } from '../packages/sim/settlement-profiles.ts';
import { Store } from '../packages/store/index.ts';
import { exportSettlement, importSettlement } from '../packages/store/portable.ts';

// A recorded run replays with its own behavior profile, whatever the default is when it is imported. The curated river-bend
// century (profile v16, setup without a `profile`) failed to import once the default moved to v17: "Replay does not
// reproduce scene 0", because scene 0 was rebuilt from the setup, and a setup that names no profile was read as today's
// default. Exports now carry the profile the run was founded with, and an older export without one is matched against
// the archived default versions.

const older = { id: 'default', version: '16' };

function recordedRun() {
  assert.notEqual(defaultProfileRef.version, older.version, 'the default has moved past the recorded profile');
  // The run was founded on v16 (the default then); its stored setup, like every setup before this fix, names no profile.
  const { profile: _profile, ...stated } = { ...scenarios[0].setup, years: 2, script: 'quiet' as const, profile: older } satisfies SettlementSetup;
  const scenes = playScripted('rec-profile', { ...stated, profile: older }, scripts.quiet);
  assert.equal(scenes[0].state.settlement!.profile!.version, '16');
  const store = new Store(':memory:');
  const run = store.create({ label: 'Recorded on v16', mode: 'scripted', seed: 'rec-profile', variant: 'riverbank', policy: 'selective', rules: [], cap: 4000, engine: 'settlement-v1', settlement: stated } as Parameters<Store['create']>[0], scenes);
  return { store, run, scenes, stated };
}

test('an export carries the profile its run was founded with, and imports under a newer default', () => {
  const { store, run, scenes } = recordedRun();
  try {
    const document = exportSettlement(store, run.id);
    assert.deepEqual((document.run.settlement as SettlementSetup).profile, older);
    const fresh = new Store(':memory:');
    try {
      const imported = importSettlement(fresh, JSON.parse(JSON.stringify(document)));
      assert.equal(fresh.scene(imported.id, imported.head)!.hash, scenes.at(-1)!.hash);
      assert.deepEqual(imported.settlement!.profile, older);
    } finally { fresh.close(); }
  } finally { store.close(); }
});

test('an older export whose setup names no profile imports with the archived profile that reproduces its first scene', () => {
  const { store, run, scenes } = recordedRun();
  try {
    const document = JSON.parse(JSON.stringify(exportSettlement(store, run.id)));
    delete document.run.settlement.profile;
    const fresh = new Store(':memory:');
    try {
      const imported = importSettlement(fresh, document);
      assert.equal(fresh.scene(imported.id, imported.head)!.hash, scenes.at(-1)!.hash);
      assert.deepEqual(imported.settlement!.profile, older, 'the stored run names the profile that matched');
      // A tampered first scene still fails.
      const forged = JSON.parse(JSON.stringify(document));
      forged.scenes[0].hash = '0'.repeat(64);
      assert.throws(() => importSettlement(fresh, forged), /Replay does not reproduce scene 0/);
    } finally { fresh.close(); }
  } finally { store.close(); }
});
