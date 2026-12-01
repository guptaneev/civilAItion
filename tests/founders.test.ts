import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { ChronicleAction, EmergentSetup } from '../packages/contracts/index.ts';
import { initialWorld } from '../packages/scenarios/index.ts';
import { decision } from '../packages/scenarios/scripted.ts';
import { baseline, compareReplays, prepareScene, runScene } from '../packages/sim/index.ts';
import { chronicleView } from '../packages/sim/chronicle.ts';
import { fakeResponses } from './fixtures/responses.ts';

const setup: EmergentSetup = {
  days: 3, residents: { bryn: { proficiencies: { water: 1.5 } } },
  chronicle: { years: 100, generationYears: 25, reviewYears: 25, society: 'v3' },
};
const offer: Extract<ChronicleAction, { kind: 'offer' }> = {
  kind: 'offer', title: 'Keep rainwater', purpose: 'Build a collection point and make an annual exchange.',
  activity: { kind: 'program', steps: [
    { kind: 'build', purpose: 'water' },
    { kind: 'exchange', from: 'bryn', to: 'cato', give: 'water', amount: .1, receive: 'material', payment: .1 },
  ] },
  workers: [{ resident: 'bryn', effort: 20 }], years: 1, replaces: null,
};

test('founder council links replies, enforces consent, executes programs and remembers expired work', () => {
  const history = [baseline(initialWorld('river-042', 'riverbank', 'selective', [], 'emergent-v1', setup))];
  const initial = history[0].state.chronicle!.society!.households;
  assert.equal(initial.bryn.skills.water, 1.5);
  assert.equal(initial.ari.skills.water, 1);
  assert.notDeepEqual(initial.bryn.access, initial.ari.access);
  const play = (choices: Partial<Record<keyof typeof initial, ChronicleAction>>) => {
    const { state, number } = history.at(-1)!;
    const { turns } = prepareScene(state, number + 1);
    assert.ok(Object.keys(choices).every(id => turns.some(turn => turn.actor === id)));
    const decisions = turns.map(turn => ({ ...turn, result: { attempts: [], envelope: decision('Review conditions.', [], { chronicle: choices[turn.actor] ?? null }) } }));
    const { scene } = runScene(state, number + 1, { decisions, rulings: {}, routines: false });
    history.push(scene);
    return scene;
  };

  const before = play({ bryn: offer, ari: { kind: 'say', to: ['dara'], text: 'How is your water supply?', replyTo: null } });
  const practice = 'practice:s1:decision:bryn';
  assert.equal(before.state.chronicle!.practices[practice].status, 'offered');
  assert.deepEqual(before.state.chronicle!.infrastructure, {});
  assert.deepEqual(prepareScene(before.state, 2).turns.map(turn => turn.actor), ['cato', 'dara']);
  const reply = play({
    cato: { kind: 'accept', practice, revision: 1 },
    dara: { kind: 'say', to: ['ari'], text: 'Water reserves are low.', replyTo: 'chronicle-msg:s1:decision:ari' },
  });
  assert.equal(reply.minute, before.minute);
  assert.equal(reply.state.chronicle!.practices[practice].status, 'active');
  assert.equal(reply.state.chronicle!.correspondence.at(-1)?.replyTo, 'chronicle-msg:s1:decision:ari');
  assert.deepEqual(prepareScene(reply.state, 3).turns.map(turn => turn.actor), ['ari']);
  play({});

  const worked = play({ dara: { ...offer, title: 'Record the catchment', activity: { kind: 'transmit', target: practice },
    workers: [{ resident: 'dara', effort: 20 }], years: 2 } });
  const c = worked.state.chronicle!;
  assert.equal(c.year, 1);
  assert.equal(c.practices[practice].status, 'expired');
  assert.equal(c.practices[practice].effectiveYears, 1);
  assert.deepEqual(Object.values(c.infrastructure)[0]?.owners, ['bryn']);
  assert.deepEqual(c.practices[practice].accepted, ['bryn', 'cato']);
  assert.deepEqual(c.practices[practice].terms.workers, [{ resident: 'bryn', effort: 20 }]);
  assert.ok(worked.events.some(event => event.snapshot?.kind === 'build'));
  assert.ok(worked.events.some(event => event.snapshot?.kind === 'exchange' && event.actor === 'bryn' && event.snapshot.to === 'cato'));

  while (history.at(-1)!.state.chronicle!.year < 25) play({});
  const current = history.at(-1)!.state;
  assert.equal(current.chronicle!.practices[practice].recorded, true);
  assert.ok(chronicleView(current, 'dara').archives?.some(item => item.id === practice));
  assert.deepEqual(chronicleView(current, 'dara').messages, []);
  assert.equal(compareReplays(history).valid, true);
});

test('live-only server starts without fixture saves and raises caps across a save lineage', async () => {
  const { app, store } = buildServer({ database: ':memory:', transport: fakeResponses, fixtures: false });
  try {
    const host = '127.0.0.1:4310';
    const get = (url: string) => app.inject({ url, headers: { host } });
    const session = (await get('/api/v1/session')).json();
    assert.equal(session.demo, null);
    assert.equal(session.fixtures, false);
    // Curated recordings shipped with the app are imported read-only; the live-only server has no saves of its own.
    assert.deepEqual((await get('/api/v1/saves')).json().saves.filter((save: { mode: string }) => save.mode !== 'recorded'), []);
    const headers = { host, origin: 'http://' + host, 'x-civil-session': session.token, 'content-type': 'application/json' };
    const post = (route: string, payload: object) => app.inject({ method: 'POST', url: '/api/v1' + route, headers,
      payload: { ...payload, commandId: randomUUID() } });
    const settings = { label: 'Founder verification', seed: 'river-042', policy: 'selective', variant: 'riverbank', cap: 4, engine: 'emergent-v1', setup };
    assert.notEqual((await post('/saves', { ...settings, mode: 'scripted' })).statusCode, 200);
    const created = await post('/saves', { ...settings, mode: 'live' });
    assert.equal(created.statusCode, 200, created.body);
    const { id } = created.json().result;
    const saved = (await get('/api/v1/saves/' + id + '/snapshot')).json();
    assert.equal(saved.world.chronicle.society.households.bryn.skills.water, 1.5);
    const branch = (await post('/saves/' + id + '/forks', { label: 'Branch', at: 0, mode: 'live' })).json().result;
    assert.equal((await post('/saves/' + id + '/allowance', { cap: 800 })).json().result.run.limit, 800);
    assert.equal(store.run(branch.id)?.cap, 800);
    assert.notEqual((await post('/saves/' + id + '/allowance', { cap: 200 })).statusCode, 200);
  } finally { await app.close(); }
});
