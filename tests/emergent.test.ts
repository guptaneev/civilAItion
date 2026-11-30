import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Simulation } from '../apps/server/simulation.ts';
import { Provider, providerSchema } from '../packages/agency/provider.ts';
import { Store } from '../packages/store/index.ts';
import { importRecording } from '../packages/store/portable.ts';
import { decision, operation } from '../packages/scenarios/scripted.ts';
import { applyInterpretation } from '../packages/sim/emergent.ts';
import { adjudicate, validateDecision } from '../packages/sim/actions.ts';
import { Journal } from '../packages/sim/journal.ts';
import { metrics } from '../packages/sim/index.ts';
import { fakeResponses, sentinel, structured } from './fixtures/responses.ts';
import type { Plan, Proposal, SceneInput } from '../packages/contracts/index.ts';

const proposal: Proposal = {
  version: '1', intent: 'Weave a tilted reed gutter to redirect rainfall', site: 'bank',
  evidence: ['bank'], people: [], objects: [], inputs: [{ material: 'reeds', quantity: 2 }], effort: 12,
  desiredObservation: 'Does water reach the space beneath it?',
};

for (const invalid of [false, true]) test(
  invalid ? 'world interpretation cannot spend materials beyond the resident’s proposal' :
    'live orchestration journals, builds, and replays an off-catalog resident construction',
  async () => {
    const store = new Store(':memory:');
    try {
      const called: string[] = [];
      const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
        const body = JSON.parse(String(init?.body));
        const name = body.text.format.name;
        called.push(name);
        if (name === 'civil_emergent_resident_v1') {
          const actor = JSON.parse(body.input);
          const invent = actor.actor === 'bryn' && actor.minute === 0;
          return structured(decision(invent ? proposal.intent : 'Observe.', invent ? [
            operation('take', 'transfer', 'bank:reeds', { material: 'reeds', quantity: 2, destination: 'hands' }),
          ] : [], { proposal: invent ? { ...proposal, hint: null } : null }));
        }
        if (name === 'civil_world_interpretation_v1') {
          const context = JSON.parse(body.input);
          assert.equal(context.actor.carrying.reeds, 2);
          return structured({ disposition: 'trial', rationale: 'Reeds can form a sloping surface.', assumptions: ['Small footprint'],
            effect: { kind: 'construct', footprint: { width: 1.7, depth: 0.9 }, site: 'bank', label: 'Tilted reed gutter', inputs: [{ material: 'reeds', quantity: invalid ? 3 : 2 }],
              minutes: 12, protection: 1, measurement: 'Check water beneath the gutter.' } });
        }
        return fakeResponses(url, init);
      } });
      const simulation = new Simulation(store, provider);
      const run = simulation.create({ label: 'New trial', mode: 'live', seed: 'river-042', variant: 'riverbank', policy: 'selective',
        cap: 20, rules: [], engine: 'emergent-v1' });
      assert.equal((await provider.test('probe')).state, 'ready');
      const viewer = randomUUID();
      assert.equal((await simulation.step(run.id, viewer, 1, 0, false)).revision, 1);
      const first = simulation.projection(run.id);
      assert.equal(first.world.decisions['s1:decision:bryn'].envelope.proposal?.intent, proposal.intent);
      const assessment = first.events.find(event => event.title === 'World interpretation · trial');
      assert.equal(assessment?.detail, 'Reeds can form a sloping surface.');
      assert.deepEqual(assessment?.assessment?.interpretation.assumptions, ['Small footprint']);
      assert.equal(assessment?.assessment?.attempts.length, 1);
      assert.equal(called.filter(name => name === 'civil_world_interpretation_v1').length, 1);
      assert.equal(first.world.actors.bryn.carrying.reeds, invalid ? 2 : 0);
      if (invalid) {
        assert.deepEqual(first.world.projects, {});
        assert.ok(first.events.some(event => event.title === 'Proposal had no committed effect'));
      } else {
        assert.equal(Object.values(first.world.projects)[0].stage, 'working');
        await simulation.step(run.id, viewer, 2, 1, false);
        const complete = simulation.projection(run.id);
        assert.equal(Object.values(complete.world.projects)[0].stage, 'completed');
        assert.equal(complete.world.totals.built.reeds, 2);
        assert.deepEqual(metrics(complete.world).balances, complete.world.totals.initial);
        const recipe = Object.values(complete.world.projects)[0];
        assert.equal(recipe.experiment?.observed, 1);
        assert.deepEqual(recipe.footprint, { width: 1.7, depth: 0.9 });
        assert.ok(complete.world.actors.bryn.facts.some(fact => fact.source === recipe.id));

        const journal = new Journal(complete.world, 3);
        const teacher = complete.world.decisions['s1:decision:bryn'];
        const reproduce: Plan = { ...teacher, id: 'student', actor: 'cato',
          envelope: decision('Use the gutter design at my site.', [], { proposal: { ...proposal, site: 'workyard', objects: [recipe.id] } }) };
        const interpretation = { attempts: [], interpretation: { disposition: 'grounded' as const, rationale: 'Reproduce a tested recipe.',
          assumptions: [], effect: { kind: 'reproduce' as const, project: recipe.id, site: 'workyard' } } };
        applyInterpretation(journal, reproduce, interpretation);
        assert.equal(Object.keys(journal.world.projects).length, 1);

        journal.emit({ category: 'world', title: 'Test setup', detail: 'Place instruction partners together.' }, world => {
          world.actors.cato.site = 'bank';
          world.actors.cato.slot = 2;
        });
        const taught = adjudicate(journal, teacher, operation('teach', 'communicate', recipe.id, { kind: 'teach', to: ['cato'] }), {}, new Map());
        assert.equal(taught?.state, 'completed');
        journal.emit({ category: 'world', title: 'Test setup', detail: 'Give the learner a reachable site and balanced supplies.' }, world => {
          world.actors.cato.site = 'workyard';
          world.actors.cato.carrying.reeds = 2;
          world.lots['bank:reeds'].quantity -= 2;
        });
        applyInterpretation(journal, reproduce, interpretation);
        assert.equal(Object.values(journal.world.projects).at(-1)?.experiment?.recipe, recipe.id);
        assert.deepEqual(metrics(journal.world).balances, journal.world.totals.initial);
      }
      assert.ok(simulation.replay(run.id).valid);
      const exported = simulation.export(run.id);
      const altered = structuredClone(exported);
      altered.scenes[1].input.interpretations!['s1:decision:bryn'].interpretation.assumptions = ['Altered assumption'];
      assert.throws(() => importRecording(store, altered), /Recorded input differs at scene 1/);
      const imported = importRecording(store, exported);
      assert.equal(simulation.projection(imported.id).hash, simulation.projection(run.id).hash);
    } finally { store.close(); }
  });

test('legacy and emergent model schemas keep their separate strict contracts', () => {
  assert.equal(providerSchema('resident').required?.includes('proposal'), false);
  assert.equal(providerSchema('emergent_resident').required?.includes('proposal'), true);
  assert.doesNotMatch(JSON.stringify(providerSchema('interpretation')), /"oneOf"/);
});

test('routine messages share one decision review and a resident can request an earlier wake', async () => {
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const { baseline, compareReplays, prepareScene, runScene } = await import('../packages/sim/index.ts');
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1',
    { days: 3, residents: {}, attention: 'batched-v1' });
  const history = [baseline(world)];
  const send = (id: string, to: ('bryn' | 'cato')[]) => operation(id, 'communicate', 'inbox', { text: id, to });
  while (history.at(-1)!.minute < 60) {
    const previous = history.at(-1)!;
    const number = previous.number + 1;
    const prepared = prepareScene(previous.state, number);
    const minute = prepared.journal.world.minute;
    const decisions = prepared.turns.map(turn => {
      const envelope = minute === 0 && turn.actor === 'ari' ? decision('Send observations.', [send('note-one', ['bryn', 'cato']), send('note-two', ['cato'])])
        : minute === 0 && turn.actor === 'bryn' ? decision('Await an observation.', [], { wakeOn: { kind: 'message', subjectId: null, nextStep: 'Respond on delivery', within: 30 } })
        : minute === 1 && turn.actor === 'bryn' ? decision('Pass on my observation.', [send('note-three', ['cato'])])
        : decision('Review the situation.');
      return { ...turn, result: { attempts: [], envelope } };
    });
    if (minute === 1) assert.deepEqual(prepared.turns.map(turn => turn.actor), ['bryn']);
    if (minute > 0 && minute < 60) assert.ok(!prepared.turns.some(turn => turn.actor === 'cato'));
    if (minute === 60) {
      const review = prepared.turns.find(turn => turn.actor === 'cato');
      assert.equal(review?.unread.length, 3);
      assert.equal(review?.reasons.length, 3);
    }
    history.push(runScene(previous.state, number, { decisions, rulings: {}, routines: false }).scene);
  }
  assert.equal(compareReplays(history).valid, true);
  assert.deepEqual(Object.values(history.at(-1)!.state.messages).map(message => message.delivery.cato), [1, 1, 2]);
});

test('a proposed object may name a public material without asserting access to a lot', async () => {
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1',
    { days: 3, residents: {}, attention: 'batched-v1' });
  const withObject = (object: string) => decision('Try the material.', [], { proposal: { ...proposal, objects: [object] } });
  assert.equal(validateDecision(world, 'dara', withObject('reeds')), null);
  assert.match(validateDecision(world, 'dara', withObject('bank:reeds'))!, /locally known references/);
});

test('residents consent to a multi-day supply route and use its deliveries in a new construction', async () => {
  const store = new Store(':memory:');
  try {
    const decisions: number[] = [];
    const authored: Proposal = {
      ...proposal, intent: 'Carry reeds to a shared stock hub every twelve hours, then return.',
      people: ['cato'], objects: ['bank:reeds', 'cache'],
      hint: { kind: 'arrange', label: 'Shared reed supply route', site: 'bank', interval: 720, occurrences: 3,
        backup: null, task: { kind: 'workflow', steps: [
          { kind: 'transfer', source: 'bank:reeds', destination: 'hands', material: 'reeds', quantity: 2 },
          { kind: 'move', target: 'cache' },
          { kind: 'transfer', source: 'hands', destination: 'cache', material: 'reeds', quantity: 2 },
          { kind: 'move', target: 'bank' },
        ] } },
    };
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.text.format.name === 'civil_world_interpretation_v1') {
        const view = JSON.parse(body.input);
        assert.ok(view.collectableStock.some((lot: { id: string; quantity: number }) => lot.id === 'cache:reeds' && lot.quantity >= 2));
        return structured({ disposition: 'trial', rationale: 'Test a small stock cover.', assumptions: ['Uses the delivered communal reeds.'],
          effect: { kind: 'construct', site: 'cache', label: 'Raised reed stock awning', inputs: [{ material: 'reeds', quantity: 2 }],
            minutes: 12, footprint: null, protection: 1, measurement: 'Measure rain coverage over the stock.' } });
      }
      if (body.text.format.name !== 'civil_emergent_resident_v1') return fakeResponses(url, init);
      const view = JSON.parse(body.input);
      decisions.push(view.minute);
      if (view.actor === 'bryn' && view.minute === 0) return structured(decision(authored.intent, [], { proposal: authored }));
      const terms = view.agreementTerms.find((item: { state: string }) => item.state === 'proposed');
      if (view.actor === 'cato' && terms) return structured(decision('I agree to this route.', [operation('accept', 'commit', terms.id, { kind: 'accept' })], { proposal: null }));
      if (view.actor === 'ari' && view.minute === 1440) {
        return structured(decision('Use the delivered reeds to test an awning.', [], {
          proposal: { ...proposal, intent: 'Build a raised reed stock awning.', site: 'cache', evidence: ['cache'],
            objects: ['cache:reeds'], hint: null },
        }));
      }
      return structured(decision('Leave the committed work to run.', [], { proposal: null }));
    } });
    const simulation = new Simulation(store, provider);
    const run = simulation.create({ label: 'Supply route', mode: 'live', engine: 'emergent-v1', seed: 'river-042',
      variant: 'riverbank', cap: 250, rules: [], policy: 'selective' });
    const viewer = randomUUID();
    await provider.test('probe');
    for (let revision = 0; !simulation.projection(run.id).complete; revision++) {
      assert.ok(revision < 80);
      assert.equal((await simulation.step(run.id, viewer, revision + 1, revision, false)).revision, revision + 1);
      if (revision === 0) assert.equal(Object.values(simulation.projection(run.id).world.agreements)[0].state, 'proposed');
    }
    const final = simulation.projection(run.id);
    const agreement = Object.values(final.world.agreements)[0];
    assert.deepEqual(agreement.accepted, ['bryn', 'cato']);
    assert.equal(agreement.state, 'fulfilled');
    assert.equal(final.world.lots['cache:reeds'].quantity, 4);
    const structure = Object.values(final.world.projects)[0];
    assert.equal(structure.experiment?.observed, 1);
    assert.deepEqual(structure.reserved, [{ lot: 'cache:reeds', material: 'reeds', quantity: 2 }]);
    assert.ok(final.events.find(event => event.title === 'Started Raised reed stock awning')?.causes.some(id => id.includes(':workflow:')));
    assert.equal(final.events.filter(event => event.title === 'Routine work performed').length, 3);
    const arrivals = final.events.filter(event => event.title.startsWith('Bryn arrived')).map(event => event.minute);
    assert.equal(arrivals.length, 6);
    assert.equal(arrivals.filter(minute => decisions.includes(minute)).length, 1);
    assert.equal(store.usage(run.id).purposes.referee, 1);
    assert.deepEqual(metrics(final.world).balances, metrics(final.world).availableSupply);
    assert.equal(simulation.replay(run.id).valid, true);
    const imported = importRecording(store, simulation.export(run.id));
    assert.equal(simulation.projection(imported.id).hash, final.hash);
  } finally { store.close(); }
});

test('a larger run cap admits resident and world requests past the original per-purpose ceilings', () => {
  const store = new Store(':memory:');
  try {
    const simulation = new Simulation(store, new Provider(store));
    const run = simulation.create({ label: 'Long run', mode: 'live', engine: 'emergent-v1', seed: 'river-042',
      variant: 'riverbank', cap: 1000, rules: [], policy: 'selective' });
    for (let i = 0; i < 125; i++) store.reserve(run.id, 'resident', 'resident:' + i, 0);
    for (let i = 0; i < 20; i++) store.reserve(run.id, 'referee', 'world:' + i, 0);
    const fork = store.fork(run.id, 0, 'Long run branch', 'live');
    assert.deepEqual(store.usage(fork.id).run, { attempted: 145, limit: 1000 });
    assert.equal(store.usage(fork.id).limit, 5000);
    assert.equal(store.usage(fork.id).spendLimit, 5_000_000);
  } finally { store.close(); }
});

test('a consented routine runs across simulated days and hands off to the named backup', async () => {
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const { baseline, compareReplays, prepareScene, runScene } = await import('../packages/sim/index.ts');
  const world = initialWorld('river-042', 'continuity', 'selective', [], 'emergent-v1');
  world.actors.cato.site = 'bank';
  world.actors.cato.slot = 1;
  const history = [baseline(world)];
  const id = 'agreement:s1:decision:bryn:proposal';
  const declaration = { ...proposal, intent: 'Observe the bank every three hours and let Cato cover if I am away.',
    people: ['cato' as const], inputs: [] };
  while (history.at(-1)!.minute < 1810) {
    const previous = history.at(-1)!, number = previous.number + 1;
    const { turns } = prepareScene(previous.state, number);
    const chosen = turns.flatMap(turn => {
      if (number === 1 && turn.actor === 'bryn') return [{ ...turn, result: {
        attempts: [], envelope: decision(declaration.intent, [
          operation('note', 'communicate', 'inbox', { to: ['cato'], text: 'Would you cover the observation if I am away?' }),
        ], { proposal: declaration }),
      } }];
      if (number === 2 && turn.actor === 'cato') return [{ ...turn, result: { attempts: [],
        envelope: decision('I agree to cover.', [operation('accept', 'commit', id, { kind: 'accept' })]) } }];
      return [];
    });
    const interpretations: SceneInput['interpretations'] = number === 1 ? { 's1:decision:bryn': { attempts: [], interpretation: {
      disposition: 'grounded' as const, rationale: 'Record a repeating observation.', assumptions: [],
      effect: { kind: 'arrange' as const, site: 'bank', label: 'Observe the riverbank', interval: 180, occurrences: 10, backup: 'cato' as const,
        task: { kind: 'observe' as const, target: 'bank' } },
    } } } : {};
    history.push(runScene(previous.state, number, { decisions: chosen, interpretations, routines: true, rulings: {} }).scene);
  }
  const work = history.flatMap(scene => scene.events).filter(event => event.title.startsWith('Routine work'));
  assert.equal(work[0].title, 'Routine work handed off');
  assert.equal(work[0].actor, 'cato');
  assert.equal(work[1].actor, 'bryn');
  assert.equal(work.length, 10);
  assert.ok(work.at(-1)!.minute > 1440);
  assert.equal(history.at(-1)!.state.agreements[id].state, 'fulfilled');
  assert.equal(compareReplays(history).valid, true);
});

test('paired profiles change only the intended resident starting facts and retain export hashes', async () => {
  const { actorView } = await import('../packages/agency/view.ts');
  const store = new Store(':memory:');
  try {
    const simulation = new Simulation(store, new Provider(store, { transport: fakeResponses }));
    const common = { label: 'Paired run', mode: 'live' as const, seed: 'river-042', variant: 'riverbank' as const,
      cap: 20, policy: 'selective' as const, engine: 'emergent-v1' as const, rules: [] };
    const original = simulation.create({ ...common, setup: { days: 7, residents: {} } });
    const edited = simulation.create({ ...common, setup: { days: 7, residents: { bryn: { skills: ['Reed weaving'] } } } });
    const baselineWorld = simulation.projection(original.id).world;
    const world = simulation.projection(edited.id).world;
    assert.equal(world.horizon, 7 * 1440);
    assert.notEqual(original.id, edited.id);
    assert.deepEqual(actorView(world, 'ari'), actorView(baselineWorld, 'ari'));
    assert.deepEqual(actorView(world, 'bryn').background?.skills, ['Reed weaving']);
    assert.deepEqual(world.actors.bryn.priorities, []);
    assert.equal(simulation.projection(importRecording(store, simulation.export(edited.id)).id).hash, simulation.projection(edited.id).hash);
    assert.equal(simulation.compare(original.id, edited.id)[0].through, 0);
  } finally { store.close(); }
});

test('missing routine inputs wake both residents and stop repeated execution', async () => {
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const { prepareScene, runScene } = await import('../packages/sim/index.ts');
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1');
  world.actors.cato.site = 'bank';
  world.actors.cato.slot = 1;

  const initial = prepareScene(world, 1);
  const author = initial.turns.find(turn => turn.actor === 'bryn')!;
  const first = runScene(world, 1, { routines: true, rulings: {},
    decisions: [{ ...author, result: { attempts: [], envelope: decision('Repeated stocking', [
      operation('note', 'communicate', 'inbox', { text: 'Please review the stocking plan.', to: ['cato'] }),
    ], { proposal: { ...proposal, people: ['cato'] } }) } }],
    interpretations: { [author.id]: { attempts: [], interpretation: {
      disposition: 'grounded', assumptions: [], rationale: 'Transfer reeds from hands if present.',
      effect: { kind: 'arrange', site: 'bank', label: 'Repeated stocking', backup: 'cato', occurrences: 3, interval: 30,
        task: { kind: 'transfer', source: 'hands', destination: 'bank', material: 'reeds', quantity: 2 } },
    } } },
  }).scene;
  const agreement = Object.values(first.state.agreements)[0];
  const recipient = prepareScene(first.state, 2).turns.find(turn => turn.actor === 'cato')!;
  const second = runScene(first.state, 2, { routines: true, rulings: {},
    decisions: [{ ...recipient, result: { attempts: [], envelope: decision('I accept.', [operation('accept', 'commit', agreement.id, { kind: 'accept' })]) } }],
  }).scene;
  const missed = prepareScene(second.state, 3);
  assert.equal(missed.journal.world.minute, 31);
  assert.equal(missed.journal.world.agreements[agreement.id].routine?.next, null);
  assert.equal(missed.journal.world.agreements[agreement.id].routine?.remaining, 3);
  assert.ok(missed.journal.events.some(event => event.title === 'Routine work missed'));
  assert.deepEqual(missed.turns.map(turn => turn.actor).sort(), ['bryn', 'cato']);
  assert.deepEqual(metrics(missed.journal.world).balances, world.totals.initial);
});

test('protection rules need matching review and apply only inside their measured context', async () => {
  const { reviewDigest, reviewedProtection, validateProtectionRule } = await import('../packages/adjudication/protection-rules.ts');
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const rule = { version: '1' as const, property: 'rain-exposure' as const, inputs: [{ material: 'reeds' as const, quantity: 2 }],
    minutes: 12, weather: 'clear' as const, minExposure: 1, maxExposure: 3, protection: 1 };
  assert.throws(() => validateProtectionRule({ ...rule, protection: 3 }), /material or exposure/);
  const store = new Store(':memory:');
  try {
    const simulation = new Simulation(store, new Provider(store, { transport: fakeResponses }));
    const setup = { days: 3, residents: {}, reviewedProtection: [{ rule, review: { reviewer: 'Fixture reviewer', digest: reviewDigest(rule) } }] };
    const save = { label: 'Reviewed', mode: 'live' as const, engine: 'emergent-v1' as const, seed: 'river-042',
      variant: 'riverbank' as const, cap: 10, rules: [], policy: 'selective' as const };
    const unreviewed = initialWorld(save.seed, save.variant, save.policy, [], save.engine);
    assert.equal(reviewedProtection(unreviewed, { reeds: 2 }, 'bank', 12), undefined);
    const run = simulation.create({ ...save, setup });
    const world = simulation.projection(run.id).world;
    assert.equal(reviewedProtection(world, { reeds: 2 }, 'bank', 12)?.rule.protection, 1);
    assert.equal(reviewedProtection(world, { reeds: 2 }, 'bank', 15), undefined);
    assert.equal(reviewedProtection(world, { reeds: 2 }, 'ridge', 12), undefined);
    assert.throws(() => simulation.create({ ...save, setup: { ...setup,
      reviewedProtection: [{ rule: { ...rule, protection: 0 }, review: setup.reviewedProtection[0].review }] } }), /approval does not match/);
    assert.equal(simulation.projection(importRecording(store, simulation.export(run.id)).id).hash, simulation.projection(run.id).hash);
  } finally { store.close(); }
});

test('an interpreted forage plan draws conserved food and renewed stock is recorded on the next clock boundary', async () => {
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const { baseline, compareReplays, prepareScene, runScene } = await import('../packages/sim/index.ts');
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1', { days: 3, residents: {}, ecology: 'renewable-v1' });
  world.actors.bryn.site = 'grove';
  const turn = prepareScene(world, 1).turns.find(candidate => candidate.actor === 'bryn')!;
  const plan = { ...proposal, site: 'grove', evidence: ['grove:forage'], objects: ['grove:forage'],
    inputs: [{ material: 'food' as const, quantity: 4 }], intent: 'Collect four portions from the wild grove.' };
  const first = runScene(world, 1, {
    decisions: [{ ...turn, result: { attempts: [], envelope: decision(plan.intent, [], { proposal: plan }) } }], rulings: {}, routines: true,
    interpretations: { [turn.id]: { attempts: [], interpretation: { disposition: 'grounded', rationale: 'Collect edible stock.', assumptions: [],
      effect: { kind: 'transfer', source: 'grove:forage', destination: 'hands', material: 'food', quantity: 4 },
    } } },
  }).scene;
  assert.equal(first.state.lots['grove:forage'].quantity, 4);
  assert.equal(first.state.actors.bryn.carrying.food, 6);
  assert.equal(metrics(first.state).participants.bryn.noActionDecisions, 0);
  const history = [baseline(world), first];
  while (history.at(-1)!.minute < 360) {
    const last = history.at(-1)!;
    history.push(runScene(last.state, last.number + 1, { decisions: [], rulings: {}, routines: true }).scene);
  }
  const last = history.at(-1)!;
  assert.equal(last.state.totals.recovered?.food, 2);
  assert.equal(last.state.lots['grove:forage'].quantity, 5);
  assert.equal(history.flatMap(scene => scene.events).filter(event => event.subject === 'grove:forage' && event.title === 'Rain spoiled 1 food').length, 1);
  assert.equal(last.events.some(event => event.title === 'Local stock regenerated'), true);
  assert.deepEqual(metrics(last.state).balances, metrics(last.state).availableSupply);
  assert.equal(compareReplays(history).valid, true);
});

test('a resident-authored known effect is grounded locally and leaves a replayable ruling', async () => {
  const store = new Store(':memory:');
  try {
    let assessments = 0;
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      const name = body.text.format.name;
      if (name === 'civil_emergent_resident_v1') {
        const actor = JSON.parse(body.input);
        return structured(decision('Observe.', [], { proposal: actor.actor === 'bryn'
          ? { ...proposal, intent: 'Observe the bank.', inputs: [], hint: { kind: 'observe', target: 'bank' } } : null }));
      }
      if (name === 'civil_world_interpretation_v1') assessments++;
      return fakeResponses(url, init);
    } });
    const simulation = new Simulation(store, provider);
    const run = simulation.create({ label: 'Local ruling', mode: 'live', engine: 'emergent-v1', seed: 'river-042',
      variant: 'riverbank', cap: 20, rules: [], policy: 'selective' });
    await provider.test('probe');
    await simulation.step(run.id, randomUUID(), 1, 0, false);
    const scene = store.scene(run.id, 1)!;
    const record = scene.input.interpretations?.['s1:decision:bryn'];
    assert.equal(assessments, 0);
    assert.equal(record?.interpretation.effect?.kind, 'observe');
    assert.deepEqual(record?.attempts, []);
    assert.ok(simulation.projection(run.id).events.some(event => event.title === 'Recorded an observation'));
    assert.ok(simulation.replay(run.id).valid);
  } finally { store.close(); }
});

test('a revised routine takes effect only after everyone affected accepts it', async () => {
  const { initialWorld } = await import('../packages/scenarios/index.ts');
  const world = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1');
  world.agreements.original = { id: 'original', title: 'Original survey', owner: 'bryn', parties: ['bryn', 'cato'],
    accepted: ['bryn', 'cato'], target: 'bank', due: 900, state: 'active', evidence: 'old-work',
    routine: { proposal: 'older', site: 'bank', task: { kind: 'observe', target: 'bank' }, interval: 60,
      remaining: 6, next: 60, backup: 'cato' } };
  const plan: Plan = { id: 'revision', actor: 'bryn', digest: 'fixture', triggers: [], source: 'scripted', attempts: [],
    envelope: decision('Survey less often and add Ari as a participant.', [], {
      proposal: { ...proposal, people: ['ari'], objects: ['original'], inputs: [] },
    }) };
  const journal = new Journal(world, 1);
  applyInterpretation(journal, plan, { attempts: [], interpretation: {
    disposition: 'grounded', rationale: 'Changing cadence requires renewed consent.', assumptions: [],
    effect: { kind: 'revise_arrangement', previous: 'original', site: 'bank', label: 'Revised survey', interval: 120,
      occurrences: 4, backup: 'ari', task: { kind: 'observe', target: 'bank' } },
  } });
  const successor = 'agreement:revision:proposal';
  assert.equal(journal.world.agreements[successor].state, 'proposed');
  assert.equal(journal.world.agreements.original.state, 'active');
  const consent = (actor: 'ari' | 'cato', id: string) => adjudicate(journal,
    { ...plan, id, actor }, operation('accept', 'commit', successor, { kind: 'accept' }), {}, new Map());
  assert.equal(consent('ari', 'accept-ari')?.state, 'completed');
  assert.equal(journal.world.agreements.original.routine?.next, 60);
  assert.equal(journal.world.agreements[successor].routine?.next, null);
  assert.equal(consent('cato', 'accept-cato')?.state, 'completed');
  assert.equal(journal.world.agreements.original.state, 'cancelled');
  assert.equal(journal.world.agreements.original.routine?.next, null);
  assert.equal(journal.world.agreements[successor].state, 'active');
  assert.equal(journal.world.agreements[successor].routine?.next, 120);
  assert.ok(journal.events.at(-1)?.causes.includes('original'));
});

test('a critical unanswered choice holds the frontier until the observer continues explicitly', async () => {
  const store = new Store(':memory:');
  try {
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.text.format.name !== 'civil_emergent_resident_v1') return fakeResponses(url, init);
      const actor = JSON.parse(body.input);
      if (actor.minute === 118) return structured(null, { type: 'refusal' });
      return structured(decision('Wait and observe.', [], { proposal: null }));
    } });
    const simulation = new Simulation(store, provider);
    const run = simulation.create({ label: 'Critical frontier', mode: 'live', engine: 'emergent-v1', seed: 'river-042',
      variant: 'riverbank', cap: 30, rules: [], policy: 'selective' });
    await provider.test('probe');
    const viewer = randomUUID();
    await simulation.step(run.id, viewer, 1, 0, false);
    await simulation.step(run.id, viewer, 2, 1, false);
    const before = simulation.projection(run.id);
    const blocked = await simulation.step(run.id, viewer, 3, 2, false);
    assert.equal(blocked.blocked, true);
    assert.equal(simulation.projection(run.id).world.minute, before.world.minute);
    assert.match(simulation.projection(run.id).frontier?.deferred ?? '', /declined/);
    assert.equal((await simulation.step(run.id, viewer, 4, 2, true)).revision, 3);
    assert.equal(simulation.projection(run.id).world.minute, 118);
    assert.equal(simulation.replay(run.id).valid, true);
  } finally { store.close(); }
});
