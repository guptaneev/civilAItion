import assert from 'node:assert/strict';
import test from 'node:test';
import type { Scene } from '../packages/contracts/index.ts';
import { residentTurnSchema } from '../packages/contracts/settlement.ts';
import type { ResidentTurn } from '../packages/contracts/settlement.ts';
import { scriptedTurn } from '../packages/bench/baselines.ts';
import type { BaselineName } from '../packages/bench/baselines.ts';
import { actsOf, feedbackKind } from '../packages/bench/metrics.ts';
import { prepareSettlement } from '../packages/sim/settlement.ts';
import { residentView } from '../packages/sim/settlement-views.ts';
import { offlineSetup, playOffline } from './fixtures/bench-offline.ts';

// The scripted residents against the real engine, with the study's fixture world as the referee.

type Played = { scenes: Scene[]; turns: ResidentTurn[]; acts: number; refused: string[]; trimmed: string[]; initiatives: number };
const played = new Map<string, Played>();
function play(name: BaselineName, seed: string, years: number): Played {
  const key = [name, seed, years].join(), known = played.get(key);
  if (known) return known;
  const turns: ResidentTurn[] = [];
  const scenes = playOffline(seed, offlineSetup(name, years), turn => {
    const parsed = residentTurnSchema.safeParse(turn);
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
    turns.push(turn);
  });
  const told = scenes.flatMap(scene => scene.events).filter(event => event.title.startsWith('Feedback to ')).map(event => event.detail ?? '');
  const out = { scenes, turns, acts: turns.reduce((sum, turn) => sum + actsOf(turn), 0), refused: told.filter(text => feedbackKind(text) === 'refused'), trimmed: told.filter(text => feedbackKind(text) === 'trimmed'), initiatives: turns.filter(turn => turn.initiative).length };
  played.set(key, out);
  return out;
}

for (const name of ['random-legal', 'greedy'] as const) test(name + ' plays to the end with valid turns, and the engine refuses few of its acts', t => {
  for (const seed of ['bench-a', 'bench-b']) {
    const run = play(name, seed, 20), notTaken = run.refused.filter(text => text.startsWith('Your initiative was not taken up')).length;
    t.diagnostic(`${name} ${seed}: ${run.turns.length} turns, ${run.acts} acts, ${run.refused.length} refused (${(run.refused.length / run.acts * 100).toFixed(1)}%), ${run.trimmed.length} trimmed, ${notTaken} of ${run.initiatives} initiatives not taken up`);
    assert.ok(run.turns.length > 100 && run.acts > run.turns.length);
    // A script whose acts are mostly refused would measure the engine's refusals, not a resident without a mind.
    assert.ok(run.refused.length < run.acts * .05, [...new Set(run.refused)].slice(0, 10).join('\n'));
    assert.ok(notTaken < run.initiatives * .05);
  }
});
test('a scripted turn is a pure function of the world, the turn and the view', () => {
  for (const name of ['random-legal', 'greedy'] as const) {
    const { scenes } = play(name, 'bench-a', 20), index = scenes.findIndex((scene, at) => at > 20 && prepareSettlement(scene.state, at + 1).kind === 'round');
    const world = scenes[index].state, before = JSON.stringify(world), plan = prepareSettlement(world, index + 1);
    assert.ok(plan.turns.length);
    for (const turn of plan.turns) assert.deepEqual(scriptedTurn(name, world, turn, residentView(world, turn)), scriptedTurn(name, structuredClone(world), structuredClone(turn), residentView(world, turn)));
    assert.equal(JSON.stringify(world), before);
  }
  assert.throws(() => scriptedTurn('clever' as BaselineName, {} as never, {} as never, {} as never), /no scripted resident/);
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
