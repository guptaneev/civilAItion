import type { ScriptedAgents } from '../../packages/scenarios/grain-store.ts';
import { scriptedCompile, scripts } from '../../packages/scenarios/grain-store.ts';
import { settlementShapes, shapeName } from '../../packages/agency/provider.ts';
import type { SettlementShape } from '../../packages/agency/provider.ts';
import { terrains } from '../../packages/sim/settlement-terrain.ts';
import type { TechniqueDraft, TerrainSpec } from '../../packages/contracts/settlement.ts';

/** usage per settlement call: 6k input (2k cached), 1.5k output of which 300 are reasoning. */
export const settlementUsage = { input_tokens: 6000, input_tokens_details: { cached_tokens: 2000 }, output_tokens: 1500, output_tokens_details: { reasoning_tokens: 300 } };
export const settlementCallCost = Math.ceil(4000 * .75 + 2000 * .075 + 1500 * 4.5);
/** Usage that costs about $0.0044 per call at the pinned gpt-5.4-mini rates: the live phase 3 average. */
export const liveLikeUsage = { input_tokens: 3000, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 627, output_tokens_details: { reasoning_tokens: 200 } };
export type Recorded = { name: string; input: unknown; at: number; model: string; cacheKey?: string; effort?: string };

/**
 * Scripted answers by settlement shape. The transport routes on the provider's own shape names (`shapeName`), so a
 * shape bump can never fall through to a thrown "unexpected schema": a throw inside the transport is reported as a
 * network failure and charged at the full reserve, which once made a fake century cost $0.011 a call instead of the
 * usage-priced $0.0044.
 */
type Routed = SettlementShape | 'probe' | 'world_terrain';
/** The fixture world's terrain for a described-terrain request: a preset's data under a new name (it validates like any). */
function fixtureTerrain(view: { description: string; name?: string; layout?: unknown; limits?: { techniques?: string } }) {
  // W-A (E23, wave 2): a founding call for a preset carries its layout; the fixture world writes that preset's own numbers.
  const preset = view.layout ? Object.values(terrains).find(item => item.name === view.name) : undefined;
  // Wave 13 (profile v15 founding views state technique limits): the fixture world also writes techniques from the land's own resources.
  if (preset) {
    const { id: _preset, ...founded } = preset;
    if (!view.limits?.techniques) return { ...founded, techniques: null };
    return fixtureFounding(founded, (view as { founders?: { people: number } }).founders?.people ?? 12);
  }
  const { id: _id, ...spec } = terrains['open-plain'];
  return { ...spec, name: 'Described land', description: view.description.slice(0, 300), techniques: null };
}
function answer(shape: Routed, agents: ScriptedAgents, view: any): unknown {
  switch (shape) {
    case 'probe': return { ok: true };
    case 'resident_turn': return agents.resident(view);
    // Provider shapes ask for every field (nullable); scripted agents leave the ones they do not use out, so fill them with null.
    case 'world_ruling': return { kind: null, newKind: null, newResources: null, newTechniques: null, ...agents.ruling(view) };
    case 'world_turn': {
      const turn = agents.worldTurn(view);
      return { corrections: null, ...turn, events: turn.events.map(event => ({ reach: null, damage: null, effects: null, arrivals: null, trade: null, discovery: null, technique: null, ...event })) };
    }
    case 'narrator': if (agents.narrator) return agents.narrator(view); break;
    // Rule compiles (Stream C): the script's compiler, else an empty compiled form (the same hook scripted runs use).
    case 'rule_compile': return scriptedCompile(agents, view);
    case 'world_terrain': return fixtureTerrain(view);
  }
  throw new Error('This script has no answer for ' + shape + '.');
}
/**
 * What the fixture world writes at a v15 founding: the preset's land with food that regrows enough for good and feeds
 * everyone from three quarters of the workers, a camp for six, and techniques from the land's own resources.
 */
export function fixtureFounding<T extends { resources: TerrainSpec['resources']; camp: TerrainSpec['camp'] }>(founded: T, people: number) {
  const resources = founded.resources.map(item => item.id !== 'food' ? item : { ...item, wild: item.wild.map(value => Math.min(6, Math.round(value * 1.5 * 10) / 10)),
    regrowth: Math.max(item.regrowth, Math.ceil(people * 1.4 / item.zones.length)), pool: Math.max(item.pool, people * 4) });
  return { ...founded, resources, camp: { ...founded.camp, capacity: Math.max(founded.camp.capacity, 6) }, techniques: fixtureTechniques(founded) };
}
/**
 * The fixture world's techniques for a terrain (offline only): one per non-food land resource (up to four), turning it into
 * a made good whose effect depends on its place in the list (a yield on food, slower food spoilage, slower wear, health),
 * and one made food from food and the first material. Sized inside the founding limits.
 */
export function fixtureTechniques(spec: { resources: { id: string; name: string; zones: string[]; wild: number[] }[] }): TechniqueDraft[] {
  const materials = spec.resources.filter(item => item.id !== 'food' && item.zones.length).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 4);
  const effects: TechniqueDraft['effects'][] = [
    [{ kind: 'yield', resource: 'food', zone: null, factor: 1.3, use: .1 }], [{ kind: 'spoilage', resource: 'food', zone: null, factor: .5, use: .3 }],
    [{ kind: 'wear', resource: null, zone: null, factor: .6, use: .2 }], [{ kind: 'health', resource: null, zone: null, factor: .8, use: .2 }]];
  const made = materials.map((item, index): TechniqueDraft => ({ id: 'worked-' + item.id, name: 'Worked ' + item.name.toLowerCase(), description: 'What ' + item.name.toLowerCase() + ' becomes in skilled hands.',
    product: { id: item.id + '-ware', name: item.name + ' ware', description: 'Made from ' + item.name.toLowerCase() + '.', spoilage: 0 }, inputs: [{ resource: item.id, amount: 2 }], yields: 1, perWorker: 1,
    madeAt: 'workshop', skills: ['craft'], effects: effects[index] }));
  const first = materials[0];
  return first ? [...made, { id: 'dried-food', name: 'Drying food', description: 'Food dried over a fire keeps.', product: { id: 'dried-food', name: 'Dried food', description: 'Keeps for seasons.', spoilage: .02 },
    inputs: [{ resource: 'food', amount: 2 }, { resource: first.id, amount: 1 }], yields: 2, perWorker: 2, madeAt: 'store', skills: [], effects: [{ kind: 'feeds', resource: null, zone: null, factor: 1, use: 0 }] }] : made;
}
const routes = new Map<string, Routed>((['probe', 'world_terrain', ...settlementShapes] as const).map(shape => [shapeName(shape), shape]));

/** A fake OpenAI transport that answers settlement-v1 shapes with scripted agents. It never leaves the process. */
export function settlementTransport(agents: ScriptedAgents = scripts['grain-store'], options: { delay?: number; log?: Recorded[]; mutate?: (name: string, value: unknown) => unknown; usage?: typeof settlementUsage; onCall?: (name: string) => void } = {}): typeof fetch {
  return async (url, init) => {
    const target = String(url);
    if (target.startsWith('https://api.openai.com/v1/models/')) return Response.json({ id: target.split('/').at(-1) });
    if (target !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected external request.');
    const body = JSON.parse(String(init?.body));
    const name: string = body.text.format.name;
    const view = JSON.parse(body.input);
    options.log?.push({ name, input: view, at: Date.now(), model: body.model, cacheKey: body.prompt_cache_key, effort: body.reasoning?.effort });
    options.onCall?.(name);
    if (options.delay) await new Promise(resolve => setTimeout(resolve, options.delay));
    const shape = routes.get(name);
    if (!shape) throw new Error('Unexpected inference schema ' + name);
    let value = answer(shape, agents, view);
    if (options.mutate) value = options.mutate(name, value);
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }], usage: options.usage ?? settlementUsage },
      { headers: { 'x-request-id': 'req_settlement' } });
  };
}
