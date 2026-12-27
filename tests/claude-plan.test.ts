import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planEnvironment, planModel, setAside } from '../packages/agency/claude-plan.ts';
import type { PlanMessage, PlanQuery } from '../packages/agency/claude-plan.ts';
import { planPace, Provider, providerSchema, settlementShapes, shapeName } from '../packages/agency/provider.ts';
import type { Inference } from '../packages/agency/provider.ts';
import { Store } from '../packages/store/index.ts';
import { buildServer } from '../apps/server/index.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import { studyAgents } from './fixtures/settlement-study-agents.ts';
import { onlyPlan, parseModels } from './evals/plan-models.ts';
import { runSettlementStudy } from './evals/settlement-study.ts';

const haiku = 'claude-haiku-5-5', sonnet = 'claude-sonnet-5-5';
const used = (model: string) => ({ [model]: { inputTokens: 100, cacheReadInputTokens: 900, cacheCreationInputTokens: 200, outputTokens: 50, thinkingTokens: 10 } });
const answer = (model: string, value: unknown): PlanMessage => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, structured_output: value, modelUsage: used(model), total_cost_usd: .0123 });
const refusal = (error: string): PlanMessage[] => [{ type: 'assistant', error }, { type: 'result', subtype: 'success', is_error: true, modelUsage: {}, total_cost_usd: 0 }];
type Sent = Parameters<PlanQuery>[0];
const fake = (reply: (request: Sent, index: number) => PlanMessage[] | Promise<PlanMessage[]>) => {
  const sent: Sent[] = [];
  const query: PlanQuery = async function* (request) { sent.push(request); yield* await reply(request, sent.length - 1); };
  return { query, sent };
};
const world = { events: [], note: '', corrections: null };
const ask = (provider: Provider, binding = 'w', model = haiku) => provider.infer('world_turn', null, binding, 'Be the world.', { year: 1 }, () => true, true, { model });

test('Claude names resolve and the SDK process never sees an API key or the host session', () => {
  assert.equal(planModel('sonnet'), sonnet);
  assert.equal(planModel(haiku), haiku);
  assert.equal(planModel('gpt-5.4-mini-2026-03-17'), null);
  const env = planEnvironment({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'x', ANTHROPIC_BASE_URL: 'x', OPENAI_API_KEY: 'x', CLAUDECODE: '1' });
  assert.deepEqual(Object.keys(env).filter(name => /ANTHROPIC|OPENAI|CLAUDECODE/.test(name)), []);
  assert.equal(env.HOME, '/h');
});

test('a plan call sends only our prompt and schema, and records zero real cost with its notional cost and tokens', async () => {
  const store = new Store(':memory:'), { query, sent } = fake(() => [answer(haiku, world)]);
  const provider = new Provider(store, { plan: { query }, transport: async () => { throw new Error('OpenAI was called.'); } });
  assert.equal((await ask(provider)).ok, true);
  const options = sent[0].options;
  assert.equal(sent[0].prompt, '{"year":1}');
  assert.equal(options.systemPrompt, 'Be the world.\n\n' + setAside);
  // No connector of the account's (mail, files) can be offered to a resident.
  assert.deepEqual([options.strictMcpConfig, options.mcpServers, (options.env as Record<string, string>).ENABLE_CLAUDEAI_MCP_SERVERS], [true, {}, 'false']);
  assert.deepEqual([options.tools, options.settingSources, options.persistSession, options.model, options.effort], [[], [], false, haiku, 'low']);
  assert.deepEqual(options.outputFormat, { type: 'json_schema', schema: providerSchema('world_turn') });
  const db = (store as unknown as { db: { prepare(sql: string): { get(): Record<string, unknown> } } }).db;
  const row = db.prepare('SELECT * FROM attempts').get();
  assert.deepEqual([row.status, row.billing, row.cost, row.notional, row.input, row.cached, row.output, row.reasoning, row.model], ['accepted', 'plan', 0, 12300, 1200, 900, 50, 10, haiku]);
  assert.deepEqual([row.route, row.turns], ['plan', 1]);
  assert.equal(row.pace, planPace('world'));
  assert.deepEqual([store.usage(null).confirmed, store.usage(null).reserved], [0, 0]);
});

test('a turn the engine would send without reasoning goes out at low effort, never with thinking turned off', async () => {
  const { query, sent } = fake(() => [answer(sonnet, world)]), provider = new Provider(new Store(':memory:'), { plan: { query } });
  await provider.infer('world_turn', null, 'w', 'Be the world.', {}, () => true, true, { model: sonnet, effort: 'none' });
  assert.deepEqual([sent[0].options.thinking, sent[0].options.effort], [{ type: 'adaptive' }, 'low']);
});

test('an answer outside the contract is refused and recorded', async () => {
  const store = new Store(':memory:'), provider = new Provider(store, { plan: { query: fake(() => [answer(haiku, { events: 'none' })]).query } });
  const result = await ask(provider);
  assert.equal(!result.ok && result.code, 'invalid_response');
  assert.equal(result.attempts.length, 1);
});

test('an answer another model gave is refused', async () => {
  const provider = new Provider(new Store(':memory:'), { plan: { query: fake(() => [answer(sonnet, world)]).query } });
  const result = await ask(provider);
  assert.equal(!result.ok && result.code, 'invalid_response');
});

test('throttling waits and retries; a spent plan or missing login leaves no attempt, so the run can resume', async () => {
  const store = new Store(':memory:');
  const busy = fake((_, index) => index < 2 ? refusal('rate_limit') : [answer(haiku, world)]);
  const provider = new Provider(store, { plan: { query: busy.query, backoff: [1, 1, 1] } });
  const result = await ask(provider);
  assert.deepEqual([result.ok, busy.sent.length, result.attempts.length, store.usage(null).attempted], [true, 3, 1, 1]);
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const spent = fake(() => [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'seven_day' } }, ...refusal('rate_limit')]);
  const login = fake(() => refusal('authentication_failed'));
  for (const [source, code] of [[spent, 'plan_limit'], [login, 'plan_login']] as const) {
    const fresh = new Store(':memory:'), stopped = await ask(new Provider(fresh, { plan: { query: source.query, backoff: [1] } }));
    assert.deepEqual([!stopped.ok && stopped.code, stopped.attempts.length, source.sent.length, fresh.usage(null).attempted], [code, 0, 1, 0]);
    if (code === 'plan_limit') assert.ok(!stopped.ok && stopped.retryMs! > 3_500_000);
  }
});

test('the plan keeps the latest rate-limit info it was told', async () => {
  const info = { status: 'allowed', unifiedWindows: { seven_day: { utilization: .04, resetsAt: 1797706800 } } };
  const provider = new Provider(new Store(':memory:'), { plan: { query: fake(() => [{ type: 'rate_limit_event', rate_limit_info: info }, answer(haiku, world)]).query } });
  assert.equal(provider.plan!.lastLimit, null);
  await ask(provider);
  assert.deepEqual(provider.plan!.lastLimit, info);
  assert.ok(Date.parse(provider.plan!.lastLimitAt!) > 0);
});

test('plan calls in flight stay under their own limit', async () => {
  let active = 0, peak = 0;
  const { query } = fake(async () => { peak = Math.max(peak, ++active); await new Promise(done => setTimeout(done, 10)); active--; return [answer(haiku, world)]; });
  const provider = new Provider(new Store(':memory:'), { plan: { query, parallel: 3 } });
  await Promise.all(Array.from({ length: 10 }, (_, index) => ask(provider, 'w' + index)));
  assert.equal(peak, 3);
});

test('the public server and its visitors can never use this machine’s plan', () => {
  assert.throws(() => buildServer({ database: ':memory:', public: { origin: 'https://civil.example.com' }, plan: {} }), /never uses this machine/);
  assert.throws(() => new Provider(new Store(':memory:'), { plan: {}, owner: { id: 'v', spendCap: () => 1, parallelCap: 1, gate: () => null } }), /never uses this machine/);
});

test('models are chosen per purpose, from flags over the environment', () => {
  const models = parseModels('resident=sonnet', { CIVIL_MODEL_RESIDENT: 'opus', CIVIL_MODEL_WORLD: 'haiku', CIVIL_MODEL_NARRATOR: 'haiku' });
  assert.deepEqual(models, { resident: sonnet, world: haiku, narrator: haiku });
  assert.equal(onlyPlan(models), true);
  assert.equal(onlyPlan({ resident: sonnet }), false);
  assert.throws(() => parseModels('villager=haiku', {}), /--models takes/);
});

test('a whole run plays on the plan with no OpenAI key, per-purpose models and a call log', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'civil-plan-test-')), log = join(folder, 'run.plan.jsonl');
  try {
    // The fake SDK answers with the offline study residents: the request is put to the fixture transport in OpenAI's form.
    const transport = settlementTransport(studyAgents);
    const names = new Map(([...settlementShapes, 'world_terrain', 'probe'] as Inference[]).map(kind => [JSON.stringify(providerSchema(kind)), shapeName(kind)]));
    const { query, sent } = fake(async ({ prompt, options }) => {
      const schema = (options.outputFormat as { schema: unknown }).schema;
      const response = await transport('https://api.openai.com/v1/responses', { method: 'POST', body: JSON.stringify({ model: options.model, instructions: options.systemPrompt, input: prompt,
        text: { format: { type: 'json_schema', name: names.get(JSON.stringify(schema)), strict: true, schema } } }) });
      const body = await response.json() as { output: { type: string; content: { type: string; text: string }[] }[] };
      const text = body.output.flatMap(item => item.content ?? []).find(item => item.type === 'output_text')!.text;
      return [answer(String(options.model), JSON.parse(text))];
    });
    const result = await runSettlementStudy({ seeds: ['plan'], years: 3, maxDollars: 5, repeats: 1, variantSeat: null, scenario: 'riverbank', live: true, parallel: false, narrator: true, database: join(folder, 'run.sqlite'),
      models: parseModels('resident=sonnet,world=haiku,narrator=haiku', {}), plan: { query, log } });
    const [run] = result.runs;
    assert.deepEqual([run.complete, run.verified, run.spend], [true, true, 0]);
    assert.ok(run.notional > 0);
    const asked = new Set(sent.map(request => names.get(JSON.stringify((request.options.outputFormat as { schema: unknown }).schema)) + ' ' + request.options.model));
    assert.ok(asked.has(shapeName('resident_turn') + ' ' + sonnet) && asked.has(shapeName('world_terrain') + ' ' + haiku) && asked.has(shapeName('world_turn') + ' ' + haiku), [...asked].join(', '));
    const lines = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines.filter(line => line.event === 'call').length, sent.length);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
