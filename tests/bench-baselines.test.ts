import assert from 'node:assert/strict';
import test from 'node:test';
import type { Scene } from '../packages/contracts/index.ts';
import { residentTurnSchema } from '../packages/contracts/settlement.ts';
import type { ResidentTurn } from '../packages/contracts/settlement.ts';
import { scriptedTurn } from '../packages/bench/baselines.ts';
import type { BaselineName } from '../packages/bench/baselines.ts';
import { countActs } from '../packages/bench/measures-v2.ts';
import { actsOf, feedbackKind } from '../packages/bench/metrics.ts';
import { prepareSettlement } from '../packages/sim/settlement.ts';
import { residentView } from '../packages/sim/settlement-views.ts';
import { offlineSetup, playOffline } from './fixtures/bench-offline.ts';

// The scripted residents against the real engine, with the study's fixture world as the referee.

type Played = { scenes: Scene[]; turns: ResidentTurn[]; acts: number; refused: string[]; trimmed: string[]; initiatives: number };
const played = new Map<string, Played>();
function play(name: BaselineName, seed: string, years: number, scenario = 'riverbank'): Played {
  const key = [name, seed, years, scenario].join(), known = played.get(key);
  if (known) return known;
  const turns: ResidentTurn[] = [];
  const scenes = playOffline(seed, offlineSetup(name, years, scenario), turn => {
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
const added = ['cooperator', 'busy'] as const, places = ['riverbank', 'divided-founders', 'terraced-bank'];
for (const name of added) test(name + ' plays every scenario with valid turns that the engine takes up, the same way each time', t => {
  for (const scenario of places) {
    const run = play(name, 'bench-c', 12, scenario);
    t.diagnostic(`${name} ${scenario}: ${run.turns.length} turns, ${run.acts} acts, ${run.refused.length} refused, ${run.trimmed.length} trimmed`);
    assert.ok(run.turns.length > 60 && run.initiatives > 0);
    assert.ok(run.refused.length < run.acts * .05, [...new Set(run.refused)].slice(0, 10).join('\n'));
    const world = run.scenes[30].state, plan = prepareSettlement(world, 31), before = JSON.stringify(world);
    for (const turn of plan.kind === 'round' ? plan.turns : []) assert.deepEqual(scriptedTurn(name, world, turn, residentView(world, turn)), scriptedTurn(name, structuredClone(world), structuredClone(turn), residentView(world, turn)));
    assert.equal(JSON.stringify(world), before);
  }
  const again: ResidentTurn[] = [];
  playOffline('bench-c', offlineSetup(name, 12, places[0]), turn => again.push(turn));
  assert.deepEqual(again, play(name, 'bench-c', 12, places[0]).turns);
});
test('the cooperator puts shared things to others: places for everyone, one duty for all, even trades', () => {
  const turns = places.flatMap(scenario => play('cooperator', 'bench-c', 12, scenario).turns), proposed = turns.flatMap(turn => turn.initiative ? [turn.initiative] : []);
  assert.deepEqual([...new Set(proposed.map(terms => terms.verb))].filter(verb => !['build', 'repair', 'form_agreement', 'open_trade'].includes(verb)), []);
  for (const terms of proposed) {
    assert.ok(terms.people.length > 1);
    if (terms.verb === 'build') assert.ok(terms.owners!.length > 1 && terms.rule?.who === 'everyone');
    if (terms.verb === 'form_agreement') assert.match(terms.wording!, /every household/i);
    if (terms.verb === 'open_trade') assert.equal(terms.offer!.share, terms.want!.share);
  }
  // It pledges only stocks, and only to work it backs.
  assert.ok(turns.every(turn => turn.replies.every(reply => !reply.pledge || reply.kind === 'accept') && [turn.pledge, ...turn.replies.map(reply => reply.pledge)].every(pledge => !pledge || pledge.hands === 0 && pledge.stocks.length > 0)));
});
test('busy takes the cooperator\'s number and kinds of acts, on other terms', () => {
  let compared = 0, differ = 0;
  for (const { state, number } of play('cooperator', 'bench-c', 12, 'riverbank').scenes) {
    const plan = prepareSettlement(state, number + 1);
    if (plan.kind !== 'round') continue;
    for (const turn of plan.turns) {
      const view = residentView(state, turn), busy = scriptedTurn('busy', state, turn, view), calm = scriptedTurn('cooperator', state, turn, view);
      assert.equal(busy.replies.length, calm.replies.length);
      assert.deepEqual([busy.labour, !!busy.handover, !!busy.formation, busy.names?.length], [calm.labour, !!calm.handover, !!calm.formation, calm.names?.length]);
      if (busy.initiative && calm.initiative && busy.initiative.verb === calm.initiative.verb) { compared++; if (JSON.stringify(busy.initiative) !== JSON.stringify(calm.initiative)) differ++; }
    }
  }
  assert.ok(compared > 10 && differ > compared * .9, compared + ' ' + differ);
});
test('offline, busy is about as active as the cooperator', t => {
  // A loose bound on a made-up referee: the rule's 20% is checked on the real recordings (measures-v2.ts busy).
  const rate = (name: BaselineName) => places.reduce((sum, scenario) => { const acts = countActs(); for (const scene of play(name, 'bench-c', 12, scenario).scenes) acts.scene(scene); return sum + acts.finish().perYear / places.length; }, 0);
  const cooperator = rate('cooperator'), busy = rate('busy');
  t.diagnostic(`accepted acts a year: cooperator ${cooperator.toFixed(1)}, busy ${busy.toFixed(1)}`);
  assert.ok(busy > cooperator / 2 && busy < cooperator * 2, cooperator + ' ' + busy);
});
