import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Provider, providerSchema, settlementReserve, settlementShapes, shapeLimits } from '../packages/agency/provider.ts';
import { model } from '../packages/contracts/index.ts';
import type { World } from '../packages/contracts/index.ts';
import { initialWorld } from '../packages/scenarios/index.ts';
import { Journal, reduce, worldHash } from '../packages/sim/journal.ts';
import { Store, StoreError } from '../packages/store/index.ts';
import { sentinel } from './fixtures/responses.ts';

const emptyTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
function reply(value: unknown, reasoning = 400) {
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
    usage: { input_tokens: 6000, input_tokens_details: { cached_tokens: 2000 }, output_tokens: 1500, output_tokens_details: { reasoning_tokens: reasoning } } },
  { headers: { 'x-request-id': 'req_settlement' } });
}
function strictEverywhere(schema: unknown, path = '$'): string[] {
  if (!schema || typeof schema !== 'object') return [];
  const node = schema as Record<string, unknown>;
  const problems: string[] = [];
  if (node.type === 'object' && node.properties) {
    const keys = Object.keys(node.properties as object).sort();
    if (node.additionalProperties !== false) problems.push(path + ' allows extra properties');
    if (JSON.stringify(((node.required as string[]) ?? []).slice().sort()) !== JSON.stringify(keys)) problems.push(path + ' has optional properties');
  }
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) value.forEach((item, index) => problems.push(...strictEverywhere(item, path + '.' + key + '[' + index + ']')));
    else if (value && typeof value === 'object') problems.push(...strictEverywhere(value, path + '.' + key));
  }
  return problems;
}

test('settlement-v1 provider shapes are strict, input-capped at 40 KB and size output for reasoning', () => {
  for (const kind of settlementShapes) {
    assert.deepEqual(strictEverywhere(providerSchema(kind)), [], kind);
    const limits = shapeLimits(kind);
    assert.equal(limits.input, 40_000);
    assert.equal(limits.output, limits.visible + limits.reasoning, kind);
    assert.ok(limits.reasoning > 0);
  }
  assert.equal(shapeLimits('resident').input, 16_000, 'legacy shapes keep their 16 KB cap');
  assert.equal(settlementReserve(35_000, 2500), Math.ceil((35_000 / 3.5 + 256) * .75 + 2500 * 4.5));
});

test('a 30 KB view passes the settlement cap but not the legacy cap; reasoning tokens reach the ledger', async () => {
  const store = new Store(':memory:');
  const bodies: Record<string, unknown>[] = [];
  const provider = new Provider(store, { envKey: sentinel, concurrency: 4, transport: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    return reply(emptyTurn);
  } });
  const view = { padding: 'x'.repeat(30_000) };
  const legacy = await provider.infer('resident', null, 'legacy', 'Test.', view, () => true);
  assert.equal(legacy.ok, false);
  assert.equal(bodies.length, 0);
  const turn = await provider.infer('resident_turn', null, 'turn', 'Test.', view, () => true, true, { bucket: 'era-0' });
  assert.equal(turn.ok, true);
  assert.equal(bodies[0].max_output_tokens, 2500);
  assert.equal(provider.parallel, 4);
  const [row] = store.db.prepare('SELECT purpose,reasoning,bucket,model,cost FROM attempts').all() as Record<string, unknown>[];
  assert.deepEqual({ ...row }, { purpose: 'resident', reasoning: 400, bucket: 'era-0', model, cost: Math.ceil(4000 * .75 + 2000 * .075 + 1500 * 4.5) });
  store.close();
});

test('model is chosen per purpose and an unpriced model is refused before any attempt', async () => {
  const store = new Store(':memory:');
  let calls = 0;
  const provider = new Provider(store, { envKey: sentinel, transport: async () => { calls++; return reply({ events: [], note: '', corrections: null }); } });
  const refused = await provider.infer('world_turn', null, 'w', 'Test.', {}, () => true, true, { model: 'gpt-unpriced' });
  assert.equal(refused.ok, false);
  assert.equal(calls, 0);
  assert.equal((await provider.infer('world_turn', null, 'w2', 'Test.', {}, () => true, true, { model })).ok, true);
  assert.equal(store.usage(null).purposes.world, 1);
  store.close();
});

test('a per-run dollar cap is checked in reserve() and world purposes share the non-resident allowance', () => {
  const store = new Store(':memory:');
  const world = initialWorld('cap-test');
  const scene = { number: 0, minute: 0, hash: worldHash(world), state: world, events: [], input: { decisions: [], rulings: {}, routines: false } };
  const run = store.create({ label: 'Capped', mode: 'live', seed: 'cap-test', variant: 'riverbank', policy: 'selective', rules: [], cap: 30,
    engine: 'settlement-v1', spendCap: 50_000 }, [scene]);
  store.reserve(run.id, 'resident', 'r1', 40_000);
  assert.throws(() => store.reserve(run.id, 'resident', 'r2', 20_000), (failure: unknown) => failure instanceof StoreError && failure.code === 'run_spend_budget');
  assert.equal(store.usage(run.id).run?.spend, 40_000);
  for (let index = 0; index < 5; index++) store.reserve(run.id, 'world', 'w' + index, 0);
  for (let index = 0; index < 5; index++) store.reserve(run.id, 'narrator', 'n' + index, 0);
  assert.throws(() => store.reserve(run.id, 'referee', 'x', 0), (failure: unknown) => failure instanceof StoreError && failure.code === 'purpose_budget');
  assert.equal(store.raiseRunSpendCap(run.id, 90_000).run?.spendCap, 90_000);
  store.reserve(run.id, 'resident', 'r3', 20_000);
  store.close();
});

test('people, places and threads are registers that difference() and reduce() understand', () => {
  const world: World = { ...initialWorld('registers'), people: {}, places: {}, threads: {} };
  const journal = new Journal(world, 1);
  const event = journal.emit({ category: 'world', title: 'Arrival', detail: 'A person and a place appear.' }, draft => {
    draft.people!.p1 = { id: 'p1' } as never;
    draft.places!.store = { id: 'store' } as never;
  });
  assert.deepEqual(Object.keys(event.change).sort(), ['people', 'places']);
  assert.deepEqual(reduce(world, event), journal.world);
  assert.notEqual(worldHash(world), worldHash(journal.world));
});
