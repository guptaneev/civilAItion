import { appendFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { answerTool } from '../../packages/agency/claude-api.ts';
import type { ApiOptions } from '../../packages/agency/claude-api.ts';
import type { PlanMessage, PlanOptions } from '../../packages/agency/claude-plan.ts';
import { providerSchema, settlementShapes, shapeName } from '../../packages/agency/provider.ts';
import type { Inference } from '../../packages/agency/provider.ts';
import { cellProcess } from '../../packages/bench/cell.ts';
import type { Task } from '../../packages/bench/cell.ts';
import { serve } from '../../packages/bench/cli.ts';
import { paths } from '../../packages/bench/files.ts';
import { launcher } from '../../packages/bench/queue.ts';
import { benchCells } from '../../packages/bench/spec.ts';
import type { Cell } from '../../packages/bench/spec.ts';
import { ClaudePlan } from '../../packages/agency/claude-plan.ts';
import { settlementTransport } from './settlement.ts';
import { studyAgents } from './settlement-study-agents.ts';

// The bench with no network: both Claude backends answered by the offline study residents, and the whole grid cut to a few
// years. Run as a script it is the child process of a bench run, or (`daemon <directory> <worlds> [only]`) the daemon itself.

export const fakeKey = 'sk-ant-offline-0000000000';
export const shortYears = Number(process.env.BENCH_FAKE_YEARS ?? 2);
/** The real grid, shorter. The century cells stay twice as long. */
export const shortCells = (): Cell[] => benchCells().map(cell => ({ ...cell, years: cell.years / 50 * shortYears }));

const kinds = [...settlementShapes, 'world_terrain', 'probe'] as Inference[];
const transport = settlementTransport(studyAgents);
async function ask(model: string, name: string, instructions: string, input: string) {
  const response = await transport('https://api.openai.com/v1/responses', { method: 'POST', body: JSON.stringify({ model, instructions, input, text: { format: { type: 'json_schema', name } } }) });
  const body = await response.json() as { output: { content: { text: string }[] }[] };
  return body.output[0].content[0].text;
}
/** `meter`: a file every process adds a byte a call to, read back as the week's utilization in whole percents. */
export function fakePlan(meter?: string, callsPerPercent = 500): Partial<PlanOptions> {
  const names = new Map(kinds.map(kind => [JSON.stringify(providerSchema(kind)), shapeName(kind)]));
  return { backoff: [1], query: async function* ({ prompt, options }): AsyncGenerator<PlanMessage> {
    const model = String(options.model);
    if (meter) {
      appendFileSync(meter, '.');
      const window = { utilization: Math.floor(statSync(meter).size / callsPerPercent) / 100, resetsAt: Math.floor(Date.now() / 1000) + 400_000, status: 'allowed' };
      yield { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', unifiedWindows: { seven_day: window, ...(model.includes('fable') ? { seven_day_overage_included: window } : {}) } } };
    }
    const text = await ask(model, names.get(JSON.stringify((options.outputFormat as { schema: unknown }).schema))!, String(options.systemPrompt), prompt);
    yield { type: 'result', subtype: 'success', is_error: false, num_turns: 2, structured_output: JSON.parse(text), modelUsage: { [model]: { inputTokens: 100, outputTokens: 50 } }, total_cost_usd: .01 };
  } };
}
export function fakeApi(): Partial<ApiOptions> {
  const names = new Map(kinds.map(kind => [JSON.stringify(providerSchema(kind)), shapeName(kind)]));
  return { backoff: [1], transport: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const text = await ask(body.model, names.get(JSON.stringify(body.tools[0].input_schema))!, body.system[0].text, body.messages[0].content);
    return Response.json({ type: 'message', model: body.model, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'answer', name: answerTool.name, input: JSON.parse(text) }], usage: { input_tokens: 1000, output_tokens: 100 } }, { headers: { 'request-id': 'req_bench' } });
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === 'daemon') {
    const directory = process.argv[3], meter = join(directory, 'meter');
    await serve({ directory, worlds: process.argv[4], cells: shortCells(), ...(process.argv[5] ? { only: process.argv[5] } : {}), key: () => fakeKey, account: async () => 'offline', tickMs: 100, log: line => console.log(new Date().toISOString() + ' ' + line), launch: launcher(resolve(process.argv[1]), { BENCH_FAKE_YEARS: String(shortYears) }),
      probe: async () => { await new ClaudePlan({ ...fakePlan(meter), log: paths(directory).probe }).call({ model: 'claude-haiku-5-5', instructions: 'ok', input: '"ok"', schema: providerSchema('probe'), effort: 'low' }); } });
  } else {
    const task = JSON.parse(process.argv[2]) as Task;
    await cellProcess(task, { definition: shortCells().find(cell => cell.id === task.cell)!, plan: fakePlan(join(task.directory, 'meter')), api: fakeApi(), retryMs: 10 });
  }
}
