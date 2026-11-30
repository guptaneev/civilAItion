import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { EmergentSetup, Scene } from '../packages/contracts/index.ts';
import { Provider } from '../packages/agency/provider.ts';
import { compareReplays } from '../packages/sim/index.ts';
import { Store } from '../packages/store/index.ts';
import { Simulation } from '../apps/server/simulation.ts';

// Recorded from commit 2d4fe74 (before settlement-v1). The file must never be regenerated:
// it is the evidence that a legacy `society: 'v3'` founders save still replays under new code.
const saved = JSON.parse(readFileSync(new URL('./fixtures/founders-v3-save.json', import.meta.url), 'utf8')) as { setup: EmergentSetup; scenes: Scene[] };
const recordedHead = '68269ed6517902508469020acee7f93d9bde73f4c8c694b7e2a11f9f6fdd9f84';

test('a legacy society v3 founders save recorded before settlement-v1 still verifies its replay', () => {
  assert.equal(saved.setup.chronicle?.society, 'v3');
  assert.equal(saved.scenes.at(-1)!.hash, recordedHead);
  assert.equal(compareReplays(saved.scenes).valid, true);
  const store = new Store(':memory:');
  const simulation = new Simulation(store, new Provider(store), Date.now, false);
  const run = store.create({ label: 'Legacy founders', mode: 'live', seed: 'river-042', variant: 'riverbank', policy: 'selective', rules: [], cap: 40,
    engine: 'emergent-v1', setup: saved.setup }, saved.scenes);
  const replay = simulation.replay(run.id);
  assert.equal(replay.valid, true);
  assert.equal(replay.scenes.at(-1)!.actual, recordedHead);
  store.close();
});
