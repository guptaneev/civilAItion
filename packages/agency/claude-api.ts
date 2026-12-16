import { ClaudeCalls } from './claude-plan.ts';
import type { PlanFailure, PlanOutcome, PlanRequest, PlanUsage } from './claude-plan.ts';

// The Claude API backend: the same single structured call as the Claude plan backend (claude-plan.ts), paid for by an API
// key. Same instructions, effort, thinking and output cap; the plan's `setAside` line is left out because the API adds no
// note of its own. Local studies only: the public server refuses it.

const endpoint = 'https://api.anthropic.com/v1/messages', version = '2026-10-21';
/** The output cap of the plan route (CLAUDE_CODE_MAX_OUTPUT_TOKENS), thinking included. */
export const apiMaxOutput = 16_000;

type ApiRate = { input: number; written: number; cached: number; output: number; long?: { over: number; input: number; written: number; cached: number; output: number } };
/**
 * Microdollars per token (dollars per million), by model: plain input, a five-minute cache write, a cache read, output.
 * From platform.claude.com/docs/en/about-claude/pricing, read 2026-12-15. A model without a rate cannot be reserved for.
 */
// PLUMBING B1: pinned list prices.
export const apiRates: Record<string, ApiRate> = {
  // Haiku 5.5 has a dearer card for a prompt over 100,000 tokens, cache reads and writes included in the count.
  'claude-haiku-5-5': { input: 0.1, written: 0.125, cached: 0.01, output: 0.5, long: { over: 100_000, input: 0.5, written: 0.625, cached: 0.05, output: 2.5 } },
  'claude-sonnet-5-5': { input: 2, written: 2.5, cached: 0.1, output: 10 },
  'claude-opus-5-5': { input: 4, written: 5, cached: 0.2, output: 20 },
  'claude-fable-5-2': { input: 8, written: 10, cached: 0.2, output: 40 },
};
/** The most a call can cost: a generous token count for its bytes, all written to the cache, and the whole output cap. */
export const apiReserve = (bytes: number, rate: ApiRate) => Math.ceil((bytes / 2.5 + 1000) * rate.written + apiMaxOutput * rate.output);

export type ApiOptions = {
  /** The API key. Held in a private field of the backend: never logged, stored, thrown or put in an error. */
  key: string;
  /** Calls in flight at once, shared by every run on the provider (default 16). */
  parallel?: number;
  timeout?: number;
  /** JSON lines, one per call. Holds no prompts, no answers and no key. */
  log?: string;
  transport?: typeof fetch;
  /** Waits before each retry of a throttled or overloaded call (tests shorten them); a longer `retry-after` wins. */
  backoff?: number[];
  /** The model the connection test uses when neither an OpenAI key nor the plan is attached. */
  probeModel?: string;
};

type Node = { [key: string]: unknown; type?: string | string[]; properties?: Record<string, Node>; required?: string[]; items?: Node; anyOf?: Node[]; enum?: unknown[]; description?: string };
/** The API's limits on one schema: parameters that are unions, and parameters that may be left out. */
export const schemaLimits = { unions: 16, optional: 24 };
/** The non-null side of a nullable node, or null when the node is not "something or null". */
function nullable(node: Node): Node | null {
  if (Array.isArray(node.type) && node.type.length === 2 && node.type.includes('null')) return { ...node, type: node.type.find(type => type !== 'null') };
  return node.anyOf?.length === 2 && node.anyOf[1].type === 'null' ? node.anyOf[0] : null;
}
const literal = (node: Node) => !!node.enum || node.type === 'boolean';
const noEmpty = (node: Node) => node.type === 'string' && (Number(node.minLength ?? 0) > 0 || (typeof node.pattern === 'string' && !new RegExp(node.pattern).test('')));
/** The regex subset the grammar takes: plain groups, and open-ended repeats for bounded ones (the bound is described instead). */
const simplePattern = (pattern: string) => pattern.replaceAll('(?:', '(').replace(/\{0,\d+\}/g, '*').replace(/\{1,\d+\}/g, '+');

/**
 * A shape's JSON schema as the API's structured output accepts it, and the way back for the answer. The API refuses length,
 * range and most list bounds, so those move into the field's description, as the official SDK does; the zod schema in
 * provider.ts still checks them. It also refuses more than 16 "this or null" fields, and a resident's turn has 44. A null
 * choice joins an enum where there is one. Past the limit, text that can never be empty is written "" for null, and then
 * further fields (plain values first, whole sections last) are left out for null. `decode` restores every such null.
 */
export function apiSchema(source: unknown): { schema: Node; decode: (value: unknown) => unknown } {
  const root = JSON.parse(JSON.stringify(source)) as Node;
  const found: { node: Node; inner: Node }[] = [];
  const collect = (node: Node) => {
    const inner = nullable(node);
    if (inner && !literal(inner)) found.push({ node, inner });
    for (const child of [...Object.values(node.properties ?? {}), ...(node.items ? [node.items] : []), ...(node.anyOf ?? [])]) collect(child);
  };
  collect(root);
  const how = new Map<Node, 'empty' | 'optional'>(), excess = () => found.length - how.size - schemaLimits.unions;
  for (const { node, inner } of found) if (excess() > 0 && noEmpty(inner)) how.set(node, 'empty');
  const rank = (node: Node) => node.type === 'object' ? 2 : node.type === 'array' ? 1 : 0;
  let optional = 0;
  for (const { node } of found.filter(item => !how.has(item.node)).sort((a, b) => rank(a.inner) - rank(b.inner))) if (excess() > 0 && optional++ < schemaLimits.optional) how.set(node, 'optional');
  if (excess() > 0) throw new Error('This schema has more nullable fields than the Claude API accepts.');

  const convert = (node: Node): Node => {
    const inner = nullable(node), mode = how.get(node);
    if (inner && mode) {
      const out = convert(inner);
      if (mode === 'empty' && typeof out.pattern === 'string') out.pattern = out.pattern.replace(/^\^(.*)\$$/, '^($1)?$');
      out.description = [node.description, out.description, mode === 'empty' ? 'Write "" for null.' : 'Leave this out for null.'].filter(Boolean).filter((text, index, all) => all.indexOf(text) === index).join(' ');
      return out;
    }
    if (inner && literal(inner)) return { enum: [...inner.enum ?? [true, false], null], ...(node.description ?? inner.description ? { description: node.description ?? inner.description } : {}) };
    const { type, description, properties, required, additionalProperties, items, anyOf, enum: choices, const: only, minItems, pattern, ...rest } = node;
    const out: Node = {}, moved: Record<string, unknown> = rest;
    if (anyOf) out.anyOf = anyOf.map(convert);
    else if (choices) out.enum = choices;
    else if (only !== undefined) out.const = only;
    else if (type) out.type = type;
    else throw new Error('This schema has a part the Claude API cannot be sent.');
    if (type === 'object') {
      if (additionalProperties !== false) throw new Error('The Claude API takes only objects with fixed keys.');
      out.properties = Object.fromEntries(Object.entries(properties ?? {}).map(([key, child]) => [key, convert(child)]));
      out.required = (required ?? []).filter(key => !properties?.[key] || how.get(properties[key]) !== 'optional');
      out.additionalProperties = false;
    }
    if (items) out.items = convert(items);
    if (minItems !== undefined) { if (Number(minItems) > 1) moved.minItems = minItems; out.minItems = Math.min(1, Number(minItems)); }
    if (typeof pattern === 'string') { out.pattern = simplePattern(pattern); if (out.pattern !== pattern) moved.pattern = pattern; }
    const bounds = Object.entries(moved).map(([key, value]) => key + ': ' + JSON.stringify(value)).join(', ');
    if (description || bounds) out.description = [description, bounds && '{' + bounds + '}'].filter(Boolean).join(' ');
    return out;
  };

  const restore = (value: unknown, node: Node): unknown => {
    const inner = nullable(node);
    if (inner) return value === null || (value === '' && how.get(node) === 'empty') ? null : restore(value, inner);
    // The API does not promise an enum's capitals; a choice that differs only there is that choice.
    if (node.enum && typeof value === 'string' && !node.enum.includes(value)) return node.enum.find(choice => typeof choice === 'string' && choice.toLowerCase() === value.toLowerCase()) ?? value;
    if (Array.isArray(value)) return node.items ? value.map(item => restore(item, node.items!)) : value;
    if (!value || typeof value !== 'object' || !node.properties) return value;
    const out: Record<string, unknown> = { ...value };
    for (const [key, child] of Object.entries(node.properties)) {
      if (Object.hasOwn(out, key)) out[key] = restore(out[key], child);
      else if (how.get(child) === 'optional') out[key] = null;
    }
    return out;
  };
  return { schema: convert(root), decode: value => restore(value, root) };
}

const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
/** The call's tokens and its price. The API counts cache reads and writes apart from `input_tokens`; `input` here has all three. */
function usageOf(data: unknown, rates: ApiRate | undefined): PlanUsage | undefined {
  const row = data as { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown; output_tokens_details?: { thinking_tokens?: unknown } | null } | undefined;
  if (!rates || typeof row?.input_tokens !== 'number' || typeof row.output_tokens !== 'number') return undefined;
  const plain = count(row.input_tokens), cached = count(row.cache_read_input_tokens), written = count(row.cache_creation_input_tokens), output = count(row.output_tokens);
  const input = plain + cached + written, rate = rates.long && input > rates.long.over ? rates.long : rates;
  const reasoning = row.output_tokens_details?.thinking_tokens;
  return { input, cached, written, output, ...(typeof reasoning === 'number' ? { reasoning } : {}), notional: Math.ceil(plain * rate.input + written * rate.written + cached * rate.cached + output * rate.output) };
}
function retryAfter(value: string | null) {
  if (!value) return undefined;
  const delay = Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}

/**
 * An HTTP refusal as a provider failure. None of them is an answer, so each one pauses the run (after the retries, for a
 * throttled or overloaded call). A 400 is the request's or the account's fault and would meet every later call too, so it
 * pauses as `model_unavailable` instead of costing one resident after another their turn.
 */
function refusalOf(status: number, reason: string | undefined, cause: string | undefined): PlanFailure {
  if (status === 401) return 'unauthorized';
  if (status === 402 || reason === 'billing_error' || cause === 'enforced_spend_limit_reached') return 'quota';
  if (status === 403) return 'denied';
  if (status === 429) return 'rate_limit';
  if (status >= 500 || status === 408 || status === 409) return 'provider_unavailable';
  return 'model_unavailable';
}

export class ClaudeApi extends ClaudeCalls {
  readonly route = 'api';
  readonly probeModel: string;
  readonly backoff: number[];
  readonly unanswered: readonly string[] = ['unauthorized', 'denied', 'quota', 'model_unavailable', 'rate_limit', 'provider_unavailable'];
  /** A private field: it is left out of JSON, object spreads and console output. */
  #key: string;
  private transport: typeof fetch;
  private timeout: number;
  constructor(options: ApiOptions) {
    super(Number.isInteger(options.parallel) ? Math.min(64, Math.max(1, options.parallel!)) : 16, options.log);
    this.#key = options.key.trim();
    // A key that cannot go in a header would be quoted in fetch's own error, so it is refused here, unquoted.
    if (!/^[\x21-\x7e]+$/.test(this.#key)) throw new Error('The Claude API key is empty or has characters a key cannot have.');
    this.transport = options.transport ?? fetch;
    this.timeout = options.timeout ?? 180_000;
    this.probeModel = options.probeModel ?? 'claude-haiku-5-5';
    this.backoff = options.backoff ?? [2_000, 8_000, 30_000, 60_000];
  }
  async call(request: PlanRequest, label: Record<string, unknown> = {}): Promise<PlanOutcome> {
    let shape: ReturnType<typeof apiSchema>;
    try { shape = apiSchema(request.schema); } catch (failure) { return { ok: false, code: 'model_unavailable', detail: (failure as Error).message }; }
    const { schema, decode } = shape, started = Date.now();
    let outcome: PlanOutcome, usage: PlanUsage | undefined, requestId: string | undefined, status: number | undefined;
    try {
      const response = await this.transport(endpoint, {
        method: 'POST', headers: { 'x-api-key': this.#key, 'anthropic-version': version, 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(this.timeout),
        // No fallback model is named: another model's answer is not this model's decision.
        body: JSON.stringify({ model: request.model, max_tokens: apiMaxOutput,
          system: [{ type: 'text', text: request.instructions, ...(request.cache ? { cache_control: { type: 'ephemeral' } } : {}) }],
          messages: [{ role: 'user', content: request.input }], thinking: { type: 'adaptive' },
          output_config: { effort: request.effort, format: { type: 'json_schema', schema } } }),
      });
      status = response.status;
      const rawId = response.headers.get('request-id');
      requestId = rawId && /^req_[\w-]{1,100}$/.test(rawId) && !rawId.includes(this.#key) ? rawId : undefined;
      const raw = await response.text();
      let data: { type?: string; model?: unknown; stop_reason?: string; content?: { type?: string; text?: string }[]; usage?: unknown; error?: { type?: string; message?: unknown; details?: { error_code?: string } | null } } | undefined;
      try { if (!raw.includes(this.#key)) data = JSON.parse(raw) ?? undefined; } catch { /* Not JSON: handled as no data. */ }
      if (!response.ok) {
        const code = refusalOf(response.status, data?.error?.type, data?.error?.details?.error_code);
        // What the API says about a bad request is the only way to tell a refused schema from an empty balance.
        const said = typeof data?.error?.message === 'string' ? ': ' + data.error.message.replace(/sk-ant-[\w-]+/g, '[key]').slice(0, 300) : '.';
        outcome = { ok: false, code, retryMs: retryAfter(response.headers.get('retry-after')), ...(code === 'model_unavailable' ? { detail: 'The Claude API did not accept the request (HTTP ' + response.status + ')' + said } : {}) };
      } else {
        usage = usageOf(data?.usage, apiRates[request.model]);
        const text = Array.isArray(data?.content) ? data.content.filter(block => block?.type === 'text').map(block => block.text ?? '').join('') : '';
        if (data?.stop_reason === 'refusal') outcome = { ok: false, code: 'refused' };
        else if (data?.stop_reason === 'max_tokens') outcome = { ok: false, code: 'incomplete' };
        else if (data?.stop_reason !== 'end_turn' || typeof data.model !== 'string' || !data.model.startsWith(request.model) || !text || !usage) outcome = { ok: false, code: 'invalid_response' };
        else try {
          const value = decode(JSON.parse(text));
          // Escapes in the answer could spell the key out only after parsing.
          outcome = JSON.stringify(value).includes(this.#key) ? { ok: false, code: 'invalid_response' } : { ok: true, value };
        } catch { outcome = { ok: false, code: 'invalid_response' }; }
      }
    } catch (failure) {
      // The exception itself is dropped: its message could quote the request.
      outcome = { ok: false, code: failure instanceof Error && (failure.name === 'TimeoutError' || failure.name === 'AbortError') ? 'timeout' : 'network' };
    }
    this.log({ event: 'call', route: 'api', ...label, model: request.model, effort: request.effort, status: outcome.ok ? 'ok' : outcome.code, http: status, requestId, ms: Date.now() - started, ...usage });
    return { ...outcome, usage, requestId };
  }
}
