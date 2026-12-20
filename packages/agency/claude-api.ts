import { z } from 'zod';
import { ClaudeCalls } from './claude-plan.ts';
import type { PlanFailure, PlanOutcome, PlanRequest, PlanUsage } from './claude-plan.ts';

// The Claude API backend: the same structured call as the Claude plan backend (claude-plan.ts), paid for by an API key. Same
// instructions, effort, thinking and output cap; the plan's `setAside` line is left out because the API adds no note of its
// own. The answer comes the way the Agent SDK gets it: one ordinary (not strict) tool whose input is the answer, checked here
// against the schema, with the problems sent back for another try. The API's own strict output refuses these schemas as too
// large a grammar. Local studies only: the public server refuses it.

export const endpoint = 'https://api.anthropic.com/v1/messages', version = '2026-10-21';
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
/**
 * What a call holds against the installation's dollars: a generous token count for its bytes, all written to the cache, and
 * one whole output cap. Answers run to a tenth of that cap, so it covers the correction turns too.
 */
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

/** The Agent SDK's own tool name, description and replies, so a model is asked and corrected in the same words on both routes. */
export const answerTool = { name: 'StructuredOutput', description: 'Use this tool to return your final response in the requested structured format. You MUST call this tool exactly once at the end of your response to provide the structured output.' };
export const mismatch = 'Output does not match required schema: ', nudge = 'You MUST call the StructuredOutput tool to complete this request. Call this tool now.';
/** Answers a model may give before the call fails: the plan route's `maxTurns`. */
// PLUMBING B1: tries at a well-formed answer.
export const maxAnswers = 3;

const checkers = new Map<string, z.ZodType>();
type Issue = z.core.$ZodIssue;
/** The issues under a "this or null" field, from the side the answer was trying to be. */
const flatten = (issues: readonly Issue[], at: PropertyKey[] = []): string[] => issues.flatMap(issue => {
  const path = [...at, ...issue.path];
  const tried = issue.code === 'invalid_union' ? issue.errors.find(side => !side.some(item => item.code === 'invalid_type' && !item.path.length)) : undefined;
  return tried ? flatten(tried, path) : [(path.length ? '/' + path.join('/') : 'root') + ': ' + issue.message];
});
/** What is wrong with an answer under the JSON schema it was asked for, or null. The SDK checks the same schema, no more. */
export function problemsWith(schema: unknown, value: unknown): string | null {
  const id = JSON.stringify(schema);
  let checker = checkers.get(id);
  if (!checker) checkers.set(id, checker = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]));
  const checked = checker.safeParse(value);
  return checked.success ? null : flatten(checked.error.issues).slice(0, 20).join(', ');
}

type Block = { type?: string; id?: string; name?: string; input?: unknown };
type Reply = { model?: unknown; stop_reason?: string; content?: Block[]; usage?: unknown; error?: { type?: string; message?: unknown; details?: { error_code?: string } | null } };
type Failed = Extract<PlanOutcome, { ok: false }>;

const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
/** The call's tokens and its price. The API counts cache reads and writes apart from `input_tokens`; `input` here has all three. */
function usageOf(data: unknown, rates: ApiRate): PlanUsage | undefined {
  const row = data as { input_tokens?: unknown; output_tokens?: unknown; cache_read_input_tokens?: unknown; cache_creation_input_tokens?: unknown; output_tokens_details?: { thinking_tokens?: unknown } | null } | undefined;
  if (typeof row?.input_tokens !== 'number' || typeof row.output_tokens !== 'number') return undefined;
  const plain = count(row.input_tokens), cached = count(row.cache_read_input_tokens), written = count(row.cache_creation_input_tokens), output = count(row.output_tokens);
  const input = plain + cached + written, rate = rates.long && input > rates.long.over ? rates.long : rates;
  const reasoning = row.output_tokens_details?.thinking_tokens;
  return { input, cached, written, output, ...(typeof reasoning === 'number' ? { reasoning } : {}), notional: Math.ceil(plain * rate.input + written * rate.written + cached * rate.cached + output * rate.output) };
}
const add = (a: PlanUsage | undefined, b: PlanUsage): PlanUsage => a ? { input: a.input + b.input, cached: a.cached + b.cached, written: a.written + b.written, output: a.output + b.output, reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0), notional: a.notional + b.notional } : b;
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
  /** One HTTP request: the API's message, or the failure it comes to. */
  private async send(body: unknown): Promise<{ data?: Reply; failed?: Failed; http?: number; requestId?: string }> {
    let http: number | undefined, requestId: string | undefined;
    try {
      const response = await this.transport(endpoint, { method: 'POST', headers: { 'x-api-key': this.#key, 'anthropic-version': version, 'content-type': 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(this.timeout), body: JSON.stringify(body) });
      http = response.status;
      const rawId = response.headers.get('request-id');
      requestId = rawId && /^req_[\w-]{1,100}$/.test(rawId) && !rawId.includes(this.#key) ? rawId : undefined;
      const raw = await response.text();
      let data: Reply | undefined;
      try { if (!raw.includes(this.#key)) data = JSON.parse(raw) ?? undefined; } catch { /* Not JSON: handled as no data. */ }
      if (response.ok) return { data, http, requestId };
      const code = refusalOf(http, data?.error?.type, data?.error?.details?.error_code);
      // What the API says about a bad request is the only way to tell a refused schema from an empty balance.
      const said = typeof data?.error?.message === 'string' ? ': ' + data.error.message.replace(/sk-ant-[\w-]+/g, '[key]').slice(0, 300) : '.';
      return { failed: { ok: false, code, retryMs: retryAfter(response.headers.get('retry-after')), ...(code === 'model_unavailable' ? { detail: 'The Claude API did not accept the request (HTTP ' + http + ')' + said } : {}) }, http, requestId };
    } catch (failure) {
      // The exception itself is dropped: its message could quote the request.
      return { failed: { ok: false, code: failure instanceof Error && (failure.name === 'TimeoutError' || failure.name === 'AbortError') ? 'timeout' : 'network' }, http, requestId };
    }
  }
  async call(request: PlanRequest, label: Record<string, unknown> = {}): Promise<PlanOutcome> {
    const started = Date.now(), rate = apiRates[request.model];
    const messages: unknown[] = [{ role: 'user', content: request.input }];
    // `tool_choice` stays at its default, as these models refuse a forced tool while they think; no fallback model is
    // named, as another model's answer is not this model's decision. The cache mark covers the tool and the instructions.
    const body = { model: request.model, max_tokens: apiMaxOutput, tools: [{ ...answerTool, input_schema: request.schema }],
      system: [{ type: 'text', text: request.instructions, ...(request.cache ? { cache_control: { type: 'ephemeral' } } : {}) }],
      messages, thinking: { type: 'adaptive' }, output_config: { effort: request.effort } };
    let outcome: PlanOutcome | undefined, usage: PlanUsage | undefined, answers = 0, waits = 0, http: number | undefined, requestId: string | undefined;
    while (!outcome) {
      const reply = await this.send(body);
      http = reply.http; requestId = reply.requestId;
      if (reply.failed) {
        const wait = Math.max(reply.failed.retryMs ?? 0, this.backoff[waits] ?? Infinity);
        if (answers && ['rate_limit', 'provider_unavailable'].includes(reply.failed.code) && wait <= 120_000) {
          // Half-way through a correction the wait is sat out here, so the turns already paid for are not thrown away.
          waits++;
          await new Promise(resolve => setTimeout(resolve, wait * (1 + Math.random() / 4)));
          continue;
        }
        // A call that breaks off after it has cost something is a lost connection: the run asks again, and loses no turn.
        outcome = answers && reply.failed.code !== 'timeout' ? { ...reply.failed, code: 'network' } : reply.failed;
        break;
      }
      const { data } = reply, spent = usageOf(data?.usage, rate);
      answers++;
      if (spent) usage = add(usage, spent);
      const content = Array.isArray(data?.content) ? data.content : [];
      if (data?.stop_reason === 'refusal') outcome = { ok: false, code: 'refused' };
      else if (data?.stop_reason === 'max_tokens') outcome = { ok: false, code: 'incomplete' };
      else if (!spent || typeof data?.model !== 'string' || !data.model.startsWith(request.model)) outcome = { ok: false, code: 'invalid_response' };
      else {
        const calls = content.filter(block => block?.type === 'tool_use');
        const checked = calls.map(block => ({ block, problems: block.name === answerTool.name ? problemsWith(request.schema, block.input) : 'No such tool available: ' + block.name }));
        const good = checked.find(item => item.problems === null);
        // Escapes in the answer could spell the key out only after parsing.
        if (good) outcome = JSON.stringify(good.block.input).includes(this.#key) ? { ok: false, code: 'invalid_response' } : { ok: true, value: good.block.input };
        else if (answers >= maxAnswers) outcome = { ok: false, code: 'invalid_response' };
        else {
          // The whole reply goes back as it came: its thinking blocks are only valid unchanged.
          if (content.length) messages.push({ role: 'assistant', content });
          messages.push({ role: 'user', content: checked.length ? checked.map(({ block, problems }) => ({ type: 'tool_result', tool_use_id: block.id, is_error: true, content: (block.name === answerTool.name ? mismatch : '') + problems })) : nudge });
        }
      }
    }
    this.log({ event: 'call', route: 'api', ...label, model: request.model, effort: request.effort, status: outcome.ok ? 'ok' : outcome.code, http, requestId, ms: Date.now() - started, answers, ...usage });
    return { ...outcome, usage, requestId, answers };
  }
}
