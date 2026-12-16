import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { apiMaxOutput, apiRates, apiReserve, apiSchema, ClaudeApi, schemaLimits } from '../packages/agency/claude-api.ts';
import { planPace, Provider, providerSchema, settlementShapes, shapeName } from '../packages/agency/provider.ts';
import type { Inference } from '../packages/agency/provider.ts';
import { Store } from '../packages/store/index.ts';
import { buildServer } from '../apps/server/index.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import { studyAgents } from './fixtures/settlement-study-agents.ts';
import { runSettlementStudy } from './evals/settlement-study.ts';

const haiku = 'claude-haiku-5-5', sonnet = 'claude-sonnet-5-5', key = 'sk-ant-test-0123456789abcdef';
const world = { events: [], note: '', corrections: null };
type Node = Record<string, any>;
type Sent = { url: string; headers: Record<string, string>; body: Node };
type Reply = { status?: number; headers?: Record<string, string>; body?: unknown };
const usage = { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 200, output_tokens: 50, output_tokens_details: { thinking_tokens: 10 } };
const message = (value: unknown, extra: Node = {}): Reply => ({ body: { type: 'message', model: haiku, stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: JSON.stringify(value) }], usage, ...extra } });
const failure = (status: number, type: string, text = 'no', headers = {}, details?: unknown): Reply => ({ status, headers, body: { type: 'error', error: { type, message: text, details } } });
const fake = (reply: (sent: Sent, index: number) => Reply | Promise<Reply>) => {
  const sent: Sent[] = [];
  const transport = (async (url: unknown, init: RequestInit) => {
    sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const { status = 200, headers = {}, body } = await reply(sent.at(-1)!, sent.length - 1);
    return new Response(JSON.stringify(body), { status, headers: { 'request-id': 'req_test1', ...headers } });
  }) as typeof fetch;
  return { transport, sent };
};
const never = (async () => { throw new Error('OpenAI was called.'); }) as unknown as typeof fetch;
const build = (reply: Parameters<typeof fake>[0], options: Node = {}, store = new Store(':memory:')) => {
  const { transport, sent } = fake(reply);
  return { store, sent, provider: new Provider(store, { transport: never, anthropic: { key, transport, backoff: [1, 1, 1], ...options } }) };
};
const ask = (provider: Provider, options: Node = {}, binding = 'w') => provider.infer('world_turn', null, binding, 'Be the world.', { year: 1 }, () => true, true, { model: haiku, route: 'api', ...options });
const rows = (store: Store) => store.db.prepare('SELECT * FROM attempts ORDER BY id').all() as Node[];

/** What a model answering under the converted schema would write for this value: "" or nothing where it may not write null. */
function wire(value: any, node: Node): any {
  const side = node.anyOf ? node.anyOf[0] : node;
  if (Array.isArray(value)) return value.map(item => wire(item, side.items));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([name, item]) => {
    const child = side.properties[name];
    if (item !== null || child.anyOf || child.enum) return [[name, wire(item, child)]];
    return side.required.includes(name) ? [[name, '']] : [];
  }));
}

/** The offline residents leave some null fields out, which the contract forgives; a model held to the schema writes them. */
function complete(value: any, node: Node): any {
  const side = node.anyOf ? node.anyOf[0] : node;
  if (Array.isArray(value)) return value.map(item => complete(item, side.items));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(side.properties as Node).map(([name, child]) => [name, complete(value[name] ?? null, child)]));
}

const kinds = [...settlementShapes, 'world_terrain', 'probe'] as Inference[];
for (const kind of kinds) test('the API accepts every keyword of the ' + kind + ' schema, within its limits', () => {
  const { schema } = apiSchema(providerSchema(kind));
  const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'enum', 'const', 'anyOf', 'pattern', 'description']);
  let unions = 0, optional = 0;
  const walk = (node: Node) => {
    for (const word of Object.keys(node)) assert.ok(allowed.has(word), word);
    if (node.anyOf || Array.isArray(node.type)) unions++;
    if (node.anyOf) assert.deepEqual(Object.keys(node).filter(word => word !== 'anyOf' && word !== 'description'), []);
    if (node.minItems !== undefined) assert.ok(node.minItems <= 1);
    if (node.pattern) assert.doesNotMatch(node.pattern, /\(\?|\{|\\b/);
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false);
      optional += Object.keys(node.properties).length - node.required.length;
    }
    for (const child of [...Object.values(node.properties ?? {}) as Node[], ...(node.items ? [node.items] : []), ...(node.anyOf ?? [])]) walk(child);
  };
  walk(schema);
  assert.ok(unions <= schemaLimits.unions, unions + ' unions');
  assert.ok(optional <= schemaLimits.optional, optional + ' optional');
});

test('nulls the API cannot be offered come back, and bounds it refuses are described', () => {
  const item = z.strictObject({ id: z.string().min(1).max(9).regex(/^[a-z]{1,9}$/).nullable(), text: z.string().max(5).nullable(), list: z.array(z.string()).nullable(), pick: z.enum(['One Way', 'none']).nullable(), yes: z.boolean().nullable() });
  const shape = z.strictObject(Object.fromEntries(Array.from({ length: 8 }, (_, index) => ['p' + index, item])));
  const { schema, decode } = apiSchema(z.toJSONSchema(shape));
  const sent = schema.properties!.p0;
  assert.deepEqual(sent.properties!.id, { type: 'string', pattern: '^([a-z]+)?$', description: '{minLength: 1, maxLength: 9, pattern: "^[a-z]{1,9}$"} Write "" for null.' });
  assert.deepEqual(sent.properties!.pick, { enum: ['One Way', 'none', null] });
  assert.deepEqual(sent.properties!.yes, { enum: [true, false, null] });
  const blank = { id: null, text: null, list: null, pick: null, yes: null }, full = { id: 'ab', text: '', list: [], pick: 'One Way', yes: false };
  const value = Object.fromEntries(Array.from({ length: 8 }, (_, index) => ['p' + index, index % 2 ? blank : full]));
  const written = wire(value, schema);
  assert.notDeepEqual(written, value);
  assert.deepEqual(decode(written), value);
  assert.deepEqual((decode({ p0: { ...full, pick: 'one way' } }) as Node).p0.pick, 'One Way');
  assert.throws(() => apiSchema(z.toJSONSchema(z.strictObject(Object.fromEntries(Array.from({ length: 60 }, (_, index) => ['q' + index, z.object({}).strict().nullable()]))))), /more nullable fields/);
});

test('an API call sends the plan route’s request and records real cost, the flat pace, route, strategy and line', async () => {
  const { store, sent, provider } = build(() => message(wire(world, apiSchema(providerSchema('world_turn')).schema)));
  const result = await ask(provider, { strategy: 'plain', line: 2, effort: 'none' });
  assert.deepEqual(result.ok && result.value, world);
  const { url, headers, body } = sent[0];
  assert.deepEqual([url, headers['x-api-key'], headers['anthropic-version']], ['https://api.anthropic.com/v1/messages', key, '2026-10-21']);
  assert.deepEqual([body.model, body.max_tokens, body.thinking, body.output_config.effort, body.messages], [haiku, 16_000, { type: 'adaptive' }, 'low', [{ role: 'user', content: '{"year":1}' }]]);
  assert.deepEqual(body.system, [{ type: 'text', text: 'Be the world.' }]);
  assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: apiSchema(providerSchema('world_turn')).schema });
  const [row] = rows(store), cost = Math.ceil(100 * .1 + 200 * .125 + 900 * .01 + 50 * .5);
  assert.deepEqual([row.status, row.route, row.strategy, row.line, row.cost, row.notional, row.pace, row.input, row.cached, row.output, row.reasoning, row.request_id, row.effort],
    ['accepted', 'api', 'plain', 2, cost, cost, planPace('world'), 1200, 900, 50, 10, 'req_test1', 'low']);
  assert.equal(store.usage(null).confirmed, cost);
});

test('a resident’s instructions are marked for the cache; a long Haiku prompt is priced on the dearer card', async () => {
  const { store, sent, provider } = build(() => message({}, { usage: { input_tokens: 100_001, output_tokens: 10 } }));
  await provider.infer('resident_turn', null, 'r', 'Be a resident.', {}, () => true, true, { model: haiku, route: 'api' });
  assert.deepEqual(sent[0].body.system[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual([rows(store)[0].status, rows(store)[0].cost], ['invalid_response', Math.ceil(100_001 * .5 + 10 * 2.5)]);
});

test('neither route stands in for the other, and an unpriced or foreign model is refused before any call', async () => {
  const api = build(() => message(world)), bare = new Provider(new Store(':memory:'), { transport: never, plan: { query: async function* () { throw new Error('The plan was called.'); } } });
  const code = async (provider: Provider, options: Node) => { const result = await ask(provider, options); return result.ok ? 'ok' : result.code; };
  assert.equal(await code(api.provider, { route: undefined }), 'disconnected');
  assert.equal(await code(api.provider, { route: 'plan' }), 'disconnected');
  assert.equal(await code(bare, {}), 'disconnected');
  assert.equal(await code(new Provider(new Store(':memory:'), { transport: never, anthropic: { key: ' ' } }), {}), 'disconnected');
  assert.equal(await code(api.provider, { model: 'claude-opus-4-8' }), 'model_unavailable');
  assert.equal(await code(api.provider, { model: 'gpt-5.4-mini-2026-03-17' }), 'model_unavailable');
  assert.equal(api.sent.length, 0);
});

test('throttling and overload are waited out, honouring retry-after', async () => {
  const replies = [failure(429, 'rate_limit_error', 'slow', { 'retry-after': '0.05' }), failure(529, 'overloaded_error'), failure(500, 'api_error'), message(world)];
  const { store, sent, provider } = build((_, index) => replies[index]);
  const started = Date.now(), result = await ask(provider);
  assert.deepEqual([result.ok, sent.length, rows(store).length], [true, 4, 1]);
  assert.ok(Date.now() - started >= 50);
  const long = build(() => failure(429, 'rate_limit_error', 'slow', { 'retry-after': '3600' })), stopped = await ask(long.provider);
  assert.deepEqual([!stopped.ok && stopped.code, !stopped.ok && stopped.retryMs, long.sent.length, rows(long.store).length], ['rate_limit', 3_600_000, 1, 0]);
});

test('a bad key, an empty account or a refused request leaves no attempt, so the run can resume', async () => {
  for (const [reply, code] of [[failure(401, 'authentication_error'), 'unauthorized'], [failure(403, 'permission_error'), 'denied'], [failure(402, 'billing_error'), 'quota'],
    [failure(429, 'rate_limit_error', 'cap', {}, { error_code: 'enforced_spend_limit_reached' }), 'quota'], [failure(404, 'not_found_error'), 'model_unavailable'], [failure(400, 'invalid_request_error', 'Schema is too complex for compilation.'), 'model_unavailable']] as const) {
    const { store, sent, provider } = build(() => reply), result = await ask(provider);
    assert.deepEqual([!result.ok && result.code, result.attempts, sent.length, store.usage(null).attempted], [code, [], 1, 0]);
    if (reply.status === 400) assert.match(!result.ok ? result.detail : '', /HTTP 400.*too complex/);
  }
});

test('a refusal, a cut-off answer, another model’s answer and a lost connection are recorded as what they are', async () => {
  for (const [extra, code] of [[{ stop_reason: 'refusal' }, 'refused'], [{ stop_reason: 'max_tokens' }, 'incomplete'], [{ model: sonnet }, 'invalid_response']] as const) {
    const { store, provider } = build(() => message(world, extra)), result = await ask(provider);
    assert.deepEqual([!result.ok && result.code, result.attempts.length, rows(store)[0].cost! > 0], [code, 1, true]);
  }
  const { store, provider } = build(() => { throw new Error('socket ' + key); }), result = await ask(provider);
  // The charge is unknown, so the whole reservation stays held.
  assert.deepEqual([!result.ok && result.code, rows(store)[0].cost, store.usage(null).reserved > apiMaxOutput * apiRates[haiku].output], ['network', null, true]);
});

test('the installation’s dollars guard an API call by its real price; the run’s own cap counts the flat pace', async () => {
  const { store, provider, sent } = build(() => message(world, { model: 'claude-fable-5-2' }));
  store.nextBudget(100, 500_000);
  assert.ok(apiReserve(0, apiRates['claude-fable-5-2']) > 500_000);
  const refused = await ask(provider, { model: 'claude-fable-5-2' });
  assert.deepEqual([!refused.ok && refused.code, sent.length], ['spend_budget', 0]);
  store.nextBudget(100, 5_000_000);
  const run = store.create({ label: 'r', mode: 'live', seed: 's', cap: 100, spendCap: 100_000 } as unknown as Parameters<Store['create']>[0], [{ number: 0, minute: 0, hash: 'h', state: {}, events: [], input: {} } as unknown as Parameters<Store['create']>[1][0]]);
  const id = store.reserve(run.id, 'world', 'b', 700_000, { pace: 20_000, route: 'api' });
  assert.equal(store.runSpend(run.lineage), 20_000);
  store.settle(id, { status: 'accepted', cost: 250_000, notional: 250_000, pace: planPace('world') });
  assert.deepEqual([store.runSpend(run.lineage), store.purposeSpend(run.lineage).world.spend, store.bucketSpend(run.lineage)[''].spend, store.usage(null).confirmed], [planPace('world'), planPace('world'), planPace('world'), 250_000]);
  assert.deepEqual(Object.entries(store.attemptsForRun(run.id)[0]).filter(([name]) => ['route', 'strategy', 'line'].includes(name)), [['route', 'api'], ['strategy', null], ['line', null]]);
});

test('API calls in flight stay under their own limit, sixteen unless told otherwise', async () => {
  let active = 0, peak = 0;
  const { provider } = build(async () => { peak = Math.max(peak, ++active); await new Promise(done => setTimeout(done, 5)); active--; return message(world); });
  await Promise.all(Array.from({ length: 40 }, (_, index) => ask(provider, {}, 'w' + index)));
  assert.equal(peak, 16);
});

test('the key never reaches a log, a row, an error or a thrown message', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'civil-api-test-')), log = join(folder, 'calls.jsonl');
  try {
    const replies = [message({ ...world, note: key }), failure(400, 'invalid_request_error', 'bad ' + key), failure(401, 'authentication_error', key, { 'request-id': 'req_' + key }), message(world)];
    const { store, provider } = build((_, index) => { if (index === 4) throw new Error(key); return replies[index]; }, { log });
    const seen: unknown[] = [];
    for (let index = 0; index < 5; index++) seen.push(await ask(provider, {}, 'w' + index));
    assert.deepEqual(seen.map(item => (item as Node).ok), [false, false, false, true, false]);
    const everything = JSON.stringify([seen, rows(store), provider.status(), provider.api]) + inspect(provider, { depth: 9, showHidden: true }) + readFileSync(log, 'utf8');
    assert.ok(!everything.includes(key));
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 5);
    assert.throws(() => new ClaudeApi({ key: 'sk-ant-bad\nkey' }), (thrown: unknown) => thrown instanceof Error && !thrown.message.includes('sk-ant'));
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('the public server and its visitors can never use a Claude API key', () => {
  assert.throws(() => buildServer({ database: ':memory:', public: { origin: 'https://civil.example.com' }, anthropic: { key } }), /never takes a Claude API key/);
  assert.throws(() => new Provider(new Store(':memory:'), { anthropic: { key }, owner: { id: 'v', spendCap: () => 1, parallelCap: 1, gate: () => null } }), /never uses a server-side/);
});

test('every answer of an offline run fits the API’s schema and comes back unchanged', async () => {
  const offline = settlementTransport(studyAgents), named = new Map(kinds.map(kind => [shapeName(kind) as string, kind])), checked: Record<string, number> = {}, problems: string[] = [];
  const transport = (async (url: string, init: RequestInit) => {
    const response = await offline(url, init), name = init.body ? JSON.parse(String(init.body)).text?.format?.name : undefined, kind = named.get(name);
    if (!kind) return response;
    const data = await response.clone().json() as Node, value = complete(JSON.parse(data.output.flatMap((item: Node) => item.content ?? []).find((item: Node) => item.type === 'output_text').text), providerSchema(kind));
    // Collected, not thrown: the provider would take an exception here for a lost connection.
    try {
      const { schema, decode } = apiSchema(providerSchema(kind)), written = wire(value, schema);
      z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]).parse(written);
      assert.deepEqual(decode(written), value);
    } catch (problem) { problems.push(kind + ': ' + (problem as Error).message.slice(0, 500)); }
    checked[kind] = (checked[kind] ?? 0) + 1;
    return response;
  }) as typeof fetch;
  const result = await runSettlementStudy({ seeds: ['api'], years: 4, maxDollars: 5, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: true, database: ':memory:', transport });
  assert.deepEqual(problems.slice(0, 3), []);
  assert.equal(result.runs[0].complete, true);
  assert.ok(checked.resident_turn > 5 && checked.world_turn > 0, JSON.stringify(checked));
});

test('an older ledger opens read-only without the new columns and gains them when opened to write', () => {
  const folder = mkdtempSync(join(tmpdir(), 'civil-api-test-')), file = join(folder, 'old.sqlite');
  try {
    new Store(file).close();
    const old = new DatabaseSync(file);
    for (const name of ['route', 'strategy', 'line']) old.exec('ALTER TABLE attempts DROP COLUMN ' + name);
    old.close();
    const reader = new Store(file, { readOnly: true });
    assert.deepEqual(reader.attemptsForRun('none'), []);
    reader.close();
    const writer = new Store(file);
    writer.reserve(null, 'world', 'b', 1, { route: 'plan', strategy: 'plain', line: 0 });
    assert.deepEqual([rows(writer)[0].route, rows(writer)[0].strategy, rows(writer)[0].line], ['plan', 'plain', 0]);
    writer.close();
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
