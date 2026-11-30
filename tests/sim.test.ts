import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { resolveTrial, trialFor, validateRule } from '../packages/adjudication/index.ts';
import { actorView } from '../packages/agency/view.ts';
import type { Resident, SceneInput, World } from '../packages/contracts/index.ts';
import { initialWorld } from '../packages/scenarios/index.ts';
import { openRecording } from '../packages/scenarios/recording.ts';
import { decision, fixtureRuling, operation, scriptedScene, study } from '../packages/scenarios/scripted.ts';
import { baseline, compareReplays, metrics, planIntervention, prepareScene, runScene } from '../packages/sim/index.ts';
import { reduce, worldHash } from '../packages/sim/journal.ts';
import { findRoute, routePoint } from '../packages/sim/navigation.ts';

const settlement = (seed = 'river-042') => initialWorld(seed);
const give = (world: World, scene: number, choices: Partial<Record<Resident, ReturnType<typeof decision>>>, rulings: SceneInput['rulings'] = {}) => {
  const { turns } = prepareScene(world, scene);
  return runScene(world, scene, { routines: false, rulings, decisions: turns.map(turn => ({
    ...turn, result: { envelope: choices[turn.actor] ?? decision('Wait.'), attempts: [] },
  })) });
};
test('recorder reproduces the full agreed project and rejected transfer through the one reducer', () => {
  const scenes = openRecording();
  assert.equal(compareReplays(scenes).valid, true);
  for (const [index, scene] of scenes.slice(1).entries()) {
    assert.equal(worldHash(scene.events.reduce(reduce, scenes[index].state)), scene.hash);
  }
  const state = scenes[12].state;
  const first = Object.values(state.messages).find(message => message.sender === 'ari')!;
  const reply = Object.values(state.messages).find(message => message.replyTo === first.id)!;
  assert.deepEqual(Object.keys(first.delivery), ['bryn']);
  assert.equal(first.read.bryn, 1);
  assert.equal(reply.delivery.ari, 2);
  assert.equal(actorView(state, 'cato').messages.some(message => message.id === first.id), false);
  const agreement = Object.values(state.agreements)[0];
  assert.equal(agreement.state, 'fulfilled');
  assert.equal(agreement.evidence, scenes[10].events.find(event => event.title === 'Completed reed canopy')?.id);
  assert.equal(Object.values(state.receipts).some(receipt => receipt.actor === 'cato' && receipt.state === 'failed'), true);
  assert.equal(state.actors.bryn.recipes.includes(agreement.target), true);
});
test('independent first views and equivalent actors do not share private observations', () => {
  const world = settlement();
  assert.deepEqual(Object.values(world.actors).map(actor => actor.priorities), [[], [], [], []]);
  const { journal, turns } = prepareScene(world, 1);
  assert.equal(turns.length, 4);
  for (const actor of Object.values(world.actors)) {
    const view = actorView(journal.world, actor.id);
    assert.equal(view.mandate, 'Build a civilization.');
    assert.equal(view.messages.length, 0);
    assert.ok(view.observations.every(fact => fact.source === actor.site));
  }
  assert.equal(initialWorld('x', 'terraced').lots['grove:wood'].owner, 'dara');
});
test('rejects cycles and private references while failed turns preserve unread mail', () => {
  let world = give(settlement(), 1, { ari: decision('Send.', [operation('m', 'communicate', 'inbox', { to: ['bryn'], text: 'Private note.' })]) }).scene.state;
  const message = Object.values(world.messages)[0];
  world = give(world, 2, { bryn: decision('Invalid cycle.', [operation('a', 'move', 'cache', { dependsOn: [{ id: 'a', state: 'completed' }] })]) }).scene.state;
  assert.equal(world.messages[message.id].delivery.bryn, 1);
  assert.equal(world.messages[message.id].read.bryn, undefined);
  assert.equal(world.opportunities[0].state, 'failed');
  const illicit = give(settlement(), 1, { cato: decision('Use a hidden ID.', [], { references: [message.id] }) }).scene.state;
  assert.equal(Object.values(illicit.decisions).some(plan => plan.actor === 'cato'), false);
});
test('unauthorized reply fails while group messages count one authored and two deliveries', () => {
  const first = give(settlement(), 1, { ari: decision('Send to two.', [operation('m', 'communicate', 'inbox', { to: ['bryn', 'dara'], text: 'Only the two of you.' })]) }).scene.state;
  const message = Object.values(first.messages)[0];
  const second = give(first, 2, { bryn: decision('Reply to unauthorized audience.', [
    operation('r', 'communicate', 'inbox', { replyTo: message.id, to: ['ari', 'cato'], text: 'Unauthorized reply.' }),
  ]) }).scene.state;
  assert.equal(metrics(second).authored, 1);
  assert.equal(metrics(second).delivered, 2);
  assert.equal(Object.values(second.receipts).find(receipt => receipt.operation.id === 'r')?.state, 'failed');
});
test('inventory lots cannot be overdrawn by a simultaneous cohort', () => {
  const world = settlement();
  world.actors.bryn.site = 'cache'; world.actors.bryn.slot = 1;
  world.lots['cache:food'].quantity = 8;
  const grab = decision('Gather.', [operation('g', 'transfer', 'cache:food', { destination: 'hands', quantity: 8, material: 'food' })]);
  const result = give(world, 1, { ari: grab, bryn: grab }).scene.state;
  assert.equal(result.lots['cache:food'].quantity, 0);
  assert.deepEqual(Object.values(result.receipts).map(record => record.state).sort(), ['completed', 'failed']);
});
test('running a project reserves inputs, and cancellation restores the same lots and owners', () => {
  const world = settlement();
  world.lots['cache:wood'] = { ...world.lots['grove:wood'], id: 'cache:wood', site: 'cache', quantity: 2 };
  world.lots['cache:reeds'] = { ...world.lots['bank:reeds'], id: 'cache:reeds', site: 'cache', quantity: 3 };
  const canceled = give(world, 1, { ari: decision('Cancel after committing.', [
    operation('work', 'work', 'cache', { kind: 'reed_cover' }),
    operation('remove', 'remove', 'project:s1:decision:ari:work'),
  ]) }).scene.state;
  assert.deepEqual(canceled.lots, world.lots);
  assert.equal(canceled.totals.labor, 0);
  assert.equal(Object.values(canceled.projects)[0].stage, 'removed');
});
test('trial bounds, reviewed rules, and normalized precedent', () => {
  const world = settlement(), left = trialFor(world, 'bank', { reeds: 2, clay: 1 }), right = trialFor(world, 'bank', { clay: 1, reeds: 2 });
  assert.equal(left.key, right.key);
  assert.notEqual(left.key, trialFor(world, 'ridge', { reeds: 2, clay: 1 }).key);
  const ruling = fixtureRuling(left);
  const precedent = resolveTrial(world, left, ruling)!;
  assert.equal(resolveTrial(world, left, { ...ruling, ruling: { ...ruling.ruling!, lower: 3, upper: 1 } }), null);
  world.precedents[left.key] = precedent;
  assert.deepEqual(resolveTrial(world, right), precedent);
  assert.throws(() => validateRule({ mechanism: 'wattle_trial', minimumReeds: 2, permeabilityReduction: 3, explanation: 'Out of known bounds.' }));
  const rule = validateRule({ mechanism: 'wattle_trial', minimumReeds: 2, permeabilityReduction: 2, explanation: 'Fixture-supported effect.' });
  const reviewed = initialWorld('rules', 'riverbank', 'rules-only', [rule]);
  assert.equal(resolveTrial(reviewed, trialFor(reviewed, 'bank', { reeds: 2, clay: 1 }))?.source, 'reviewed');
  assert.equal(Object.keys(study('river-042', 'rules-only').at(-1)!.state.precedents).length, 0);
});
test('navigation respects path blockers and route interpolation retains bends', () => {
  const world = settlement();
  world.blocked = ['workyard'];
  const path = findRoute(world, 'cache', 'clay')!;
  assert.ok(path.points.length > 3);
  assert.equal(findRoute(world, 'cache', 'workyard'), null);
  assert.deepEqual(routePoint(path.points, 0), world.sites.cache.point);
  assert.deepEqual(routePoint(path.points, 1), world.sites.clay.point);
});
test('property: varied seeds and horizons keep time, positions, and material ledger consistent', () => {
  fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 35 }), fc.constantFrom('riverbank', 'terraced', 'continuity'), fc.integer({ min: 1, max: 28 }), (seed, variant, count) => {
    let world = initialWorld(seed, variant);
    for (let scene = 1; scene <= count && world.minute < world.horizon; scene++) {
      const next = scriptedScene(world, scene).state;
      assert.ok(next.minute >= world.minute);
      assert.deepEqual(metrics(next).balances, next.totals.initial);
      assert.equal(Object.keys(next.actors).length, 4);
      assert.ok(Object.values(next.lots).every(lot => lot.quantity >= 0));
      for (const place of Object.values(next.sites)) {
        const slots = Object.values(next.actors).flatMap(actor => [...(actor.site === place.id ? [actor.slot] : []), ...(actor.route?.to === place.id ? [actor.route.slot] : [])]);
        slots.push(...Object.values(next.projects).filter(project => project.site === place.id && ['working', 'completed'].includes(project.stage)).map(project => project.slot));
        assert.equal(slots.length, new Set(slots).size);
        assert.ok(slots.every(slot => slot < place.capacity));
      }
      world = next;
    }
  }), { numRuns: 22 });
});

test('a resident composes and builds a bounded cover without a referee and materials reconcile', () => {
  const world = initialWorld('composite-fixture', 'riverbank', 'rules-only');
  world.actors.ari.carrying.wood = 1;
  world.actors.ari.carrying.clay = 2;
  world.lots['grove:wood'].quantity--;
  world.lots['clay:clay'].quantity -= 2;
  const result = give(world, 1, { ari: decision('Use the available clay on a wood frame.', [
    operation('cover', 'work', 'cache', { kind: 'composite_cover', material: 'clay', quantity: 2, text: 'Clay drip guard' }),
  ]) });
  assert.equal(result.trials.size, 0);
  assert.equal(Object.values(result.scene.state.projects)[0].stage, 'working');
  const completed = give(result.scene.state, 2, {}).scene.state;
  const project = Object.values(completed.projects)[0];
  assert.equal(project.stage, 'completed');
  assert.equal(project.effect, 2);
  assert.equal(project.ruling, null);
  assert.equal(completed.totals.labor, 34);
  assert.deepEqual(metrics(completed).balances, world.totals.initial);
});

test('a shared stock agreement survives multiple withdrawals and enforces consent and a per-resident limit', () => {
  const world = initialWorld('share-fixture', 'terraced');
  world.actors.ari.site = 'grove';
  world.actors.dara.site = 'grove';
  world.actors.dara.slot = 1;
  const offer = give(world, 1, {
    dara: decision('Share the wood I own.', [
      operation('share', 'commit', 'grove:wood', { kind: 'share', quantity: 3, to: ['ari'], text: 'Shared grove reserves' }),
      operation('note', 'communicate', 'inbox', { to: ['ari'], text: 'You can review the agreement.' }),
    ]),
    ari: decision('Appeal to the current stock permissions.', [
      operation('take', 'transfer', 'grove:wood', { destination: 'hands', material: 'wood', quantity: 1 }),
    ]),
  }).scene.state;
  const agreed = Object.values(offer.agreements)[0];
  assert.equal(agreed.state, 'proposed');
  assert.equal(offer.actors.ari.carrying.wood, undefined);
  const accepted = give(offer, 2, { ari: decision('Consent and withdraw within the terms.', [
    operation('accept', 'commit', agreed.id, { kind: 'accept' }),
    operation('take1', 'transfer', 'grove:wood', { destination: 'hands', material: 'wood', quantity: 2 }),
    operation('take2', 'transfer', 'grove:wood', { destination: 'hands', material: 'wood', quantity: 1 }),
    operation('limit', 'transfer', 'grove:wood', { destination: 'hands', material: 'wood', quantity: 1 }),
  ]) }).scene.state;
  assert.equal(accepted.actors.ari.carrying.wood, 3);
  assert.equal(accepted.agreements[agreed.id].state, 'active');
  assert.equal(accepted.agreements[agreed.id].shared?.withdrawn.ari, 3);
  assert.equal(accepted.lots['grove:wood'].quantity, world.lots['grove:wood'].quantity - 3);
  assert.deepEqual(metrics(accepted).balances, world.totals.initial);
});

test('an agreed exchange leaves both inventories intact when insufficient, then settles atomically', () => {
  const world = settlement('exchange-fixture');
  world.actors.bryn.site = 'cache';
  world.actors.bryn.slot = 1;
  const offered = give(world, 1, { ari: decision('Offer food for water.', [
    operation('exchange', 'commit', 'exchange', { kind: 'offer_exchange', material: 'food', destination: 'water', quantity: 3, to: ['bryn'], text: 'Three food for three water' }),
    operation('notify', 'communicate', 'inbox', { to: ['bryn'], text: 'Check the exchange terms.' }),
  ]) }).scene.state;
  const id = Object.values(offered.agreements)[0].id;
  const accept = decision('Accept and try settlement.', [operation('accept', 'commit', id, { kind: 'accept' }),
    operation('settle', 'commit', id, { kind: 'settle_exchange' })]);
  const failed = give(offered, 2, { bryn: accept }).scene.state;
  assert.deepEqual(failed.actors.ari.carrying, offered.actors.ari.carrying);
  assert.deepEqual(failed.actors.bryn.carrying, offered.actors.bryn.carrying);
  assert.equal(failed.agreements[id].state, 'active');
  const ready = structuredClone(offered);
  ready.actors.ari.carrying.food = 3;
  ready.actors.bryn.carrying.water = 3;
  ready.lots['cache:food'].quantity--;
  ready.lots['landing:water'].quantity--;
  const settled = give(ready, 2, { bryn: accept }).scene.state;
  assert.deepEqual(settled.actors.ari.carrying, { food: 0, water: 5 });
  assert.deepEqual(settled.actors.bryn.carrying, { food: 5, water: 0 });
  assert.equal(settled.agreements[id].state, 'fulfilled');
  assert.ok(settled.agreements[id].evidence);
  assert.deepEqual(metrics(settled).balances, ready.totals.initial);
});

test('an injected site closure holds a committed arrival and reopens without losing the reservation', () => {
  const initial = settlement('closure-fixture');
  const first = give(initial, 1, { ari: decision('Head to the ridge.', [operation('move', 'move', 'ridge')]) }).scene;
  const route = first.state.actors.ari.route!;
  const text = 'Temporary ridge closure';
  let scene = runScene(first.state, 2, { decisions: [], routines: false, rulings: {},
    intervention: { text, outline: planIntervention(text, { site: 'ridge', minutes: 30 }, 'The ridge') } }).scene;
  const scenes = [baseline(initial), first, scene];
  while (scene.minute < 31) {
    scene = give(scene.state, scene.number + 1, {}).scene;
    scenes.push(scene);
    if (scene.minute === route.end) {
      assert.equal(scene.state.actors.ari.route?.waitSince, route.end);
      assert.equal(scene.state.actors.ari.route?.slot, route.slot);
      assert.equal(scene.state.receipts[route.receipt].state, 'scheduled');
    }
  }
  assert.equal(scene.minute, 31);
  assert.equal(scene.state.actors.ari.site, 'ridge');
  assert.equal(scene.state.actors.ari.route, null);
  assert.equal(scene.state.receipts[route.receipt].state, 'completed');
  assert.ok(scenes.some(scene => scene.events.some(event => event.title === 'Arrival held at closed site')));
  assert.equal(compareReplays(scenes).valid, true);
});
