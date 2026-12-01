import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareReplays } from '../packages/sim/index.ts';
import { feedbackLines, fuzzRun, unresolved } from './fixtures/settlement-fuzz-agents.ts';

// Wave 16: the fuzz of tests/settlement-w16-ids.test.ts on profile v17, the profile of the curated runs that crashed
// (divided founders 2 resumes on it). A file of its own so it runs beside the v18 fuzz.

test('fuzz (v17, 60 years): an older run carries the careless ids as it always did, and the crash guards keep it going', () => {
  const scenes = fuzzRun('w16-fuzz-v17b', 'riverbank', 60, { id: 'default', version: '17' });
  const world = scenes.at(-1)!.state;
  assert.equal(world.settlement!.clock.year, 60);
  const found = unresolved(world);
  // The live crash path, reproduced: claim threads on raw terms, and projects built by people who do not exist.
  assert.ok(found.claims > 0 && found.projects > 0, JSON.stringify(found));
  assert.equal(feedbackLines(scenes, /^Left out of your terms: /), 0, 'v17 behaviour is unchanged (no v18 facts)');
  assert.equal(compareReplays(scenes).valid, true);
});
