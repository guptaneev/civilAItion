import assert from 'node:assert/strict';
import test from 'node:test';
import type { Scene } from '../packages/contracts/index.ts';
import { residentTurnSchema } from '../packages/contracts/settlement.ts';
import type { ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { scriptedTurn } from '../packages/bench/baselines.ts';
import type { BaselineName } from '../packages/bench/baselines.ts';
import { scriptedSettlementInput } from '../packages/scenarios/grain-store.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { baseline, runScene } from '../packages/sim/index.ts';
import { initialSettlement, prepareSettlement, settlementComplete } from '../packages/sim/settlement.ts';
import { residentView } from '../packages/sim/settlement-views.ts';
import { studyAgents } from './fixtures/settlement-study-agents.ts';

// The scripted residents against the real engine, with the study's fixture world as the referee.

/** Everything the engine says to a resident whose act it did not carry out as asked (facts and reports are left aside). */
const refusal = /not taken up|not recorded|includes you|already (agreed|refused)|needs changed terms|already on the table|reopened too often|no living recipient|cannot name|no living adult|close family|already (have|has) a partner|not started|no vacant seat|can wait until next year|no one to trade|left out|Left out|leaves some out|restates|amended \d+ times|already open|names no|no place|so nothing was done|opened \d+ times|do not hold|cannot teach|Name who/;
const played = new Map<string, { scenes: Scene[]; turns: ResidentTurn[]; acts: number; refused: string[]; refusedInitiatives: number; initiatives: number }>();
function play(name: BaselineName, seed: string, years: number, scenario = 'riverbank') {
  const key = [name, seed, years, scenario].join();
  const known = played.get(key);
  if (known) return known;
  const scenes: Scene[] = [baseline(initialSettlement(seed, { ...scenarios.find(item => item.id === scenario)!.setup, years }))], turns: ResidentTurn[] = [];
  let acts = 0, initiatives = 0;
  const refused: string[] = [];
  while (!settlementComplete(scenes.at(-1)!.state) && scenes.length <= years * 60) {
    const world = scenes.at(-1)!.state, plan = prepareSettlement(world, scenes.length);
    const input: SettlementInput = scriptedSettlementInput(world, scenes.length, studyAgents);
    if (plan.kind === 'round') for (const turn of plan.turns) {
      const value = scriptedTurn(name, world, turn, residentView(world, turn));
      assert.deepEqual(scriptedTurn(name, world, turn, residentView(world, turn)), value, 'the same call gives the same answer');
      const parsed = residentTurnSchema.safeParse(value);
      assert.ok(parsed.success, JSON.stringify(parsed.error?.issues) + JSON.stringify(value));
      turns.push(value);
      input.turns[turn.id] = { value, attempts: [], source: 'scripted' };
      initiatives += value.initiative ? 1 : 0;
      acts += value.replies.length + (value.initiative ? 1 : 0) + value.messages.length + (value.partner ? 1 : 0) + (value.names?.length ?? 0) + (value.labour ? 1 : 0) + (value.pledge ? 1 : 0) + value.replies.filter(reply => reply.pledge).length;
    }
    const scene = runScene(world, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene;
    for (const event of scene.events) if (event.title.startsWith('Feedback to ') && refusal.test(event.detail ?? '')) refused.push(event.detail!);
    scenes.push(scene);
  }
  const out = { scenes, turns, acts, refused, initiatives, refusedInitiatives: refused.filter(text => text.startsWith('Your initiative was not taken up')).length };
  played.set(key, out);
  return out;
}

for (const name of ['random-legal', 'greedy'] as const) test(name + ' plays to the end with valid turns, and the engine refuses few of its acts', t => {
  for (const seed of ['bench-a', 'bench-b']) {
    const run = play(name, seed, 20);
    assert.ok(settlementComplete(run.scenes.at(-1)!.state));
    const share = run.refused.length / run.acts;
    t.diagnostic(`${name} ${seed}: ${run.turns.length} turns, ${run.acts} acts, ${run.refused.length} refused or trimmed (${(share * 100).toFixed(1)}%), ${run.refusedInitiatives} of ${run.initiatives} initiatives not taken up`);
    if (process.env.BENCH_VERBOSE) console.log([...new Set(run.refused)].slice(0, 40).join('\n'));
    assert.ok(share < .1, 'most acts are legal');
    assert.ok(run.refusedInitiatives <= run.initiatives * .1, 'most initiatives are taken up');
  }
});
test('random-legal uses a wide range of verbs, different by seed', () => {
  const a = play('random-legal', 'bench-a', 20), b = play('random-legal', 'bench-b', 20);
  const verbs = new Set([...a.turns, ...b.turns].flatMap(turn => turn.initiative ? [turn.initiative.verb] : []));
  assert.ok(verbs.size >= 14, [...verbs].join());
  assert.notDeepEqual(a.turns.slice(0, 8), b.turns.slice(0, 8));
  assert.deepEqual(new Set([...a.turns, ...b.turns].flatMap(turn => turn.replies.map(reply => reply.kind))), new Set(['accept', 'decline', 'say', 'counter']));
});
test('greedy never pledges, gives nothing away in what it proposes, and claims land', () => {
  const { turns, scenes } = play('greedy', 'bench-a', 20);
  assert.ok(turns.every(turn => !turn.pledge && turn.replies.every(reply => !reply.pledge)));
  assert.ok(turns.every(turn => !turn.initiative?.offer));
  assert.ok(Object.values(scenes.at(-1)!.state.settlement!.zones).some(zone => zone.claimedBy.length));
});
