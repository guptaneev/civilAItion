import type { ScriptedAgents } from '../../packages/scenarios/grain-store.ts';
import { scripts } from '../../packages/scenarios/grain-store.ts';

/** usage per settlement call: 6k input (2k cached), 1.5k output of which 300 are reasoning. */
export const settlementUsage = { input_tokens: 6000, input_tokens_details: { cached_tokens: 2000 }, output_tokens: 1500, output_tokens_details: { reasoning_tokens: 300 } };
export const settlementCallCost = Math.ceil(4000 * .75 + 2000 * .075 + 1500 * 4.5);
/** Usage that costs about $0.0044 per call at the pinned gpt-5.4-mini rates: the live phase 3 average. */
export const liveLikeUsage = { input_tokens: 3000, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 627, output_tokens_details: { reasoning_tokens: 200 } };
export type Recorded = { name: string; input: unknown; at: number; model: string };

/** A fake OpenAI transport that answers settlement-v1 shapes with scripted agents. It never leaves the process. */
export function settlementTransport(agents: ScriptedAgents = scripts['grain-store'], options: { delay?: number; log?: Recorded[]; mutate?: (name: string, value: unknown) => unknown; usage?: typeof settlementUsage; onCall?: (name: string) => void } = {}): typeof fetch {
  return async (url, init) => {
    const target = String(url);
    if (target.startsWith('https://api.openai.com/v1/models/')) return Response.json({ id: target.split('/').at(-1) });
    if (target !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected external request.');
    const body = JSON.parse(String(init?.body));
    const name: string = body.text.format.name;
    const view = JSON.parse(body.input);
    options.log?.push({ name, input: view, at: Date.now(), model: body.model });
    options.onCall?.(name);
    if (options.delay) await new Promise(resolve => setTimeout(resolve, options.delay));
    let value: unknown;
    if (name === 'civil_probe_v1') value = { ok: true };
    else if (name === 'civil_resident_turn_v1') value = agents.resident(view);
    // Stream A: v2 shapes ask for every field; the scripted agents leave the ones they do not use out, so fill them with null.
    else if (name === 'civil_world_ruling_v2') value = { kind: null, newKind: null, newResources: null, ...agents.ruling(view) };
    else if (name === 'civil_world_turn_v2') { const turn = agents.worldTurn(view); value = { corrections: null, ...turn, events: turn.events.map(event => ({ reach: null, damage: null, effects: null, arrivals: null, ...event })) }; }
    else if (name === 'civil_narrator_v1' && agents.narrator) value = agents.narrator(view);
    // Rule compiles (Stream C): an empty compiled form unless the agents script one.
    else if (/^civil_rule_compile_v\d+$/.test(name)) value = (agents as { compile?: (view: unknown) => unknown }).compile?.(view) ?? { who: '', what: '', amount: '', when: '', breach: '', effects: [], note: '' };
    else throw new Error('Unexpected inference schema ' + name);
    if (options.mutate) value = options.mutate(name, value);
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }], usage: options.usage ?? settlementUsage },
      { headers: { 'x-request-id': 'req_settlement' } });
  };
}
