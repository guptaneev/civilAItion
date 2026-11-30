import { z } from 'zod';
import { chronicleDecisionSchema, collaborativeDecisionSchema, decisionSchema, emergentDecisionSchema, interpretationSchema, interventionSchema, model, operationSchema, probeSchema, ruleSchema, rulingSchema, societyDecisionSchema } from '../contracts/index.ts';
import type { Connector } from '../contracts/index.ts';
import { Store, StoreError } from '../store/index.ts';
import type { Purpose } from '../store/index.ts';

const endpoint = 'https://api.openai.com/v1';
const rates = { input: 0.75, cached: 0.075, output: 4.5 };
const legacyDecisionSchema = decisionSchema.omit({ proposal: true, collaboration: true, chronicle: true });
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
} as const;
type Inference = keyof typeof shapes;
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
};
const error = (code: string, attempts: number[] = [], requestId?: string, retryMs?: number, detail?: string): Result<never> =>
  ({ ok: false, code, detail: detail ?? messages[code] ?? 'The request could not be completed.', attempts, requestId, retryMs });

function parseUsage(data: unknown) {
  const values = z.object({
    input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative(),
    input_tokens_details: z.object({ cached_tokens: z.number().int().nonnegative() }).optional(),
  }).safeParse(data);
  if (!values.success) return {};
  const input = values.data.input_tokens, output = values.data.output_tokens;
  const cached = Math.min(input, values.data.input_tokens_details?.cached_tokens ?? 0);
  return { input, cached, output, cost: Math.ceil((input - cached) * rates.input + cached * rates.cached + output * rates.output) };
}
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

export function providerSchema(kind: Inference) {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(shapes[kind].schema, { target: 'draft-7', unrepresentable: 'any' });
  return kind === 'collaborative_resident' ? { ...schema, required: [...(schema.required ?? []), 'collaboration'] } : schema;
}

export class Provider {
  private store: Store;
  private transport: typeof fetch;
  private key: string | null;
  private environmentKey: string | null;
  private generation = 0;
  private active = 0;
  private queue: Array<() => void> = [];
  private connector: Connector;
  private timeout: number;
  private concurrency: number;
  private allowance: () => boolean;

  constructor(store: Store, options: { transport?: typeof fetch; envKey?: string; timeout?: number; allowance?: () => boolean; concurrency?: number } = {}) {
    this.store = store;
    this.transport = options.transport ?? fetch;
    this.timeout = options.timeout ?? 25_000;
    this.concurrency = Number.isInteger(options.concurrency) ? Math.min(4, Math.max(1, options.concurrency!)) : 2;
    this.allowance = options.allowance ?? (() => true);
    this.key = this.environmentKey = options.envKey?.trim() || null;
    this.connector = this.key ? { state: 'connected', model, detail: 'Environment key loaded. Test connection to enable live decisions.' }
      : { state: 'disconnected', model, detail: 'No OpenAI provider attached.' };
  }
  status() { return { ...this.connector }; }
  sessionPermit() {
    const generation = this.generation;
    return () => this.key !== null && this.generation === generation;
  }
  disconnect() {
    this.key = null;
    this.generation++;
    this.connector = { state: 'disconnected', model, detail: 'No OpenAI provider attached.' };
    return this.status();
  }
  async connect(secret: string | null, verify: boolean, binding: string) {
    this.key = secret?.trim() || this.environmentKey;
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
    if (!this.key) return this.status();
    const generation = this.generation;
    const result = await this.infer('probe', run, binding, 'Return the structured health check with ok set to true.', 'Connection health check.', permit, false);
    if (this.generation === generation) this.connector = result.ok
      ? { state: 'ready', model, detail: 'Ready for live decisions.', requestId: result.requestId }
      : this.failureStatus(result);
    return this.status();
  }
  async infer<T extends Inference>(kind: T, run: string | null, binding: string, instructions: string, view: unknown, permit: () => boolean, retry = true): Promise<Result<Shape<T>>> {
    const generation = this.generation;
    const shape = shapes[kind];
    const input = JSON.stringify(view);
    if (Buffer.byteLength(input) > 16_000) return error('bad_request', [], undefined, undefined, 'The bounded provider input is too large.');
    const body = JSON.stringify({ model, store: false, instructions, input, reasoning: { effort: kind === 'probe' ? 'none' : 'low' },
      max_output_tokens: shape.max, text: { format: { type: 'json_schema', name: shape.name, strict: true, schema: providerSchema(kind) } } });
    const authorized = () => generation === this.generation && permit();
    const reserve = Math.ceil((Buffer.byteLength(body) + 1024) * rates.input + shape.max * rates.output);
    const first = await this.attempt(kind, run, binding, body, authorized, reserve);
    let result = first;
    if (!first.ok && retry && ['rate_limit', 'provider_unavailable'].includes(first.code)) {
      const delay = first.retryMs ?? 400 + Math.floor(Math.random() * 300);
      if (delay <= 4000 && authorized()) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (authorized()) {
          const second = await this.attempt(kind, run, binding, body, authorized, reserve);
          result = { ...second, attempts: [...first.attempts, ...second.attempts] };
        }
      }
    }
    if (!result.ok) return result;
    return { ...result, value: result.value as Shape<T> };
  }

  private async slot() {
    if (this.active < this.concurrency) this.active++;
    else await new Promise<void>(resolve => this.queue.push(resolve));
  }
  private release() {
    const next = this.queue.shift();
    if (next) next(); else this.active--;
  }
  private async attempt(kind: Inference | 'metadata', run: string | null, binding: string, body: string | undefined, permit: () => boolean, reserve = 0): Promise<Result<unknown>> {
    const purpose: Purpose = kind === 'smoke_inbox' || kind === 'emergent_resident' || kind === 'collaborative_resident' || kind === 'chronicle_resident' || kind === 'society_resident'
      ? 'resident' : kind === 'interpretation' ? 'referee' : kind;
    await this.slot();
    try {
      if (!permit()) return error('revoked');
      if (!this.allowance()) return error('request_budget', [], undefined, undefined, 'The explicit evaluation request limit is exhausted.');
      const key = this.key;
      if (!key) return error('disconnected');
      let id: number;
      try { id = this.store.reserve(run, purpose, binding, reserve); }
      catch (failure) {
        return failure instanceof StoreError ? error(failure.code, [], undefined, undefined, failure.message) : error('storage');
      }
      if (!permit() || this.key !== key) { this.store.cancelUnsent(id); return error('revoked'); }
      const started = Date.now();
      let requestId: string | undefined;
      let outcome: Result<unknown>;
      let usage: ReturnType<typeof parseUsage> = {};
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
        usage = parseUsage(parsed.success ? parsed.data.usage : undefined);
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
