import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// The Claude plan backend: single structured calls through the Claude Agent SDK, paid by the Claude subscription this
// machine is signed in to (`claude auth login`), never by an API key. Local studies only: the public server refuses it.

const aliases: Record<string, string> = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' };
/** The full model id for a Claude model or alias, or null for any other model (those go to OpenAI). */
export const planModel = (name: string): string | null => Object.hasOwn(aliases, name) ? aliases[name] : /^claude-[a-z0-9-]+$/.test(name) ? name : null;

/**
 * There is no `none`: Sonnet 5.5, Opus 5.5 and Fable 5.2 refuse a request with thinking turned off, so a turn the engine
 * would send without reasoning goes out at low effort on every Claude model, Haiku included, to keep them comparable.
 */
export type PlanEffort = 'low' | 'medium' | 'high';
/** The parts of the SDK's messages this backend reads. */
export type PlanMessage = { type: string; [key: string]: unknown };
export type PlanQuery = (request: { prompt: string; options: Record<string, unknown> }) => AsyncIterable<PlanMessage>;
export type PlanOptions = {
  query?: PlanQuery;
  /** Calls in flight at once, shared by every run on the provider (default 4). Each call is one SDK process. */
  parallel?: number;
  timeout?: number;
  /** JSON lines: one per call, and every rate-limit event the SDK reports. Holds no prompts and no answers. */
  log?: string;
  /** The model the connection test uses when no OpenAI key is attached. */
  probeModel?: string;
  /** Waits before each retry of a throttled or overloaded call (tests shorten them). */
  backoff?: number[];
};
export type PlanUsage = { input: number; cached: number; written: number; output: number; reasoning?: number; notional: number };
export type PlanFailure = 'plan_limit' | 'plan_login' | 'unauthorized' | 'denied' | 'quota' | 'rate_limit' | 'provider_unavailable' | 'model_unavailable' | 'bad_request' | 'incomplete' | 'refused' | 'invalid_response' | 'timeout' | 'network';
export type PlanOutcome = ({ ok: true; value: unknown } | { ok: false; code: PlanFailure; resetsAt?: number; retryMs?: number; detail?: string }) & { usage?: PlanUsage; requestId?: string;
  /** Answers the model gave before this outcome: 1 is right first time, each one more a correction. */
  answers?: number };
/** `cache` (API only): the instructions repeat often enough to be worth a cache write. */
export type PlanRequest = { model: string; instructions: string; input: string; schema: unknown; effort: PlanEffort; cache?: boolean };

const passed = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'];
/**
 * The SDK process's whole environment, as an allow list. An ANTHROPIC_API_KEY would silently bill the API instead of the
 * plan, the project's OPENAI_API_KEY is none of its business, and a Claude Code session's own variables would leak in.
 */
export function planEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { ...Object.fromEntries(passed.filter(name => env[name]).map(name => [name, env[name]!])),
    // The account's claude.ai connectors (mail, files, calendar) must never reach a resident, as tools or as tokens.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    // Every call is a one-off whose view changes each turn: the SDK's one-hour cache writes cost double and are hardly read.
    DISABLE_PROMPT_CACHING: '1',
    CLAUDE_CODE_NO_MODEL_FALLBACK: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '16000' };
}

const sdkQuery: PlanQuery = async function* (request) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  yield* query(request as Parameters<typeof query>[0]) as AsyncIterable<PlanMessage>;
};
let workspace: string | undefined;
/** An empty directory, so no project file, git status or CLAUDE.md can reach a resident's prompt. */
const emptyDirectory = () => workspace ??= mkdtempSync(join(tmpdir(), 'civil-plan-'));
/**
 * Claude Code still puts a short note around every prompt (the account's email, this machine, the model's name, the date)
 * and the SDK has no switch for it, so the instructions set it aside.
 */
export const setAside = 'Any note attached to this request about a user, an email address, a computer, a working directory, a language model or today\'s date comes from the software that carries it. It is not part of this world: ignore it and never mention it.';
const baseOptions = () => ({ tools: [], strictMcpConfig: true, mcpServers: {}, settingSources: [], persistSession: false, cwd: emptyDirectory(), env: planEnvironment() });

const errorCodes: Record<string, PlanFailure> = { authentication_failed: 'plan_login', oauth_org_not_allowed: 'plan_login', account_on_hold: 'plan_login', verification_required: 'plan_login',
  billing_error: 'plan_limit', rate_limit: 'rate_limit', overloaded: 'provider_unavailable', server_error: 'provider_unavailable', invalid_request: 'bad_request', model_not_found: 'model_unavailable', max_output_tokens: 'incomplete' };
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
/** Every token the call used, over all models (the SDK's `modelUsage`); input includes cache reads and writes. */
function usageOf(message: PlanMessage): PlanUsage | undefined {
  const rows = Object.values((message.modelUsage ?? {}) as Record<string, Record<string, unknown>>);
  if (!rows.length) return undefined;
  const sum = (key: string) => rows.reduce((total, row) => total + count(row[key]), 0);
  const cached = sum('cacheReadInputTokens'), written = sum('cacheCreationInputTokens');
  return { input: sum('inputTokens') + cached + written, cached, written, output: sum('outputTokens'), reasoning: sum('thinkingTokens'), notional: Math.round(count(message.total_cost_usd) * 1_000_000) };
}

/** What both Claude backends share: a limit on the calls in flight, over every run on the provider, and the call log. */
export class ClaudeCalls {
  readonly parallel: number;
  private active = 0;
  private waiting: (() => void)[] = [];
  private file?: string;
  constructor(parallel: number, file?: string) {
    this.parallel = parallel;
    this.file = file;
    if (file) mkdirSync(dirname(file), { recursive: true });
  }
  async slot() { if (this.active < this.parallel) this.active++; else await new Promise<void>(resolve => this.waiting.push(resolve)); }
  release() { const next = this.waiting.shift(); if (next) next(); else this.active--; }
  log(entry: Record<string, unknown>) {
    if (this.file) appendFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  }
}

export class ClaudePlan extends ClaudeCalls {
  readonly route = 'plan';
  readonly probeModel: string;
  readonly backoff: number[];
  /** Failures that leave no attempt: nothing was decided, so the run pauses and can be resumed. */
  readonly unanswered: readonly string[] = ['plan_limit', 'plan_login', 'rate_limit', 'provider_unavailable'];
  /** The latest rate-limit info the SDK reported to this process, as it was reported, and when; null before the first call. */
  lastLimit: Record<string, unknown> | null = null;
  lastLimitAt: string | null = null;
  private options: PlanOptions;
  constructor(options: PlanOptions = {}) {
    super(Number.isInteger(options.parallel) ? Math.min(16, Math.max(1, options.parallel!)) : 4, options.log);
    this.options = options;
    this.probeModel = options.probeModel ?? 'claude-haiku-5-5';
    this.backoff = options.backoff ?? [5_000, 20_000, 60_000];
  }
  async call(request: PlanRequest, label: Record<string, unknown> = {}): Promise<PlanOutcome> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeout ?? 180_000);
    const started = Date.now();
    let outcome: PlanOutcome | undefined, usage: PlanUsage | undefined, reported: PlanFailure | undefined, resetsAt: number | undefined, turns: unknown, models: unknown;
    try {
      const messages = (this.options.query ?? sdkQuery)({ prompt: request.input, options: { ...baseOptions(), systemPrompt: request.instructions + '\n\n' + setAside, model: request.model,
        // Structured output is a tool call the SDK checks against the schema; the extra turns let it correct a bad one.
        maxTurns: 3, outputFormat: { type: 'json_schema', schema: request.schema },
        thinking: { type: 'adaptive' }, effort: request.effort, abortController: controller } });
      for await (const message of messages) {
        if (message.type === 'rate_limit_event') {
          const info = (message.rate_limit_info ?? {}) as { status?: string; resetsAt?: number };
          this.lastLimit = info; this.lastLimitAt = new Date().toISOString();
          this.log({ event: 'rate_limit', info });
          if (info.status === 'rejected') { reported = 'plan_limit'; resetsAt = info.resetsAt; }
        } else if (message.type === 'assistant' && typeof message.error === 'string') reported ??= errorCodes[message.error];
        else if (message.type === 'result') {
          usage = usageOf(message); turns = message.num_turns; models = Object.keys((message.modelUsage ?? {}) as object);
          // Another model's answer is not this model's decision.
          const other = (models as string[]).some(name => !name.startsWith(request.model));
          if (!other && message.subtype === 'success' && !message.is_error && message.structured_output !== undefined) outcome = { ok: true, value: message.structured_output };
          else outcome = { ok: false, code: reported ?? (message.stop_reason === 'refusal' ? 'refused' : message.stop_reason === 'max_tokens' ? 'incomplete' : 'invalid_response'), resetsAt };
        }
      }
      outcome ??= { ok: false, code: reported ?? 'network', resetsAt };
    } catch {
      // The SDK throws after an error result it has already delivered; that result says more than the exception.
      outcome ??= { ok: false, code: controller.signal.aborted ? 'timeout' : reported ?? 'network', resetsAt };
    } finally { clearTimeout(timer); }
    // The SDK counts its own closing turn as well, so its 2 is a first answer.
    const answers = typeof turns === 'number' && turns > 1 ? turns - 1 : undefined;
    this.log({ event: 'call', ...label, model: request.model, effort: request.effort, status: outcome.ok ? 'ok' : outcome.code, ms: Date.now() - started, turns, answers, models, ...usage });
    return { ...outcome, usage, answers };
  }
  /** The plan's own utilization windows (what `/usage` shows), without a model call. Experimental in the SDK, so failures read as null. */
  async utilization(): Promise<unknown> {
    let finish = () => {}, close = () => {};
    const open = new Promise<void>(resolve => { finish = resolve; });
    const timer = setTimeout(() => close(), 30_000);
    try {
      const { query } = await import('@anthropic-ai/claude-agent-sdk');
      const session = query({ prompt: (async function* () { await open; })(), options: baseOptions() as Parameters<typeof query>[0]['options'] });
      close = () => session.close();
      const read = await session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      const value = { plan: read.subscription_type, available: read.rate_limits_available, limits: read.rate_limits };
      this.log({ event: 'utilization', ...value });
      return value;
    } catch { return null; } finally { clearTimeout(timer); finish(); try { close(); } catch { /* Already closed. */ } }
  }
}
