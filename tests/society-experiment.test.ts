import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actorView, continuityResidentInstructions, collaborativeResidentInstructions } from '../packages/agency/view.ts';
import { proposalContext } from '../packages/adjudication/emergent.ts';
import type { CollaborationAction, CollaborationTerms, Plan, Scene, SocietyExperiment } from '../packages/contracts/index.ts';
import { initialWorld } from '../packages/scenarios/index.ts';
import { decision } from '../packages/scenarios/scripted.ts';
import { baseline, compareReplays, metrics, prepareScene, runScene } from '../packages/sim/index.ts';
import { reviewJointPlan } from '../packages/sim/feasibility.ts';
import { applyCollaboration } from '../packages/sim/collaboration.ts';
import { Journal } from '../packages/sim/journal.ts';

const experiment: SocietyExperiment = { resident: 'continuity', world: 'facilitation', environment: 'variable-weather', interruptions: true };
const createWorld = (configuration: SocietyExperiment = experiment) => initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1',
  { days: 14, residents: {}, collaboration: 'v2', attention: 'batched-v2', ecology: 'renewable-v1', experiment: configuration });

test('seeded disturbances are paired across instruction and world roles', () => {
  const assisted = createWorld(), baselineWorld = createWorld({ ...experiment, resident: 'open-ended', world: 'adjudication' });
  assert.equal(assisted.horizon, 20160);
  assert.deepEqual(assisted.schedule, baselineWorld.schedule);
  assert.ok(assisted.schedule.filter(event => event.kind === 'rain').length > 1);
  assert.ok(new Set(assisted.schedule.filter(event => event.kind === 'absence').map(event => event.actor)).size >= 2);
  assert.notEqual(continuityResidentInstructions, collaborativeResidentInstructions);
  assert.deepEqual(actorView(assisted, 'ari').ongoingConversations, []);
  assert.equal(actorView(baselineWorld, 'ari').ongoingConversations, undefined);
  const plan: Plan = { id: 'fixture', actor: 'ari', envelope: decision('Review.'), digest: '', triggers: [], source: 'scripted', attempts: [] };
  assert.ok(proposalContext(assisted, plan).siteConstraints);
  assert.equal(proposalContext(baselineWorld, plan).siteConstraints, undefined);
});

test('the world can flag an infeasible draft without changing its terms or consenting', () => {
  const world = createWorld();
  const terms: CollaborationTerms = { reviewIn: 600, repeat: null, steps: [
    { actor: 'bryn', action: { kind: 'observe', target: 'cache' } },
    { actor: 'ari', action: { kind: 'observe', target: 'cache' } },
  ] };
  assert.match(reviewJointPlan(world, terms)[0], /bryn.*needs to reach cache/);
  const journal = new Journal(world, 1);
  const open: CollaborationAction = { kind: 'open', objective: 'Review an exposed site', invite: ['bryn'], terms };
  applyCollaboration(journal, { id: 's1:decision:ari', actor: 'ari', envelope: decision('Open a discussion.', [], { collaboration: open }),
    digest: '', triggers: [], source: 'scripted', attempts: [] }, () => {});
  const revision = Object.values(journal.world.collaborations!)[0].revisions[0];
  assert.deepEqual(revision.terms, terms);
  assert.deepEqual(revision.accepted, ['ari']);
  assert.equal(revision.state, 'proposed');
  assert.ok(journal.events.some(event => event.title === 'World reviewed joint plan'));
  assert.deepEqual(journal.world.receipts, {});
});

test('conversation continuity shows linked messages only to residents entitled to see them', () => {
  const world = createWorld();
  const receipt = { available: 0, sent: 0, site: 'cache', channel: 'inbox' as const, disposition: {}, read: {} };
  world.messages.first = { ...receipt, id: 'first', sender: 'ari', recipients: ['bryn'], replyTo: null,
    text: 'Can we inspect this site?', delivery: { bryn: 0 } };
  world.messages.reply = { ...receipt, id: 'reply', sender: 'bryn', recipients: ['ari'], replyTo: 'first',
    text: 'I can inspect it after arrival.', delivery: { ari: 1 } };
  assert.deepEqual(actorView(world, 'ari').ongoingConversations?.[0].map(item => item.message), ['first', 'reply']);
  assert.deepEqual(actorView(world, 'cato').ongoingConversations, []);
});

test('a fourteen-day run preserves consent, repeated site visits, and a genuinely different decline history', () => {
  const simulate = (accept: boolean) => {
    const initial = createWorld();
    initial.schedule.push({ minute: 1, kind: 'absence', actor: 'bryn', text: 'Bryn leaves temporarily.' },
      { minute: 370, kind: 'return', actor: 'bryn', text: 'Bryn returns.' });
    const history: Scene[] = [baseline(initial)];
    const terms: CollaborationTerms = { reviewIn: 7000, repeat: { interval: 1440, count: 3 }, steps: [
      { actor: 'bryn', action: { kind: 'visit', target: 'cache' } },
      { actor: 'ari', action: { kind: 'observe', target: 'cache' } },
    ] };
    while (history.at(-1)!.minute < initial.horizon) {
      const previous = history.at(-1)!;
      const number = previous.number + 1;
      assert.ok(number < 300);
      const prepared = prepareScene(previous.state, number);
      const decisions = prepared.turns.map(turn => {
        const thread = Object.values(prepared.journal.world.collaborations!)[0];
        let action: CollaborationAction | null = null;
        if (turn.actor === 'bryn' && number === 1) action = { kind: 'open', objective: 'Inspect the storage site together over time', invite: ['ari'], terms };
        if (turn.actor === 'ari' && thread?.revisions[0].state === 'proposed') action = { kind: accept ? 'accept' : 'decline', thread: thread.id, revision: 1 };
        return { ...turn, result: { attempts: [], envelope: decision('Review the local situation.', [], { collaboration: action }) } };
      });
      history.push(runScene(previous.state, number, { decisions, rulings: {}, routines: false }).scene);
    }
    assert.equal(compareReplays(history).valid, true);
    const state = history.at(-1)!.state;
    assert.deepEqual(metrics(state).availableSupply, metrics(state).balances);
    return history.flatMap(scene => scene.events);
  };
  const agreed = simulate(true), declined = simulate(false);
  const completed = agreed.filter(event => event.title === 'Completed collaboration cycle');
  assert.equal(new Set(completed.map(event => Math.floor(event.minute / 1440))).size, 3);
  assert.ok(agreed.some(event => event.title === 'Collaboration waiting for access'));
  assert.ok(agreed.some(event => event.title === 'Started collaboration travel'));
  assert.equal(declined.filter(event => event.title === 'Completed collaboration cycle').length, 0);
  assert.ok(declined.some(event => event.title === 'Declined collaboration terms'));
});
