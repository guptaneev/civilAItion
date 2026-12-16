import { z } from 'zod';
import { chronicleDecisionSchema, collaborativeDecisionSchema, decisionSchema, emergentDecisionSchema, interpretationSchema, interventionSchema, model, operationSchema, probeSchema, ruleSchema, rulingSchema, societyDecisionSchema } from '../contracts/index.ts';
import type { Connector } from '../contracts/index.ts';
import { narratorSchema, residentTurnSchema, ruleCompileSchema, worldRulingProviderSchema, worldTerrainSchema, worldTurnProviderSchema } from '../contracts/settlement.ts';
import { Store, StoreError } from '../store/index.ts';
import type { Purpose } from '../store/index.ts';
import { ClaudePlan, planModel } from './claude-plan.ts';
import type { PlanEffort, PlanOptions } from './claude-plan.ts';
import { ClaudeApi, apiRates, apiReserve } from './claude-api.ts';
import type { ApiOptions } from './claude-api.ts';

const endpoint = 'https://api.openai.com/v1';
/** Microdollars per token, by pinned model snapshot. A model without a rate cannot be reserved for. */
export const rateTable: Record<string, { input: number; cached: number; output: number }> = {
  [model]: { input: 0.75, cached: 0.075, output: 4.5 },
};
const rates = rateTable[model];
/** Byte cap on the serialized view for the legacy shapes. */
const legacyInputCap = 16_000;
const legacyDecisionSchema = decisionSchema.omit({ proposal: true, collaboration: true, chronicle: true });
/**
 * settlement-v1 shapes: a 40 KB input cap, and max output = visible budget + reasoning budget, because reasoning tokens
 * count against max_output_tokens and are billed as output. `purpose` picks the model and the spend line (resident,
 * world or narrator). Each stream owns its section: change the schema in its contracts section (packages/contracts/
 * settlement.ts), bump the shape `name` version when the schema changes, and keep the budgets honest.
 * To add a shape: add it to its stream's section here, add its id to `settlementShapes`, add its parser in
 * apps/server/settlement.ts `parsers`, and a CallResult slot in SettlementInput (and portable.ts).
 */
function settlementShapeTable() {
  // ==== Stream B: agency
  const agency = {
    // v2 (rules '4'): the turn carries a why, partner, names and formation, and the explicit owners, keeper, shares, heir, seat, wording and want terms.
    // v3 (wave 2): the turn carries the household `labour` plan. A resident whose recorded effort is above low gets the
    // reasoning budget again on top of `max` (L4: per-person effort, see `effortMax`).
    // v4 (wave 13): replies and the turn may carry a `pledge`; terms carry `office` (recorded v3 answers still parse).
    resident_turn: { schema: residentTurnSchema, name: 'civil_resident_turn_v4', visible: 1600, reasoning: 900, max: 2500, input: 40_000, purpose: 'resident' },
  } as const;
  // ==== Stream A: codex
  const codex = {
    // v2: the ruling names a codex kind (existing id or a new entry, plus made resources); the turn carries open events with effects and corrections.
    // v3: resource ids are open (any codex resource, E1); world-turn events may bring outsiders who trade (E12).
    // v4 (wave 4, E29): effect kinds are the validator's physical kinds (an enum); targets, holdings, capacity and costs are described as the validator reads them.
    // v5 (wave 13, profile v15): `newTechniques` (nullable; exploration only).
    world_ruling: { schema: worldRulingProviderSchema, name: 'civil_world_ruling_v5', visible: 1900, reasoning: 1100, max: 3000, input: 40_000, purpose: 'world' },
    // v4 (wave 10, profile v12): events may carry a `discovery` (nullable; recorded v3 answers still parse).
    // v5 (wave 13, profile v15): events may carry a `technique`, and traders `prices` (both nullable).
    world_turn: { schema: worldTurnProviderSchema, name: 'civil_world_turn_v5', visible: 1400, reasoning: 900, max: 2300, input: 40_000, purpose: 'world' },
    // One call at founding when the player describes a terrain in a line; the result is recorded in the setup (terrainSpec).
    // v2 (wave 13, profile v15): `techniques` (nullable): what the land's materials can become. Larger visible budget for them.
    world_terrain: { schema: worldTerrainSchema, name: 'civil_world_terrain_v2', visible: 3600, reasoning: 900, max: 4500, input: 40_000, purpose: 'world' },
  } as const;
  // ==== Stream C: rules & governance
  const governance = {
    // v3 (wave 10): compiled effect kinds gain `labour` and `upkeep` (the validator refuses them before profile v12).
    rule_compile: { schema: ruleCompileSchema, name: 'civil_rule_compile_v3', visible: 900, reasoning: 900, max: 1800, input: 40_000, purpose: 'world' },
  } as const;
  // Narrator (shared; Stream G may cite beats in its view, never in instructions).
  const narration = {
    narrator: { schema: narratorSchema, name: 'civil_narrator_v1', visible: 900, reasoning: 500, max: 1400, input: 40_000, purpose: 'narrator' },
  } as const;
  return { ...agency, ...codex, ...governance, ...narration };
}
const shapes = {
  probe: { schema: probeSchema, name: 'civil_probe_v1', max: 160 },
  resident: { schema: legacyDecisionSchema, name: 'civil_resident_v1', max: 1200 },
  emergent_resident: { schema: emergentDecisionSchema, name: 'civil_emergent_resident_v1', max: 1800 },
  collaborative_resident: { schema: collaborativeDecisionSchema, name: 'civil_emergent_resident_v1', max: 2500 },
  chronicle_resident: { schema: chronicleDecisionSchema, name: 'civil_chronicle_resident_v1', max: 1100 },
  society_resident: { schema: societyDecisionSchema, name: 'civil_founder_v2', max: 2300 },
  interpretation: { schema: interpretationSchema, name: 'civil_world_interpretation_v1', max: 1200 },
  smoke_inbox: { schema: legacyDecisionSchema.extend({
    operations: z.array(operationSchema.extend({
      op: z.literal('communicate'), target: z.literal('inbox'), kind: z.null(),
      to: operationSchema.shape.to.min(1).max(1), text: z.string().min(1).max(500),
    })).min(1).max(1),
  }), name: 'civil_smoke_inbox_v1', max: 1200 },
  referee: { schema: rulingSchema, name: 'civil_referee_v1', max: 1200 },
  event: { schema: interventionSchema, name: 'civil_event_v1', max: 1200 },
  rule: { schema: ruleSchema, name: 'civil_rule_v1', max: 2000 },
  audit: { schema: rulingSchema, name: 'civil_audit_v1', max: 1200 },
  ...settlementShapeTable(),
} as const;
export const settlementShapes = ['resident_turn', 'world_ruling', 'world_turn', 'narrator', 'rule_compile'] as const;
export type SettlementShape = typeof settlementShapes[number];
type ShapeInfo = { schema: z.ZodType; name: string; max: number; input?: number; purpose?: Purpose; visible?: number; reasoning?: number };
const shapeInfo = (kind: Inference) => shapes[kind] as ShapeInfo;
export const shapeLimits = (kind: Inference) => ({ input: shapeInfo(kind).input ?? legacyInputCap, output: shapes[kind].max,
  visible: shapeInfo(kind).visible ?? shapes[kind].max, reasoning: shapeInfo(kind).reasoning ?? 0 });
export type Inference = keyof typeof shapes;
/** The structured-output name a shape is sent under (`text.format.name`); fakes route by it, so they never drift from a bump. */
export const shapeName = (kind: Inference) => shapes[kind].name;
type Shape<T extends Inference> = z.output<typeof shapes[T]['schema']>;
type Result<T> = { ok: true; value: T; attempts: number[]; requestId?: string } | { ok: false; code: string; detail: string; attempts: number[]; requestId?: string; retryMs?: number };

const messages: Record<string, string> = {
  unauthorized: 'OpenAI rejected the credential. Reconnect a valid project API key.',
  denied: 'This key lacks permission for the selected OpenAI endpoint.',
  model_unavailable: 'The pinned model is unavailable for this project.',
  quota: 'OpenAI reports a project quota or balance limit.',
  rate_limit: 'OpenAI temporarily rate-limited the request.',
  provider_unavailable: 'OpenAI returned a temporary service error.',
  incomplete: 'OpenAI returned an incomplete structured response.',
  refused: 'The model declined to provide a structured response.',
  invalid_response: 'The provider response did not match the required contract.',
  bad_request: 'OpenAI did not accept the request or its schema.',
  timeout: 'The OpenAI attempt timed out. Its charge could not be confirmed.',
  network: 'The connection ended without a confirmed outcome.',
  disconnected: 'Connect an OpenAI project key first.',
  revoked: 'Playback authorization expired or was revoked.',
  unknown_attempt: 'A previous provider attempt has an uncertain outcome. It was not resent.',
  storage: 'The request journal is unavailable.',
  plan_limit: 'The Claude plan has reached its usage limit. Resume the run after the limit resets.',
  plan_login: 'Claude is not signed in on this machine. Run `claude auth login`, then resume.',
};
const planMessages: Record<string, string> = { rate_limit: 'Claude is throttling the plan. The run can be resumed.', provider_unavailable: 'Claude is temporarily overloaded. The run can be resumed.', model_unavailable: 'This Claude plan cannot use the selected model.',
  bad_request: 'Claude did not accept the request or its schema.', timeout: 'The Claude call timed out.', incomplete: 'Claude returned an incomplete structured response.' };
const apiMessages: Record<string, string> = { unauthorized: 'The Claude API rejected the key. Set a valid ANTHROPIC_API_KEY, then resume the run.', denied: 'This key may not use the Claude API for this request. The run can be resumed.',
  quota: 'The Claude API account is out of credit or at its spend limit. Resume the run once that is settled.', rate_limit: 'The Claude API is rate-limiting this key. The run can be resumed.',
  provider_unavailable: 'The Claude API is temporarily overloaded. The run can be resumed.', model_unavailable: 'This Claude API key cannot use the selected model.', timeout: 'The Claude API call timed out. Its charge could not be confirmed.',
  incomplete: 'Claude returned an incomplete structured response.' };
const error = (code: string, attempts: number[] = [], requestId?: string, retryMs?: number, detail?: string): Result<never> =>
  ({ ok: false, code, detail: detail ?? messages[code] ?? 'The request could not be completed.', attempts, requestId, retryMs });

type UsageRow = { input?: number; cached?: number; output?: number; reasoning?: number; cost?: number };
function parseUsage(data: unknown, rate = rates): UsageRow {
  const values = z.object({
    input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative(),
    input_tokens_details: z.object({ cached_tokens: z.number().int().nonnegative() }).optional(),
    output_tokens_details: z.object({ reasoning_tokens: z.number().int().nonnegative() }).optional(),
  }).safeParse(data);
  if (!values.success) return {};
  const input = values.data.input_tokens, output = values.data.output_tokens;
  const cached = Math.min(input, values.data.input_tokens_details?.cached_tokens ?? 0);
  const reasoning = values.data.output_tokens_details?.reasoning_tokens;
  return { input, cached, output, ...(reasoning === undefined ? {} : { reasoning }),
    cost: Math.ceil((input - cached) * rate.input + cached * rate.cached + output * rate.output) };
}
/** Reservation for settlement-v1 shapes: tokens estimated at request bytes / 3.5 plus the full output cap. */
export function settlementReserve(bodyBytes: number, max: number, rate = rates) {
  return Math.ceil((bodyBytes / 3.5 + 256) * rate.input + max * rate.output);
}
/**
 * What a Claude call, on either route, counts for in a run's own budget (its era envelopes, pacing and dollar cap), in microdollars: the mean
 * cost of a gpt-5.4-mini call of that purpose over the five curated centuries. A run's budget decides how many decisions
 * its residents get, so the charge is flat: priced by tokens or list price, a wordier or dearer model would be handed
 * fewer turns than another.
 */
// PLUMBING B1: the run-budget charge of a Claude call (plan or API), per purpose.
const planPaces: Partial<Record<Purpose, number>> = { resident: 9_420, world: 4_570, narrator: 1_630 };
export const planPace = (purpose: Purpose) => planPaces[purpose] ?? 0;
const responseShape = z.object({
  status: z.string().optional(), usage: z.unknown().optional(), error: z.object({ code: z.string().optional(), type: z.string().optional() }).nullable().optional(),
  output: z.array(z.object({ type: z.string(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional() })).optional(),
});
function retryDelay(value: string | null) {
  if (!value) return undefined;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}

/**
 * The highest per-call concurrency a caller may ask for (settlement rounds ask for `settlementConcurrency`). Wave 3
 * (wall clock): 16, up from 8. A scene's calls are independent and its wall clock is its slowest call, so a scene with
 * more calls than this waits for a second wave; at 15 or more resident calls a year the yearly-review round can carry
 * a dozen. Live wave-3 runs peaked at 7 calls in one scene and saw no rate limiting. Wave 10: 32. The slots are shared by
 * every run on the provider, so a two-seed study (both centuries at once) waited for a second wave whenever the two runs'
 * rounds overlapped past 16; live century2 rounds reached 26 calls, with no rate limiting.
 */
export const maxParallel = 32;
/** L4: output cap for a call at a reasoning effort above low: the shape's reasoning budget again on top of its max. */
/** Reasoning effort sent to the model. `none` (wave 10, a per-purpose setting only, off by default) asks for no reasoning tokens. */
export type Effort = 'none' | 'low' | 'medium' | 'high';
export const effortMax = (kind: Inference, effort?: Effort) =>
  shapes[kind].max + (effort === 'medium' ? shapeInfo(kind).reasoning ?? 0 : effort === 'high' ? 2 * (shapeInfo(kind).reasoning ?? 0) : 0);

export function providerSchema(kind: Inference) {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(shapes[kind].schema, { target: 'draft-7', unrepresentable: 'any' });
  return kind === 'collaborative_resident' ? { ...schema, required: [...(schema.required ?? []), 'collaboration'] } : schema;
}

/** The visitor session a public-mode provider belongs to (apps/server/public.ts). Never holds or derives from a key. */
export type ProviderOwner = { id: string; spendCap: () => number; parallelCap: number; gate: () => { code: string; detail: string } | null };

export class Provider {
  private store: Store;
  private transport: typeof fetch;
  private key: string | null;
  private environmentKey: string | null;
  private generation = 0;
  private active = 0;
  private queue: Array<{ limit: number; resolve: () => void }> = [];
  private connector: Connector;
  private timeout: number;
  private concurrency: number;
  private allowance: () => boolean;
  private owner?: ProviderOwner;
  /** The Claude subscription backend (claude-plan.ts), for Claude models. Absent unless a local caller asks for it. */
  readonly plan?: ClaudePlan;
  /** The Claude API backend (claude-api.ts), paid by key, for calls with route 'api'. Absent unless a local caller passes a key. */
  readonly api?: ClaudeApi;

  /**
   * `owner` (public mode): the visitor session this provider belongs to. Its attempts are charged to that visitor's own
   * spend cap and pass its rate gate; `parallelCap` bounds how many of its calls are in flight at once. A visitor's
   * provider is built with no `envKey`, so it can only ever hold the key that visitor connected.
   */
  constructor(store: Store, options: { transport?: typeof fetch; envKey?: string; timeout?: number; allowance?: () => boolean; concurrency?: number; owner?: ProviderOwner; plan?: PlanOptions; anthropic?: ApiOptions } = {}) {
    if (options.owner && options.plan) throw new Error('A visitor never uses this machine\'s Claude plan.');
    if (options.owner && options.anthropic) throw new Error('A visitor never uses a server-side Claude API key.');
    this.plan = options.plan ? new ClaudePlan(options.plan) : undefined;
    this.api = options.anthropic?.key?.trim() ? new ClaudeApi(options.anthropic) : undefined;
    this.store = store;
    this.transport = options.transport ?? fetch;
    this.timeout = options.timeout ?? 25_000;
    this.concurrency = Number.isInteger(options.concurrency) ? Math.min(4, Math.max(1, options.concurrency!)) : 2;
    this.allowance = options.allowance ?? (() => true);
    this.owner = options.owner;
    this.key = this.environmentKey = options.envKey?.trim() || null;
    this.connector = this.key ? { state: 'connected', model, detail: 'Environment key loaded. Test connection to enable live decisions.' }
      : { state: 'disconnected', model, detail: 'No OpenAI provider attached.' };
  }
  status() { return { ...this.connector }; }
  sessionPermit() {
    const generation = this.generation;
    return () => (this.key !== null || !!this.plan || !!this.api) && this.generation === generation;
  }
  disconnect() {
    this.key = null;
    this.generation++;
    this.connector = { state: 'disconnected', model, detail: 'No OpenAI provider attached.' };
    return this.status();
  }
  async connect(secret: string | null, verify: boolean, binding: string) {
    this.key = secret?.trim() || this.environmentKey;
    const claude = this.plan ?? this.api;
    if (!this.key && claude) {
      this.generation++;
      this.connector = { state: 'connected', model: claude.probeModel, detail: (claude.route === 'plan' ? 'Claude plan' : 'Claude API') + ' selected. Inference verification is pending.' };
      return this.status();
    }
    if (!this.key) return this.disconnect();
    const generation = ++this.generation;
    this.connector = { state: 'connected', model, detail: 'Credential loaded. Inference verification is pending.' };
    if (!verify) return this.status();
    const result = await this.attempt('metadata', null, binding, undefined, () => this.generation === generation);
    if (this.generation === generation) {
      this.connector = result.ok ? { state: 'metadata_verified', model, detail: 'Credential accepted for model metadata. Test connection to verify inference.', requestId: result.requestId }
        : this.failureStatus(result, result.code === 'denied' ? 'metadata_unverified' : 'error');
    }
    return this.status();
  }
  private failureStatus(result: Extract<Result<unknown>, { ok: false }>, state: Connector['state'] = 'error'): Connector {
    return { state, model, detail: result.detail, code: result.code, requestId: result.requestId, cooldownUntil: result.retryMs ? Date.now() + result.retryMs : undefined };
  }
  async test(binding: string, run: string | null = null, permit = this.sessionPermit()) {
    const claude = this.key ? undefined : this.plan ?? this.api;
    if (!this.key && !claude) return this.status();
    const generation = this.generation, probe = claude?.probeModel ?? model;
    const result = await this.infer('probe', run, binding, 'Return the structured health check with ok set to true.', 'Connection health check.', permit, false, { model: probe, route: claude?.route });
    if (this.generation === generation) this.connector = result.ok
      ? { state: 'ready', model: probe, detail: 'Ready for live decisions.', requestId: result.requestId }
      : this.failureStatus(result);
    return this.status();
  }
  /** Concurrency is fixed per provider; settlement-v1 servers construct theirs with 4 (see apps/server). */
  get parallel() { return this.concurrency; }
  /** Highest number of attempts that were in flight at once (for tests and the run report). */
  peak = 0;
  /**
   * `route` (bench) says who pays for a Claude model: 'plan' (the default) or 'api'. The route asked for is the route used:
   * a missing backend is an error, never a quiet switch to the other one. `strategy` and `line` are only recorded.
   */
  async infer<T extends Inference>(kind: T, run: string | null, binding: string, instructions: string, view: unknown, permit: () => boolean, retry = true,
    options: { model?: string; bucket?: string; parallel?: number; effort?: Effort; cacheKey?: string; route?: 'plan' | 'api'; strategy?: string; line?: number } = {}): Promise<Result<Shape<T>>> {
    const generation = this.generation;
    const shape = { ...shapeInfo(kind), max: effortMax(kind, options.effort) };
    const chosen = options.model ?? model;
    const claude = planModel(chosen);
    if (options.route && !claude) return error('model_unavailable', [], undefined, undefined, 'Only a Claude model can take the ' + options.route + ' route.');
    const rate = claude ? rates : rateTable[chosen];
    if (!rate) return error('bad_request', [], undefined, undefined, 'No rate is pinned for the selected model, so its spend cannot be reserved.');
    const input = JSON.stringify(view);
    if (Buffer.byteLength(input) > (shape.input ?? legacyInputCap)) return error('bad_request', [], undefined, undefined, 'The bounded provider input is too large.');
    if (claude) return this.inferClaude(kind, run, binding, claude, instructions, input, permit, options, retry) as Promise<Result<Shape<T>>>;
    // Prompt caching (wave 10): OpenAI caches an identical prompt prefix of 1024 tokens or more. The static part comes first
    // and byte-stable (the instructions, then the shape's schema), the per-call view last (`input`). `prompt_cache_key`
    // routes calls that share a prefix to the same cache; the server keys resident calls by person, so a person's calls
    // (instructions plus the start of their own view) stay warm and no one key carries more than a few calls a minute.
    const effort: Effort = kind === 'probe' ? 'none' : options.effort ?? 'low';
    const body = JSON.stringify({ model: chosen, store: false, instructions, input, reasoning: { effort },
      max_output_tokens: shape.max, text: { format: { type: 'json_schema', name: shape.name, strict: true, schema: providerSchema(kind) } },
      ...(options.cacheKey ? { prompt_cache_key: options.cacheKey.slice(0, 64) } : {}) });
    const authorized = () => generation === this.generation && permit();
    const reserve = shape.purpose ? settlementReserve(Buffer.byteLength(body), shape.max, rate)
      : Math.ceil((Buffer.byteLength(body) + 1024) * rates.input + shape.max * rates.output);
    // Wave 11: the effort sent is recorded on the attempt (the ledger's `effort` column), so a run's mix of efforts is visible.
    const meta = { model: chosen, bucket: options.bucket, parallel: options.parallel ? Math.min(maxParallel, Math.max(1, options.parallel)) : undefined, effort, strategy: options.strategy, line: options.line };
    const first = await this.attempt(kind, run, binding, body, authorized, reserve, meta);
    let result = first;
    if (!first.ok && retry && ['rate_limit', 'provider_unavailable'].includes(first.code)) {
      const delay = first.retryMs ?? 400 + Math.floor(Math.random() * 300);
      if (delay <= 4000 && authorized()) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (authorized()) {
          const second = await this.attempt(kind, run, binding, body, authorized, reserve, meta);
          result = { ...second, attempts: [...first.attempts, ...second.attempts] };
        }
      }
    }
    if (!result.ok) return result;
    return { ...result, value: result.value as Shape<T> };
  }

  /**
   * One call to Claude, on the plan or the API; both keep the same books. `cost` is real money: zero on the plan, the list
   * price on the API (null when a lost connection leaves it unknown, so the reservation stands). `pace` is what the run's
   * budget counts (`planPace`), the same on both routes. A throttled or overloaded call waits and is sent again. A spent
   * plan, a missing login, a refused key or an empty balance is not a resident's silence: it leaves no attempt, so the run
   * pauses and can be resumed.
   */
  private async inferClaude(kind: Inference, run: string | null, binding: string, chosen: string, instructions: string, input: string, permit: () => boolean,
    options: { bucket?: string; effort?: Effort; route?: 'plan' | 'api'; strategy?: string; line?: number }, retry: boolean): Promise<Result<unknown>> {
    const route = options.route ?? 'plan', backend = route === 'api' ? this.api : this.plan;
    if (!backend) return error('disconnected', [], undefined, undefined, route === 'api' ? 'The Claude API route needs an API key, and none was given to this provider.' : 'The Claude plan backend is not enabled for this provider.');
    const rate = apiRates[chosen];
    if (route === 'api' && !rate) return error('model_unavailable', [], undefined, undefined, 'No Claude API rate is pinned for the selected model, so its spend cannot be reserved.');
    const generation = this.generation, authorized = () => generation === this.generation && permit();
    const effort: PlanEffort = !options.effort || options.effort === 'none' ? 'low' : options.effort;
    const schema = providerSchema(kind);
    const bytes = Buffer.byteLength(instructions) + Buffer.byteLength(input) + Buffer.byteLength(JSON.stringify(schema));
    // Held in the run's own budget while the call is out: the same on both routes, so neither is given fewer turns.
    const pace = settlementReserve(bytes, effortMax(kind, options.effort));
    const purpose: Purpose = shapeInfo(kind).purpose ?? (kind === 'probe' ? 'probe' : 'resident');
    const explain = route === 'api' ? apiMessages : planMessages;
    const attempts: number[] = [];
    for (let round = 0; ; round++) {
      let code: string, retryMs: number | undefined, detail: string | undefined;
      await backend.slot();
      try {
        if (!authorized()) return error('revoked', attempts);
        if (!this.allowance()) return error('request_budget', attempts);
        let id: number;
        try { id = this.store.reserve(run, purpose, binding, route === 'api' ? apiReserve(bytes, rate) : pace, { model: chosen, bucket: options.bucket, effort, plan: route === 'plan', pace, route, strategy: options.strategy, line: options.line }); }
        catch (failure) { return failure instanceof StoreError ? error(failure.code, attempts, undefined, undefined, failure.message) : error('storage', attempts); }
        const started = Date.now();
        // A resident's instructions are the same on every turn, many times a minute; the other shapes are too rare to repay a cache write.
        const outcome = await backend.call({ model: chosen, instructions, input, schema, effort, cache: kind === 'resident_turn' }, { run, purpose, shape: kind, binding });
        const checked = outcome.ok ? shapes[kind].schema.safeParse(outcome.value) : null;
        code = !outcome.ok ? outcome.code : checked!.success ? 'accepted' : 'invalid_response';
        if (!outcome.ok) {
          retryMs = outcome.retryMs ?? (outcome.resetsAt ? Math.max(0, outcome.resetsAt * 1000 - Date.now()) : undefined);
          detail = outcome.detail;
        }
        const { usage } = outcome;
        // Refused before any output: nothing was decided, so nothing is recorded against the resident's turn.
        if (!usage?.output && backend.unanswered.includes(code)) this.store.cancelUnsent(id);
        else attempts.push(id);
        if (attempts.includes(id)) this.store.settle(id, { status: code, requestId: outcome.requestId, turns: outcome.answers, cost: route === 'plan' ? 0 : usage?.notional, elapsed: Date.now() - started, ...(usage ? { input: usage.input, cached: usage.cached, output: usage.output, reasoning: usage.reasoning, notional: usage.notional } : {}), pace: planPace(purpose),
          result: code === 'accepted' ? checked!.data : { error: explain[code] ?? messages[code] ?? 'The request could not be completed.' } });
        if (code === 'accepted') return { ok: true, value: checked!.data, attempts, ...(outcome.requestId ? { requestId: outcome.requestId } : {}) };
      } finally { backend.release(); }
      // Only the API says how long to wait; a wait too long to sit out is a pause.
      const asked = route === 'api' ? retryMs ?? 0 : 0;
      if (!retry || !['rate_limit', 'provider_unavailable'].includes(code) || round >= backend.backoff.length || asked > 120_000 || !authorized())
        return error(code, attempts, undefined, retryMs, detail ?? explain[code]);
      await new Promise(resolve => setTimeout(resolve, Math.max(asked, backend.backoff[round]) * (1 + Math.random() / 4)));
    }
  }

  private async slot(limit = this.concurrency) {
    if (this.owner) limit = Math.min(limit, this.owner.parallelCap);
    if (this.active < limit) this.active++;
    else await new Promise<void>(resolve => this.queue.push({ limit, resolve }));
  }
  private release() {
    this.active--;
    const index = this.queue.findIndex(item => this.active < item.limit);
    if (index >= 0) { this.active++; this.queue.splice(index, 1)[0].resolve(); }
  }
  private async attempt(kind: Inference | 'metadata', run: string | null, binding: string, body: string | undefined, permit: () => boolean, reserve = 0,
    meta: { model?: string; bucket?: string; parallel?: number; effort?: Effort; strategy?: string; line?: number } = {}): Promise<Result<unknown>> {
    const declared = kind === 'metadata' ? undefined : shapeInfo(kind).purpose;
    const purpose: Purpose = declared ?? (kind === 'smoke_inbox' || kind === 'emergent_resident' || kind === 'collaborative_resident' || kind === 'chronicle_resident' || kind === 'society_resident'
      ? 'resident' : kind === 'interpretation' ? 'referee' : kind as Purpose);
    const chosen = meta.model ?? model;
    await this.slot(meta.parallel);
    this.peak = Math.max(this.peak, this.active);
    try {
      if (!permit()) return error('revoked');
      if (!this.allowance()) return error('request_budget', [], undefined, undefined, 'The explicit evaluation request limit is exhausted.');
      const gate = this.owner?.gate();
      if (gate) return error(gate.code, [], undefined, undefined, gate.detail);
      const key = this.key;
      if (!key) return error('disconnected');
      let id: number;
      try { id = this.store.reserve(run, purpose, binding, reserve, { model: chosen, bucket: meta.bucket, effort: meta.effort, route: 'openai', strategy: meta.strategy, line: meta.line, ...(this.owner ? { owner: { id: this.owner.id, spendCap: this.owner.spendCap() } } : {}) }); }
      catch (failure) {
        return failure instanceof StoreError ? error(failure.code, [], undefined, undefined, failure.message) : error('storage');
      }
      if (!permit() || this.key !== key) { this.store.cancelUnsent(id); return error('revoked'); }
      const started = Date.now();
      let requestId: string | undefined;
      let outcome: Result<unknown>;
      let usage: UsageRow = {};
      let knownCost: number | undefined;
      try {
        const response = await this.transport(endpoint + (purpose === 'metadata' ? '/models/' + model : '/responses'), {
          method: purpose === 'metadata' ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}) },
          body, signal: AbortSignal.timeout(this.timeout), redirect: 'error',
        });
        const rawId = response.headers.get('x-request-id');
        requestId = rawId && /^req_[\w-]{1,100}$/.test(rawId) && !rawId.includes(key) ? rawId : undefined;
        const raw = await response.text();
        let data: unknown;
        try { if (raw.length <= 160_000 && !raw.includes(key)) data = JSON.parse(raw); } catch { /* Invalid provider payload. */ }
        const parsed = responseShape.safeParse(data);
        usage = parseUsage(parsed.success ? parsed.data.usage : undefined, rateTable[chosen] ?? rates);
        const invalid = () => error('invalid_response', [id], requestId);
        if (!response.ok) {
          const reason = parsed.success ? parsed.data.error?.code ?? parsed.data.error?.type : undefined;
          const code = response.status === 401 ? 'unauthorized' : response.status === 403 ? 'denied' : response.status === 404 || reason === 'model_not_found' ? 'model_unavailable'
            : response.status === 429 ? /quota|billing|balance/i.test(reason ?? '') ? 'quota' : 'rate_limit' : response.status >= 500 ? 'provider_unavailable' : 'bad_request';
          if (response.status < 500) knownCost = 0;
          outcome = error(code, [id], requestId, retryDelay(response.headers.get('retry-after')));
        } else if (purpose === 'metadata') {
          knownCost = 0;
          outcome = data && typeof data === 'object' && 'id' in data && data.id === model ? { ok: true, value: true, attempts: [id], requestId } : invalid();
        } else if (!parsed.success) outcome = invalid();
        else {
          const value = parsed.data;
          const content = value.output?.filter(item => item.type === 'message').flatMap(item => item.content ?? []) ?? [];
          const text = content.filter(item => item.type === 'output_text');
          if (value.status === 'incomplete') outcome = error('incomplete', [id], requestId);
          else if (content.some(item => item.type === 'refusal')) outcome = error('refused', [id], requestId);
          else if (value.status !== 'completed' || text.length !== 1 || !text[0].text || usage.cost === undefined) outcome = invalid();
          else {
            try {
              if (text[0].text.length > 16_000 || text[0].text.includes(key)) throw new Error('Invalid structured output.');
              const checked = shapes[kind as Inference].schema.safeParse(JSON.parse(text[0].text));
              if (checked.success && JSON.stringify(checked.data).includes(key)) throw new Error('Credential in result.');
              outcome = checked.success ? { ok: true, value: checked.data, attempts: [id], requestId } : invalid();
            } catch { outcome = invalid(); }
          }
        }
      } catch (failure) {
        outcome = error(failure instanceof Error && (failure.name === 'TimeoutError' || failure.name === 'AbortError') ? 'timeout' : 'network', [id], requestId);
      }
      this.store.settle(id, { ...usage, cost: usage.cost ?? knownCost, status: outcome.ok ? 'accepted' : outcome.code, requestId, elapsed: Date.now() - started,
        result: outcome.ok ? outcome.value : { error: outcome.detail } });
      return outcome;
    } finally { this.release(); }
  }
}
