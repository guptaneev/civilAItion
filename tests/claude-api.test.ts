import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { answerTool, apiMaxOutput, apiRates, apiReserve, ClaudeApi, maxAnswers, mismatch, nudge, problemsWith } from '../packages/agency/claude-api.ts';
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
const message = (value: unknown, extra: Node = {}): Reply => ({ body: { type: 'message', model: haiku, stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'tool_use', id: 'toolu_1', name: 'StructuredOutput', input: value }], usage, ...extra } });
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

/** The offline residents leave some null fields out, which the contract forgives; a model held to the schema writes them. */
function complete(value: any, node: Node): any {
  const side = node.anyOf ? node.anyOf[0] : node;
  if (Array.isArray(value)) return value.map(item => complete(item, side.items));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(side.properties as Node).map(([name, child]) => [name, complete(value[name] ?? null, child)]));
}

const kinds = [...settlementShapes, 'world_terrain', 'probe'] as Inference[];
test('a malformed answer is sent back with its problems, a missing one is asked for, and the tries are counted', async () => {
  const wrong = message({ events: [], note: 5, corrections: null }), silent = message(null, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] });
  const { store, sent, provider } = build((_, index) => [wrong, silent, message(world)][index]);
  const result = await ask(provider), one = Math.ceil(100 * .1 + 200 * .125 + 900 * .01 + 50 * .5), [row] = rows(store);
  assert.deepEqual([result.ok && result.value, sent.length, rows(store).length], [world, 3, 1]);
  assert.deepEqual([row.turns, row.input, row.output, row.cost], [3, 3600, 150, one * 3]);
  // The model's own reply goes back untouched, thinking included; the request before it does not change.
  const last = sent[2].body.messages;
  assert.deepEqual(last.map((item: Node) => item.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.deepEqual(last[1].content, (wrong.body as Node).content);
  assert.equal(last[2].content[0].is_error, true);
  assert.equal(last[2].content[0].tool_use_id, 'toolu_1');
  assert.ok(last[2].content[0].content.startsWith(mismatch + '/note: '), last[2].content[0].content);
  assert.equal(last[4].content, nudge);
  assert.deepEqual([sent[2].body.tools, sent[2].body.system], [sent[0].body.tools, sent[0].body.system]);
  const hopeless = build(() => wrong), lost = await ask(hopeless.provider);
  assert.deepEqual([!lost.ok && lost.code, hopeless.sent.length, rows(hopeless.store)[0].turns], ['invalid_response', maxAnswers, 3]);
});

test('a throttle inside a correction is waited out; a call that breaks off there can be asked again', async () => {
  const wrong = message({});
  const waited = build((_, index) => [wrong, failure(529, 'overloaded_error'), message(world)][index]);
  assert.equal((await ask(waited.provider)).ok, true);
  assert.deepEqual([waited.sent.length, rows(waited.store).length, rows(waited.store)[0].turns], [3, 1, 2]);
  const broken = build((_, index) => index ? failure(402, 'billing_error') : wrong), result = await ask(broken.provider);
  assert.deepEqual([!result.ok && result.code, result.attempts.length, rows(broken.store)[0].cost > 0], ['network', 1, true]);
});

test('problems under an optional part name the field, not the choice of null', () => {
  const schema = { type: 'object', properties: { who: { anyOf: [{ type: 'object', properties: { id: { type: 'string', maxLength: 3 } }, required: ['id'], additionalProperties: false }, { type: 'null' }] } }, required: ['who'], additionalProperties: false };
  assert.equal(problemsWith(schema, { who: null }), null);
  assert.match(problemsWith(schema, { who: { id: 'abcd' } })!, /^\/who\/id: /);
  assert.match(problemsWith(schema, 4)!, /^root: /);
});

test('an API call sends the plan route’s request and records real cost, the flat pace, route, strategy and line', async () => {
  const { store, sent, provider } = build(() => message(world));
  const result = await ask(provider, { strategy: 'plain', line: 2, effort: 'none' });
  assert.deepEqual(result.ok && result.value, world);
  const { url, headers, body } = sent[0];
  assert.deepEqual([url, headers['x-api-key'], headers['anthropic-version']], ['https://api.anthropic.com/v1/messages', key, '2026-10-21']);
  assert.deepEqual([body.model, body.max_tokens, body.thinking, body.output_config.effort, body.messages], [haiku, 16_000, { type: 'adaptive' }, 'low', [{ role: 'user', content: '{"year":1}' }]]);
  assert.deepEqual(body.system, [{ type: 'text', text: 'Be the world.' }]);
  assert.deepEqual(body.tools, [{ ...answerTool, input_schema: providerSchema('world_turn') }]);
  assert.deepEqual([body.tool_choice, body.output_config.format], [undefined, undefined]);
  const [row] = rows(store), cost = Math.ceil(100 * .1 + 200 * .125 + 900 * .01 + 50 * .5);
  assert.deepEqual([row.status, row.route, row.strategy, row.line, row.cost, row.notional, row.pace, row.input, row.cached, row.output, row.reasoning, row.request_id, row.effort, row.turns],
    ['accepted', 'api', 'plain', 2, cost, cost, planPace('world'), 1200, 900, 50, 10, 'req_test1', 'low', 1]);
  assert.equal(store.usage(null).confirmed, cost);
});

test('a resident’s instructions are marked for the cache; a long Haiku prompt is priced on the dearer card', async () => {
  const { store, sent, provider } = build(() => message({}, { stop_reason: 'max_tokens', usage: { input_tokens: 100_001, output_tokens: 10 } }));
  await provider.infer('resident_turn', null, 'r', 'Be a resident.', {}, () => true, true, { model: haiku, route: 'api' });
  assert.deepEqual(sent[0].body.system[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual([rows(store)[0].status, rows(store)[0].cost], ['incomplete', Math.ceil(100_001 * .5 + 10 * 2.5)]);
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
    [failure(429, 'rate_limit_error', 'cap', {}, { error_code: 'enforced_spend_limit_reached' }), 'quota'], [failure(404, 'not_found_error'), 'model_unavailable'], [failure(400, 'invalid_request_error', 'tools.0: too complex'), 'model_unavailable']] as const) {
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
  assert.deepEqual(Object.entries(store.attemptsForRun(run.id)[0]).filter(([name]) => ['route', 'strategy', 'line', 'turns'].includes(name)), [['route', 'api'], ['strategy', null], ['line', null], ['turns', null]]);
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

test('the local check passes every answer of an offline run', async () => {
  const offline = settlementTransport(studyAgents), named = new Map(kinds.map(kind => [shapeName(kind) as string, kind])), checked: Record<string, number> = {}, problems: string[] = [];
  const transport = (async (url: string, init: RequestInit) => {
    const response = await offline(url, init), name = init.body ? JSON.parse(String(init.body)).text?.format?.name : undefined, kind = named.get(name);
    if (!kind) return response;
    const data = await response.clone().json() as Node, value = complete(JSON.parse(data.output.flatMap((item: Node) => item.content ?? []).find((item: Node) => item.type === 'output_text').text), providerSchema(kind));
    const found = problemsWith(providerSchema(kind), value);
    if (found) problems.push(kind + ': ' + found);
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
    for (const name of ['route', 'strategy', 'line', 'turns']) old.exec('ALTER TABLE attempts DROP COLUMN ' + name);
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
