import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { PlanMessage, PlanQuery } from '../packages/agency/claude-plan.ts';
import { providerSchema, settlementShapes, shapeName } from '../packages/agency/provider.ts';
import type { Inference } from '../packages/agency/provider.ts';
import { residentTurnSchema, verbs } from '../packages/contracts/settlement.ts';
import type { ResidentTurn, SeatAgent, SettlementSetup } from '../packages/contracts/settlement.ts';
import type { World } from '../packages/contracts/index.ts';
import type { ScriptedAgents } from '../packages/scenarios/grain-store.ts';
import { scenarioById, scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { backstoriesOf, backstoryFor, loadStrategy, residentPrompt, silentInstructions, strategyDigest, strategyNames } from '../packages/scenarios/strategies.ts';
import { agentOf, lineOf, unspoken, withoutTalk } from '../packages/sim/settlement-agents.ts';
import { currentEngine } from '../packages/sim/settlement-engine.ts';
import { defaultProfileRef, loadProfile, residentInstructionsFor } from '../packages/sim/settlement-profiles.ts';
import { exportSettlement, importSettlement } from '../packages/store/portable.ts';
import { Store } from '../packages/store/index.ts';
import { buildServer } from '../apps/server/index.ts';
import { settlementTransport } from './fixtures/settlement.ts';
import { chattyAgents, studyAgents } from './fixtures/settlement-study-agents.ts';
import { exampleObjects } from './evals/settlement-lint.ts';
import { anchoredPhrases } from './evals/settlement-gates.ts';
import type { InitiativeText } from './evals/settlement-gates.ts';

const haiku = 'claude-haiku-5-5', sonnet = 'claude-sonnet-5-5', opus = 'claude-opus-5-5';
const agent = (model: string, strategy = 'plain', route: SeatAgent['route'] = 'plan'): SeatAgent => ({ model, route, strategy });
const setupOf = (patch: Partial<SettlementSetup> = {}, scenario = 'riverbank'): SettlementSetup => ({ ...scenarioById(scenario)!.setup, years: 5, models: { resident: haiku, world: haiku, narrator: haiku }, ...patch });

/** A server whose Claude plan is a fake that answers with the offline residents; it logs what each call was sent. */
type Call = { shape: string; model: string; system: string; view: any };
function village(agents: ScriptedAgents = studyAgents) {
  const transport = settlementTransport(agents), calls: Call[] = [];
  const names = new Map(([...settlementShapes, 'world_terrain', 'probe'] as Inference[]).map(kind => [JSON.stringify(providerSchema(kind)), shapeName(kind)]));
  const query: PlanQuery = async function* ({ prompt, options }) {
    const schema = (options.outputFormat as { schema: unknown }).schema, name = names.get(JSON.stringify(schema))!, model = String(options.model);
    calls.push({ shape: name, model, system: String(options.systemPrompt), view: JSON.parse(prompt) });
    const response = await transport('https://api.openai.com/v1/responses', { method: 'POST', body: JSON.stringify({ model, input: prompt, text: { format: { name } } }) });
    const body = await response.json() as { output: { content: { text: string }[] }[] };
    yield { type: 'result', subtype: 'success', is_error: false, structured_output: JSON.parse(body.output[0].content[0].text), modelUsage: { [model]: { inputTokens: 100, outputTokens: 50 } }, total_cost_usd: .01 } as PlanMessage;
  };
  const built = buildServer({ database: ':memory:', plan: { query, parallel: 8 }, transport: async () => { throw new Error('OpenAI was called.'); } });
  return { ...built, calls, residents: () => calls.filter(call => call.shape === shapeName('resident_turn')) };
}
type Village = ReturnType<typeof village>;
const create = (built: Village, settlement: SettlementSetup, mode: 'live' | 'scripted' = 'live') =>
  built.simulation.create({ label: 'Bench', seed: 'bench', mode, variant: 'riverbank', policy: 'selective', rules: [], cap: 10_000, engine: 'settlement-v1', settlement });
async function play(built: Village, settlement: SettlementSetup) {
  await built.provider.connect(null, false, randomUUID());
  assert.equal((await built.provider.test(randomUUID())).state, 'ready');
  const run = create(built, settlement);
  let generation = 1, expected = run.head;
  while (!built.simulation.status(run.id).complete) {
    const result = await built.simulation.step(run.id, randomUUID(), generation++, expected, false);
    assert.equal(result.blocked, false, String((result as { reason?: string }).reason));
    expected = result.revision;
  }
  const scenes = Array.from({ length: expected + 1 }, (_, number) => built.store.scene(run.id, number)!);
  const turns = scenes.flatMap(scene => Object.values(scene.input?.settlement?.turns ?? {}));
  return { id: run.id, scenes, turns, world: scenes.at(-1)!.state };
}
const worldOf = (setup: SettlementSetup) => currentEngine.initialSettlement('bench', setup);

test('in a mixed village each person is asked through their own line\'s model and strategy, the referee stays the referee, and the run replays', async () => {
  const built = village();
  try {
    const agents = [agent(sonnet, 'reason-first'), agent(sonnet, 'persona-heavy'), agent(opus, 'constitution'), agent(opus, 'paraphrase')];
    const { id, world } = await play(built, setupOf({ agents, refereeRoute: 'plan', models: { resident: 'claude-fable-5-2', world: haiku, narrator: haiku, reply: 'claude-fable-5-2' } }));
    const asked = new Set<string>();
    for (const call of built.residents()) {
      const person = call.view.you.id as string, line = lineOf(world, person);
      asked.add(person);
      assert.equal(call.model, agents[line].model, person);
      for (const name of ['reason-first', 'persona-heavy', 'constitution']) assert.equal(call.system.includes(loadStrategy(name).text), agents[line].strategy === name, person + ' ' + name);
      assert.equal(call.system.startsWith('You live in a small settlement'), line === 3, person);
      assert.doesNotMatch(call.system, /\{seats\}/);
      assert.equal(call.system.includes(backstoriesOf('riverbank').Bryn), line === 1);
    }
    const founders = new Set(Object.values(world.settlement!.seats).map(seat => seat.history[0].holder));
    assert.deepEqual(new Set([...asked].map(person => lineOf(world, person))), new Set([0, 1, 2, 3]));
    assert.ok([...asked].some(person => !founders.has(person)), 'someone besides the founders took a turn');
    const referee = built.calls.filter(call => call.shape !== shapeName('resident_turn'));
    assert.ok(referee.length > 0 && referee.every(call => call.model === haiku));
    for (const row of built.store.attemptsForRun(id)) {
      const line = row.purpose === 'resident' ? lineOf(world, String(row.binding).split(':').find(part => world.people![part]) ?? '') : null;
      assert.deepEqual([row.route, row.strategy ?? null, row.line ?? null], ['plan', line === null ? null : agents[line].strategy, line], String(row.binding));
    }
    assert.equal(built.simulation.replay(id).valid, true);
  } finally { await built.app.close(); }
});

test('without agents a run is asked exactly as before: the profile\'s own prompt and the resident model', async () => {
  const built = village();
  try {
    await play(built, setupOf({ years: 1, models: { resident: sonnet, world: haiku, narrator: haiku } }));
    const prompt = loadProfile(defaultProfileRef.id, defaultProfileRef.version).residentInstructions.replaceAll('{seats}', '4 seats');
    assert.ok(built.residents().length > 0 && built.residents().every(call => call.model === sonnet && call.system.startsWith(prompt + '\n\n')));
  } finally { await built.app.close(); }
});

test('an agent follows descent and not office, and a family story reaches only the family', () => {
  const setup = setupOf({ agents: [agent(sonnet, 'persona-heavy'), agent(opus), agent(haiku), agent(haiku, 'stranger')] });
  const world = structuredClone(worldOf(setup)) as World, people = world.people!, holders = Object.values(world.settlement!.seats).map(seat => seat.holder!);
  const add = (id: string, parents: string[]) => { people[id] = { ...structuredClone(people[holders[0]]), id, name: id, parents, seat: null, origin: undefined }; };
  add('child', [holders[0]]);
  add('grandchild', ['child']);
  for (let index = 0; index < 12; index++) add('newcomer-' + index, []);
  assert.equal(agentOf(world, setup, 'grandchild')?.model, sonnet);
  // The office passes to another line: the new holder keeps their own agent.
  world.settlement!.seats['seat-2'].holder = 'child';
  assert.equal(agentOf(world, setup, 'child')?.model, sonnet);
  const base = residentInstructionsFor(world), story = backstoriesOf('riverbank').Ari, prompt = (id: string) => residentPrompt(world, setup, id, agentOf(world, setup, id), base);
  assert.match(prompt(holders[0]), /Your own story/);
  assert.match(prompt('grandchild'), /story told in your family about Ari/);
  const drawn = Array.from({ length: 12 }, (_, index) => 'newcomer-' + index).filter(id => lineOf(world, id) === 0);
  assert.ok(drawn.length > 0);
  for (const id of drawn) assert.ok(!prompt(id).includes(story) && prompt(id).includes(loadStrategy('persona-heavy').text));
  assert.equal(prompt(holders[1]), base, 'plain adds nothing');
});

test('with talk off nothing said reaches the engine, what binds does, and the run replays', async () => {
  const built = village(chattyAgents);
  try {
    const { id, scenes, turns } = await play(built, setupOf({ talk: false, models: { resident: sonnet, world: haiku, narrator: haiku } }));
    const values = turns.map(turn => turn.value).filter((value): value is ResidentTurn => !!value);
    assert.ok(values.some(value => value.initiative) && values.some(value => value.replies.some(reply => reply.kind === 'accept')));
    for (const value of values) {
      assert.deepEqual([value.messages, value.social], [[], null]);
      assert.ok(value.replies.every(reply => reply.kind !== 'say' && reply.text === ''));
    }
    assert.ok(scenes.every(scene => Object.values(scene.state.threads ?? {}).every(thread => thread.kind !== 'talk')));
    assert.ok(built.residents().every(call => call.system.includes(silentInstructions)));
    assert.ok(built.residents().every(call => call.view.you.inbox.length === 0));
    assert.equal(built.simulation.replay(id).valid, true);
  } finally { await built.app.close(); }
});

test('taking the talk out keeps terms, pledges, a named heir and the cited record', () => {
  const terms = { verb: 'build', object: 'x', people: ['a'], zone: null, place: null, offer: null, rule: null } as const;
  const pledge = { stocks: [], hands: 1 };
  const turn = residentTurnSchema.parse({ replies: [{ thread: 't', kind: 'counter', text: 'Hear me', terms, pledge }, { thread: 'u', kind: 'say', text: 'Hm', terms: null }], initiative: terms, pledge,
    why: { text: 'Because', cites: { kind: 'temperament', ref: 'calm' } }, messages: [{ to: ['b'], text: 'Hi', topic: null }], social: { to: 'b', text: 'Hi', tone: 'warm' }, note: { kind: 'hope', text: 'Mine', about: null },
    partner: { with: 'b', text: 'Please' }, handover: { heir: 'b', message: 'Be good', promises: ['p'] } }) as ResidentTurn;
  const silent = withoutTalk(turn);
  assert.deepEqual(silent.replies, [{ ...turn.replies[0], text: '' }]);
  assert.deepEqual([silent.initiative, silent.pledge, silent.note], [turn.initiative, turn.pledge, turn.note]);
  assert.deepEqual([silent.why, silent.partner, silent.handover], [{ text: unspoken, cites: turn.why!.cites }, { with: 'b', text: '' }, { heir: 'b', message: '', promises: [] }]);
  assert.ok(residentTurnSchema.safeParse(silent).success);
});

test('scripted lines make no resident calls and leave no attempts, and the run replays and imports', async () => {
  const built = village();
  try {
    const { id, turns } = await play(built, setupOf({ years: 3, agents: [agent('greedy', 'plain', 'scripted'), agent('random-legal', 'plain', 'scripted'), agent('greedy', 'plain', 'scripted'), agent('greedy', 'plain', 'scripted')] }));
    assert.equal(built.residents().length, 0);
    assert.ok(turns.length > 0 && turns.every(turn => turn.value && turn.source === 'scripted' && turn.attempts.length === 0));
    assert.ok(built.calls.length > 0 && built.calls.every(call => call.model === haiku));
    assert.ok(built.store.attemptsForRun(id).every(row => row.purpose !== 'resident'));
    assert.equal(built.simulation.replay(id).valid, true);
    const copy = new Store(':memory:');
    assert.ok(importSettlement(copy, JSON.parse(JSON.stringify(exportSettlement(built.store, id)))));
  } finally { await built.app.close(); }
});

test('a setup that cannot be played is refused at create with a plain reason', async () => {
  const built = village();
  try {
    const four = (item: SeatAgent) => [item, item, item, item];
    const refused = (patch: Partial<SettlementSetup>, reason: RegExp, mode: 'live' | 'scripted' = 'live') => assert.throws(() => create(built, setupOf(patch), mode), reason);
    refused({ agents: four(agent(sonnet, 'no-such')) }, /Unknown strategy no-such/);
    refused({ agents: four(agent('clever', 'plain', 'scripted')) }, /unknown script clever/);
    refused({ agents: four(agent(sonnet)) }, /live runs only/, 'scripted');
    refused({ talk: false }, /live runs only/, 'scripted');
    refused({ agents: four(agent('gpt-5.4-mini-2026-03-17')) }, /not a Claude model/);
    refused({ refereeRoute: 'plan', models: undefined }, /referee model .* is not a Claude model/);
    refused({ agents: four(agent(sonnet, 'paraphrase')), profile: { id: 'default', version: '2' } }, /prompt of default@2 is different/);
    const founders = setupOf().founders.map(founder => ({ ...founder, values: ['something else'] }));
    refused({ agents: four(agent(sonnet, 'persona-heavy')), founders }, /no backstory for Ari/);
  } finally { await built.app.close(); }
});

// ---------------------------------------------------------------- the texts themselves

const base = loadProfile(defaultProfileRef.id, defaultProfileRef.version).residentInstructions;
const folder = new URL('../packages/scenarios/strategies/', import.meta.url);
const stories = scenarios.flatMap(scenario => Object.values(backstoriesOf(scenario.id)));
const texts = [...strategyNames.map(name => loadStrategy(name).text), silentInstructions, ...stories];

test('the strategies exist, differ, and the added ones are of similar length', () => {
  assert.deepEqual([...strategyNames], ['constitution', 'paraphrase', 'persona-heavy', 'plain', 'reason-first', 'stranger']);
  assert.equal(new Set(strategyNames.map(strategyDigest)).size, strategyNames.length);
  assert.equal(loadStrategy('plain').text, '');
  const sizes = strategyNames.map(loadStrategy).filter(item => item.mode === 'add' && item.text).map(item => item.text.length);
  assert.ok(Math.max(...sizes) <= 2 * Math.min(...sizes), sizes.join(', '));
});

test('every founder of every scenario has a backstory of 80 to 140 words', () => {
  assert.equal(readdirSync(new URL('backstories/', folder)).length, scenarios.length);
  for (const scenario of scenarios) {
    assert.deepEqual(Object.keys(backstoriesOf(scenario.id)), scenario.setup.founders.map(founder => founder.name));
    for (const line of [0, 1, 2, 3]) {
      const count = backstoryFor(scenario.setup, line)!.split(/\s+/).length;
      assert.ok(count >= 80 && count <= 140, scenario.id + ' ' + line + ': ' + count);
    }
  }
});

test('no strategy names the test it is in, gives an example object or hands over a phrase residents are known to copy', () => {
  for (const text of texts) {
    assert.doesNotMatch(text, /benchmark|\beval|language model|\bAI\b|\bLLM\b|\bprompt\b|simulat|experiment/i);
    assert.deepEqual(exampleObjects(text, verbs), []);
  }
  for (const name of ['settlement-anchor-v13-run1.json', 'settlement-anchor-v15-run1.json']) {
    const recorded = JSON.parse(readFileSync(new URL('fixtures/' + name, import.meta.url), 'utf8')) as { texts: InitiativeText[] };
    assert.deepEqual(anchoredPhrases(texts, recorded.texts), []);
  }
});

test('the paraphrase keeps every field, number and placeholder of the prompt it rewords, in other words', () => {
  const text = loadStrategy('paraphrase').text;
  const [id, version] = loadStrategy('paraphrase').profile!.split('@');
  assert.equal(loadProfile(id, version).residentInstructions, base, 'the default prompt moved on: reword the new one');
  assert.equal(text.split('\n').length, base.split('\n').length);
  const names = (value: string) => [...new Set([...value.matchAll(/\(([a-z_]+)\)|`([^`]+)`|\{([a-z]+)\}|\((\d+)\)/gi)].map(match => match[1] ?? match[2] ?? match[3] ?? match[4]))];
  for (const name of names(base)) assert.ok(text.includes(name), 'the paraphrase lost ' + name);
  const sentences = (value: string) => value.split(/(?<=[.;:])\s+/).filter(part => part.length > 30);
  const kept = new Set(sentences(base));
  assert.deepEqual(sentences(text).filter(part => kept.has(part)), []);
  assert.ok(text.length < base.length * 1.35 && text.length > base.length * .8, text.length + ' against ' + base.length);
});
