// One real engine prompt of each settlement shape through the Claude API route, printing status, tries, tokens, dollars and ms only.
// It spends real money (under a cent on Haiku). `--dry` gathers the prompts and prints their sizes without calling anything.
//   node --env-file=.env packages/agency/smoke-api.ts [--model haiku] [--dry]
import { parseArgs } from 'node:util';
import { planModel } from './claude-plan.ts';
import { Provider, settlementShapes, shapeName } from './provider.ts';
import { Store } from '../store/index.ts';
import { settlementTransport } from '../../tests/fixtures/settlement.ts';
import { chattyAgents } from '../../tests/fixtures/settlement-study-agents.ts';
import { runSettlementStudy } from '../../tests/evals/settlement-study.ts';

const { values } = parseArgs({ options: { model: { type: 'string', default: 'haiku' }, dry: { type: 'boolean', default: false } } });
const model = planModel(values.model!), key = process.env.ANTHROPIC_API_KEY;
if (!model) throw new Error('Choose a Claude model.');
if (!key && !values.dry) throw new Error('Set ANTHROPIC_API_KEY (run with --env-file=.env).');

// The founding call is the referee's too, though it is not one of the scene shapes.
const shapes = [...settlementShapes, 'world_terrain'] as const;
const asked = new Map<string, { instructions: string; input: string }>();
const offline = settlementTransport(chattyAgents);
await runSettlementStudy({ seeds: ['smoke'], years: 26, maxDollars: 10, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, found: true, parallel: false, narrator: true, verify: false, database: ':memory:', transport: async (url, init) => {
  if (init?.body) {
    const body = JSON.parse(String(init.body)), shape = shapes.find(item => shapeName(item) === body.text?.format?.name);
    // The largest prompt of each shape, as the hardest case.
    if (shape && (asked.get(shape)?.input.length ?? 0) < body.input.length) asked.set(shape, { instructions: body.instructions, input: body.input });
  }
  return offline(url, init);
} });
const store = new Store(':memory:'), provider = values.dry ? null : new Provider(store, { anthropic: { key: key! } });
let dollars = 0;
for (const shape of shapes) {
  const request = asked.get(shape);
  if (!request) { console.log(shape + ': the offline run never asked for this shape'); process.exitCode = 1; continue; }
  if (!provider) { console.log(shape + ': ' + request.instructions.length + ' characters of instructions, ' + request.input.length + ' of view'); continue; }
  const result = await provider.infer(shape, null, 'smoke:' + shape, request.instructions, JSON.parse(request.input), () => true, true, { model, route: 'api' });
  const row = store.db.prepare('SELECT input,cached,output,reasoning,cost,elapsed,turns FROM attempts WHERE id=?').get(result.attempts.at(-1) ?? -1);
  dollars += Number(row?.cost ?? 0) / 1e6;
  console.log(shape + ': ' + (result.ok ? 'ok' : result.code + ' (' + result.detail + ')') + (row ? ' · answers ' + row.turns + ' · in ' + row.input + ' (cached ' + row.cached + ') out ' + row.output + ' (thinking ' + row.reasoning + ') · $' + (Number(row.cost ?? 0) / 1e6).toFixed(6) + ' · ' + row.elapsed + ' ms' : ''));
  if (!result.ok) process.exitCode = 1;
}
if (provider) console.log('total $' + dollars.toFixed(6));
