import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { liveCallCost, readable, runSettlementStudy } from './evals/settlement-study.ts';

// The century test: a fake provider whose residents behave like the phase 3 live runs (chatty, repetitive, at about
// $0.0044 a call) plays 100 years through the real server, governor and study runner. It takes a few minutes, so it
// lives in its own file and runs alongside the rest of the suite.

test('a 100-year live-like fake run stays inside its envelopes without pausing, in the target call band', async () => {
  // The run uses a throwaway database file. Wave 7: the century is verified by streamed replay and the gates read a
  // streamed history, all under the test runner's default heap, and its scenes are stored as keyframes plus patches.
  const root = mkdtempSync(join(tmpdir(), 'civil-century-'));
  const database = join(root, 'century.sqlite');
  let bytes = 0;
  // Wave 15 (profile v17) keeps more people alive (this run: 12 to 42 living at year 100 on v17, 12 to 20 on v16), and
  // resident calls grow with them (34.7 a year, $15.74 projected, still inside every era envelope and the $16 projection;
  // see tests/settlement-w15-people.test.ts). The 15 to 25 call band was set for v16's population, so this test, which
  // checks the governor, the envelopes and the call band, runs on v16; pacing itself did not change in wave 15.
  const result = await runSettlementStudy({ seeds: ['century'], years: 100, maxDollars: 20, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: false,
    agents: 'chatty', database, profile: '16' }).finally(() => {
    bytes = ['', '-wal'].reduce((sum, suffix) => sum + (existsSync(database + suffix) ? statSync(database + suffix).size : 0), 0);
    rmSync(root, { recursive: true, force: true });
  });
  const run = result.runs[0];
  assert.equal(run.verified, true, 'the century replays exactly');
  console.log('century database: ' + (bytes / 1e6).toFixed(1) + ' MB, verify ' + run.verifySeconds + ' s, heap ' + (process.memoryUsage().heapUsed / 1e6).toFixed(0) + ' MB');
  assert.ok(bytes < 120e6, 'a century stores in well under the 1.1 GB of whole-state scenes: ' + bytes + ' bytes');
  assert.equal(run.complete, true, 'reached the horizon: ' + run.paused);
  assert.equal(run.years, 100);
  assert.deepEqual(run.resumed, {});
  assert.ok(Math.abs(run.blendedPerCall - .0044) < .0002, 'the fake charges the live average per call: ' + run.blendedPerCall);
  for (const envelope of run.envelopes) assert.ok(envelope.within, 'era ' + envelope.era + ' stayed within its envelope: ' + JSON.stringify(envelope));
  assert.equal(run.envelopes.length, 4);
  assert.ok(run.pools.headroom === 0, 'nothing came from the overshoot headroom');
  assert.ok(run.spend <= 18, 'within the $18 allocation: $' + run.spend);
  assert.ok(run.residentCallsPerYear >= 15 && run.residentCallsPerYear <= 25, 'resident calls a year: ' + run.residentCallsPerYear);
  assert.equal(run.projectedAt, liveCallCost);
  assert.ok(run.projectedCenturyAtLiveRate <= 16, 'projected century at $0.0044 a call: $' + run.projectedCenturyAtLiveRate);
  console.log(readable(result));
  assert.ok(run.governor && run.governor.seasons > 100, 'the governor paced the run');
  assert.equal(result.gates.callRate.pass, true);
  assert.match(readable(result), /governor: allowance/);
  const useful = result.triggerUsefulness.thread;
  assert.ok(useful.wakes > 0 && useful.useful < .9, 'thread wakes are no longer scored as almost always useful: ' + useful.useful);
});

