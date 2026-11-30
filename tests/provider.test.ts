import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Provider, providerSchema } from '../packages/agency/provider.ts';
import { model } from '../packages/contracts/index.ts';
import { Store, StoreError } from '../packages/store/index.ts';
import { fakeResponses, sentinel, structured } from './fixtures/responses.ts';

test('counts metadata and one explicit strict probe, omits key and tool state', async () => {
  const store = new Store(':memory:');
  const calls: { url: string; init?: RequestInit }[] = [];
  const adapter = new Provider(store, { transport: async (url, init) => { calls.push({ url: String(url), init }); return fakeResponses(url, init); } });
  assert.equal(calls.length, 0);
  assert.equal((await adapter.connect(sentinel, true, 'meta')).state, 'metadata_verified');
  assert.equal((await adapter.test('probe')).state, 'ready');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models/' + model);
  assert.equal(calls[1].url, 'https://api.openai.com/v1/responses');
  assert.equal(new Headers(calls[1].init?.headers).get('authorization'), 'Bearer ' + sentinel);
  assert.equal(calls[1].init?.redirect, 'error');
  const wire = JSON.parse(String(calls[1].init?.body));
  assert.equal(wire.store, false);
  assert.equal(wire.tools, undefined);
  assert.equal(wire.text.format.strict, true);
  const schema = providerSchema('resident');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), (schema.required ?? []).sort());
  assert.equal(store.usage(null).confirmed, 7650);
  assert.equal(store.usage(null).metadata, 1);
  assert.equal(JSON.stringify(store.attempts()).includes(sentinel), false);
  assert.equal(adapter.disconnect().state, 'disconnected');
  store.close();
});

test('restricted metadata can still pass inference, and refused or malformed responses stay distinct', async () => {
  const store = new Store(':memory:');
  const denied = new Provider(store, { envKey: sentinel, transport: async (url, init) => String(url).includes('/models/') ? new Response('{}', { status: 403 }) : fakeResponses(url, init) });
  assert.equal((await denied.connect(null, true, 'meta')).state, 'metadata_unverified');
  assert.equal((await denied.test('probe')).state, 'ready');
  for (const [code, mock] of [
    ['unauthorized', () => new Response('{}', { status: 401 })],
    ['model_unavailable', () => new Response('{}', { status: 404 })],
    ['quota', () => Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 })],
    ['rate_limit', () => new Response('{}', { status: 429, headers: { 'retry-after': '1' } })],
    ['provider_unavailable', () => new Response('{}', { status: 503 })],
    ['refused', () => structured(null, { type: 'refusal' })],
    ['incomplete', () => structured({}, { status: 'incomplete' })],
    ['invalid_response', () => structured({ ok: true, secret: sentinel })],
    ['invalid_response', () => Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{no' }] }] })],
  ] as const) {
    const provider = new Provider(store, { transport: async () => mock(), envKey: sentinel });
    assert.equal((await provider.test('failure-' + code)).code, code);
  }
  assert.equal(JSON.stringify(store.attempts()).includes(sentinel), false);
  store.close();
});

test('an explicit retry rechecks permission and authorization reduces the attempts to zero', async () => {
  const store = new Store(':memory:');
  let allowed = true, calls = 0;
  const provider = new Provider(store, { envKey: sentinel, transport: async () => {
    calls++; allowed = false;
    return new Response('{}', { status: 429, headers: { 'retry-after': '0' } });
  } });
  const initial = await provider.infer('probe', null, 'retry', 'probe', {}, () => allowed);
  assert.equal(initial.ok, false);
  assert.equal(calls, 1);
  await provider.infer('probe', null, 'retry2', 'probe', {}, () => false);
  assert.equal(calls, 1);
  assert.equal(store.usage(null).attempted, 1);
  store.close();
});

test('timeout and disconnected transport retain their uncertain reserve', async () => {
  const store = new Store(':memory:');
  const slow = new Provider(store, { envKey: sentinel, timeout: 20, transport: async (_url, init) => new Promise((_resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Never finished')), 250);
    init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal?.reason); });
  }) });
  assert.equal((await slow.test('timeout')).code, 'timeout');
  const broken = new Provider(store, { envKey: sentinel, transport: async () => { throw new Error('Socket ' + sentinel); } });
  assert.equal((await broken.test('network')).code, 'network');
  assert.equal(store.usage(null).attempted, 2);
  assert.ok(store.usage(null).reserved > 0);
  store.close();
});

test('the final allowance is shared by concurrent attempts and survives restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'civil-budget-')), path = join(root, 'test.sqlite');
  let store = new Store(path);
  try {
    store.nextBudget(500, 5_000_000);
    for (let index = 0; index < 499; index++) store.reserve(null, 'metadata', 'meta:' + index, 0);
    const provider = new Provider(store, { transport: fakeResponses, envKey: sentinel });
    const results = await Promise.all([provider.test('parallel-1'), provider.test('parallel-2')]);
    assert.equal(results.filter(result => result.state === 'ready').length, 1);
    assert.equal(store.usage(null).attempted, 500);
    store.close(); store = new Store(path);
    assert.throws(() => store.reserve(null, 'metadata', 'impossible', 0), (failure: unknown) => failure instanceof StoreError && failure.code === 'request_budget');
    const next = store.nextBudget(10, 100);
    assert.equal(next.attempted, 0);
    store.reserve(null, 'resident', 'pending', 99);
    assert.throws(() => store.reserve(null, 'resident', 'spend', 2), /spend/);
    assert.equal(store.attempts(next.period - 1).length, 500);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
