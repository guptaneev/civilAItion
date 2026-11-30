import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { liveCallCost, readable, runSettlementStudy } from './evals/settlement-study.ts';

// The century test: a fake provider whose residents behave like the phase 3 live runs (chatty, repetitive, at about
// $0.0044 a call) plays 100 years through the real server, governor and study runner. It takes a few minutes, so it
// lives in its own file and runs alongside the rest of the suite.

test('a 100-year live-like fake run stays inside its envelopes without pausing, in the target call band', async () => {
  // A century of full-state scenes is too large to hold in memory: the run uses a throwaway database file.
  const root = mkdtempSync(join(tmpdir(), 'civil-century-'));
  const result = await runSettlementStudy({ seeds: ['century'], years: 100, maxDollars: 20, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: false,
    agents: 'chatty', verify: false, database: join(root, 'century.sqlite') }).finally(() => rmSync(root, { recursive: true, force: true }));
  const run = result.runs[0];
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

