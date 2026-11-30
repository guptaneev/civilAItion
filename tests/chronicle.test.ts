import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Simulation } from '../apps/server/simulation.ts';
import { Provider, providerSchema } from '../packages/agency/provider.ts';
import type { ChronicleAction, ChronicleSetup, Scene } from '../packages/contracts/index.ts';
import { chronicleYearMinutes } from '../packages/contracts/limits.ts';
import { initialWorld } from '../packages/scenarios/index.ts';
import { decision } from '../packages/scenarios/scripted.ts';
import { baseline, compareReplays, prepareScene, runScene } from '../packages/sim/index.ts';
import { chronicleView } from '../packages/sim/chronicle.ts';
import { Store } from '../packages/store/index.ts';
import { importRecording } from '../packages/store/portable.ts';
import { fakeResponses, sentinel, structured } from './fixtures/responses.ts';

const setup: ChronicleSetup = { years: 1000, reviewYears: 25, generationYears: 25 };
const practice: ChronicleAction = {
  kind: 'offer', title: 'Shared annual harvest', purpose: 'Gather and share an annual surplus', years: 100, replaces: null,
  workers: [{ resident: 'bryn', effort: 20 }, { resident: 'ari', effort: 20 }], activity: { kind: 'produce', resource: 'food' },
};

test('one-thousand-year histories retain, renew, or decline resident-invented practices', () => {
  const run = (cooperate: boolean) => {
    const start = initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1', { days: 3, residents: {}, chronicle: setup });
    const history: Scene[] = [baseline(start)];
    let sawClearedConsent = false;
    while (history.at(-1)!.minute < start.horizon) {
      const previous = history.at(-1)!;
      const next = previous.number + 1;
      const { journal, turns } = prepareScene(previous.state, next);
      const world = journal.world.chronicle!;
      const work = world.practices['practice:s1:decision:bryn'];
      if (world.year === 25 && work?.recorded && work.status === 'offered' && work.accepted.length === 0) sawClearedConsent = true;
      const decisions = turns.map(turn => {
        let choice: ChronicleAction | null = null;
        if (world.year === 0 && turn.actor === 'bryn') choice = practice;
        if (work?.status === 'offered' && !work.accepted.includes(turn.actor) && ['ari', 'bryn'].includes(turn.actor)) {
          choice = { kind: cooperate ? 'accept' : 'decline', practice: work.id, revision: work.revision };
        }
        if (world.year === 2 && turn.actor === 'dara' && work?.status === 'active') choice = {
          kind: 'offer', title: 'Teach the practice', purpose: 'Leave evidence of how the harvest work is coordinated', years: 1,
          workers: [{ resident: 'dara', effort: 10 }], activity: { kind: 'transmit', target: work.id }, replaces: null,
        };
        return { ...turn, result: { attempts: [], envelope: decision('Review current conditions.', [], { chronicle: choice }) } };
      });
      history.push(runScene(previous.state, next, { decisions, routines: false, rulings: {} }).scene);
    }
    assert.equal(history.at(-1)!.minute, 1000 * chronicleYearMinutes);
    assert.equal(compareReplays(history).valid, true);
    return { world: history.at(-1)!.state.chronicle!, instances: history.length, sawClearedConsent };
  };
  const cooperation = run(true), refusal = run(false);
  assert.equal(cooperation.sawClearedConsent, true);
  assert.ok(cooperation.instances < 130);
  assert.ok(cooperation.world.practices['practice:s1:decision:bryn'].effectiveYears > 500);
  assert.equal(refusal.world.practices['practice:s1:decision:bryn'].effectiveYears, 0);
  assert.notEqual(cooperation.world.totalShortage, refusal.world.totalShortage);
});

test('year-scale live dispatch, exact consent and export use the normal server orchestration', async () => {
  const store = new Store(':memory:');
  try {
    const provider = new Provider(store, { envKey: sentinel, transport: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.text.format.name !== 'civil_chronicle_resident_v1') return fakeResponses(url, init);
      const view = JSON.parse(body.input) as ReturnType<typeof chronicleView>;
      const offer = view.practices.find(practice => practice.status === 'offered' && practice.terms.workers.some(worker => worker.resident === view.actor));
      const action: ChronicleAction | null = view.year === 0 && view.actor === 'bryn' ? practice
        : offer && !offer.accepted.includes(view.actor) ? { kind: 'accept', practice: offer.id, revision: offer.revision } : null;
      return structured(decision('Review current conditions.', [], { chronicle: action }));
    } });
    await provider.test('probe');
    const simulation = new Simulation(store, provider);
    const run = simulation.create({ label: 'Generations', mode: 'live', engine: 'emergent-v1', seed: 'river-042', variant: 'riverbank', cap: 80,
      rules: [], policy: 'selective', setup: { days: 3, residents: {}, chronicle: { ...setup, years: 100 } } });
    const viewer = randomUUID();
    for (let i = 0; !simulation.projection(run.id).complete; i++) {
      const result = await simulation.step(run.id, viewer, i + 1, i, false);
      assert.equal(result.blocked, false);
    }
    const report = simulation.projection(run.id);
    assert.equal(report.world.chronicle!.year, 100);
    assert.ok(report.events.some(event => event.title === 'Practice enacted' && event.minute === chronicleYearMinutes));
    assert.ok(report.events.some(event => event.title === 'Generational succession'));
    assert.equal(simulation.replay(run.id).valid, true);
    const imported = importRecording(store, simulation.export(run.id));
    assert.equal(simulation.projection(imported.id).hash, report.hash);
    assert.ok(providerSchema('chronicle_resident').required?.includes('chronicle'));
  } finally { store.close(); }
});
