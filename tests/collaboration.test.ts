import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Simulation } from '../apps/server/simulation.ts';
import { Provider, providerSchema } from '../packages/agency/provider.ts';
import { actorView } from '../packages/agency/view.ts';
import type { CollaborationAction, CollaborationTerms, Decision, Plan, Proposal, Resident } from '../packages/contracts/index.ts';
import { initialWorld } from '../packages/scenarios/index.ts';
import { decision, operation } from '../packages/scenarios/scripted.ts';
import { runScene } from '../packages/sim/index.ts';
import { applyInterpretation } from '../packages/sim/emergent.ts';
import { applyCollaboration, runCollaborations } from '../packages/sim/collaboration.ts';
import { Journal } from '../packages/sim/journal.ts';
import { storageLimit } from '../packages/sim/resources.ts';
import { Store } from '../packages/store/index.ts';
import { importRecording } from '../packages/store/portable.ts';
import { fakeResponses, sentinel, structured } from './fixtures/responses.ts';

test('residents renegotiate a blocked joint plan and complete two cycles with separate consent and evidence', async () => {
  const store = new Store(':memory:');
  const first: CollaborationTerms = { reviewIn: 120, repeat: null, steps: [
    { actor: 'bryn', action: { kind: 'observe', target: 'bank' } },
    { actor: 'ari', action: { kind: 'transfer', source: 'hands', destination: 'cache', material: 'reeds', quantity: 2 } },
  ] };
  const revised: CollaborationTerms = { reviewIn: 4000, repeat: { interval: 1440, count: 2 }, steps: [
    { actor: 'bryn', action: { kind: 'observe', target: 'bank' } },
    { actor: 'ari', action: { kind: 'handoff', request: 'Check our storage site.', evidence: 'observe', target: 'ridge' } },
  ] };
  try {
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.text.format.name !== 'civil_emergent_resident_v1') return fakeResponses(url, init);
      const view = JSON.parse(body.input) as ReturnType<typeof actorView>;
      const choose = (collaboration: CollaborationAction | null, operations: Decision['operations'] = []) =>
        structured(decision('Review our current work.', operations, { proposal: null, collaboration }));
      if (view.actor === 'bryn' && view.minute === 0) {
        return choose({ kind: 'open', objective: 'Check two storage locations', invite: ['ari'], terms: first });
      }
      if (view.actor === 'ari' && view.minute === 0) return choose(null, [operation('walk', 'move', 'ridge')]);
      const thread = view.collaborations?.[0];
      const current = thread?.current;
      if (!thread || !current) return choose(null);
      if (current.state === 'proposed' && !current.accepted.includes(view.actor)) {
        return structured(decision('Accept the cited terms.', [], { proposal: null,
          references: [thread.id, thread.updates[0].source],
          collaboration: { kind: 'accept', thread: thread.id, revision: thread.revision } }));
      }
      if (current.state === 'blocked' && view.actor === 'ari') {
        return choose({ kind: 'propose', thread: thread.id, revision: thread.revision, terms: revised });
      }
      if (current.state === 'active' && current.handoffScene !== null && view.actor === 'ari') {
        const receipt = view.recentReceipts.find(item => item.id.endsWith(':check-ridge') && !current.receipts.includes(item.id));
        return receipt ? choose({ kind: 'report', thread: thread.id, revision: thread.revision, receipt: receipt.id })
          : choose(null, [operation('check-ridge', 'observe', 'ridge')]);
      }
      return choose(null);
    } });
    await provider.test('probe');
    let simulation = new Simulation(store, provider);
    const run = simulation.create({ label: 'Joint plan', mode: 'live', engine: 'emergent-v1', seed: 'river-042',
      variant: 'riverbank', cap: 250, rules: [], policy: 'selective' });
    const viewer = randomUUID();
    let recovered = false;
    for (let i = 0; i < 80; i++) {
      const view = simulation.projection(run.id);
      const thread = Object.values(view.world.collaborations ?? {})[0];
      if (thread?.revisions.at(-1)?.state === 'completed') break;
      if (!recovered && thread?.revisions.length === 2) {
        recovered = true;
        simulation = new Simulation(store, provider);
      }
      await simulation.step(run.id, viewer, i + 1, view.revision, false);
    }
    const final = simulation.projection(run.id);
    const thread = Object.values(final.world.collaborations!)[0];
    assert.equal(recovered, true);
    assert.deepEqual(thread.revisions.map(item => item.state), ['superseded', 'completed']);
    assert.equal(thread.revisions[0].receipts.length, 1);
    assert.ok(final.events.some(event => event.title === 'Collaboration terms ratified' && event.actor === 'ari' && event.minute === 1));
    assert.deepEqual(new Set(thread.revisions[1].accepted), new Set(['ari', 'bryn']));
    assert.equal(thread.revisions[1].cycle, 2);
    const cycles = final.events.filter(event => event.title === 'Completed collaboration cycle');
    assert.equal(cycles.length, 2);
    assert.ok(cycles[1].minute - cycles[0].minute >= 1440);
    assert.equal(final.events.filter(event => event.title === 'Reported handoff evidence').length, 2);
    assert.equal(actorView(final.world, 'cato').collaborations?.length, 0);
    assert.equal(simulation.replay(run.id).valid, true);
    const imported = importRecording(store, simulation.export(run.id));
    assert.equal(simulation.projection(imported.id).hash, final.hash);
    assert.ok(providerSchema('collaborative_resident').required?.includes('collaboration'));
    assert.equal(providerSchema('emergent_resident').required?.includes('collaboration'), false);
  } finally { store.close(); }
});

test('stale consent, outsiders, and declined terms cannot authorize work', () => {
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1',
    { days: 3, residents: {}, collaboration: 'v1', attention: 'batched-v2' });
  const journal = new Journal(world, 1);
  const terms: CollaborationTerms = { reviewIn: 720, repeat: null, steps: [
    { actor: 'bryn', action: { kind: 'observe', target: 'bank' } },
    { actor: 'ari', action: { kind: 'observe', target: 'cache' } },
  ] };
  let count = 0;
  const act = (actor: Resident, action: CollaborationAction) => {
    const plan: Plan = { id: 's1:decision:' + actor + ':' + ++count, actor,
      envelope: decision('Review terms.', [], { collaboration: action }), digest: '', triggers: [], source: 'scripted', attempts: [] };
    applyCollaboration(journal, plan, () => {});
  };
  act('bryn', { kind: 'open', objective: 'Verify storage sites', invite: ['ari'], terms });
  const thread = Object.keys(journal.world.collaborations!)[0];
  act('cato', { kind: 'accept', thread, revision: 1 });
  act('ari', { kind: 'propose', thread, revision: 1, terms: { ...terms, reviewIn: 1440 } });
  act('bryn', { kind: 'accept', thread, revision: 1 });
  assert.deepEqual(journal.world.collaborations![thread].revisions[1].accepted, ['ari']);
  act('bryn', { kind: 'decline', thread, revision: 2 });
  act('bryn', { kind: 'accept', thread, revision: 2 });
  runCollaborations(journal, () => {});
  assert.deepEqual(journal.world.collaborations![thread].revisions.map(revision => revision.state), ['superseded', 'declined']);
  assert.deepEqual(journal.world.receipts, {});
});

test('storage trials enforce offered minutes and add measured storage on completion', () => {
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1',
    { days: 3, residents: {}, collaboration: 'v1', attention: 'batched-v2' });
  world.schedule = [];
  const proposal: Proposal = { version: '1', intent: 'Test an enclosed reed bin', site: 'bank', people: [],
    evidence: [], objects: ['bank:reeds'], inputs: [{ material: 'reeds', quantity: 2 }], effort: 10,
    desiredObservation: 'Measure extra usable stock capacity.' };
  const journal = new Journal(world, 1);
  const plan = { id: 's1:decision:bryn', actor: 'bryn' as const, envelope: decision('Test the bin.', [], { proposal }),
    digest: '', triggers: [], source: 'scripted' as const, attempts: [] };
  const effect = { kind: 'construct_storage' as const, footprint: null, site: 'bank', label: 'Enclosed reed bin',
    inputs: proposal.inputs, minutes: 12, capacity: 6, measurement: 'Measure storage added.' };
  applyInterpretation(journal, plan, { attempts: [], interpretation: { effect, disposition: 'trial', rationale: 'Try the bin.', assumptions: [] } });
  assert.match(journal.world.actors.bryn.proposalFeedback?.detail ?? '', /requires 12 minutes.*offered 10/);
  assert.equal(journal.world.lots['bank:reeds'].quantity, world.lots['bank:reeds'].quantity);
  applyInterpretation(journal, plan, { attempts: [], interpretation: { effect: { ...effect, minutes: 10 }, disposition: 'trial',
    rationale: 'Revised duration.', assumptions: [] } });
  assert.equal(storageLimit(journal.world, 'bank'), world.sites.bank.storage);
  const finished = runScene(journal.world, 2, { decisions: [], rulings: {}, routines: true }).scene;
  assert.equal(storageLimit(finished.state, 'bank'), world.sites.bank.storage + 4);
  assert.equal(finished.state.projects['project:s1:decision:bryn:proposal'].experiment?.storage?.observed, 4);
});
