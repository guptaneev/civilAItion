import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { answerTool, apiRates, endpoint, version } from '../agency/claude-api.ts';
import { lock, paths, readJson, recordSpend, spentElsewhere } from './files.ts';
import type { Progress } from './cell.ts';
import type { State } from './queue.ts';
import { answerSchemaJson, answerSchemas, judgePaths, judgeSeed, metrics, readLines } from './judge-items.ts';
import type { Item } from './judge-items.ts';

// Bench judge, part 2: the Messages Batch API, and the money. A batch is paid for once, so everything here is written so a
// crash, a second `collect` or a second `submit` cannot spend twice: an intent is recorded before a batch is asked for and
// matched to the batch afterwards, results are recorded by (batch, item), and a batch's cost is appended to spend.jsonl once.

/** Batch prices are half the list price (the table in packages/agency/claude-api.ts; platform pricing page, Message Batches). */
export const batchDiscount = .5;
/** Output cap of a judging call: a little thinking at low effort, then a choice and a short reason. */
export const maxTokens = 1500;
/** Tokens the API adds around a tool: its own instructions and the tool's definition. */
const toolOverhead = 380;
const jsonSize = (value: unknown) => JSON.stringify(value).length;
/** The share of items a second judge re-judges. */
export const opusShare = .1;
/** The most the judge may spend in all, and what stays reserved for the referees of plan runs still to play (dollars). */
export const judgeLimit = 45, apiLimit = 195, refereeReserve = 6, testLimit = 0.25;
const micro = (dollars: number) => Math.round(dollars * 1_000_000);

// ---------------------------------------------------------------- price

export type Estimate = { items: number; input: { expected: number; worst: number }; output: { expected: number; worst: number }; cost: { expected: number; worst: number } };
const empty = (): Estimate => ({ items: 0, input: { expected: 0, worst: 0 }, output: { expected: 0, worst: 0 }, cost: { expected: 0, worst: 0 } });
/** Tokens and microdollars of one item. Expected: about 3.6 characters a token and a 250-token answer, thinking included. Worst: 2.5 characters a token, as the repo reserves, and the whole output cap. */
export function estimateItem(item: Item, model: string): Estimate {
  const rate = apiRates[model];
  if (!rate) throw new Error('No price for ' + model + '.');
  const chars = item.system.length + item.prompt.length + jsonSize(answerSchemaJson(item.metric));
  const input = { expected: Math.ceil(chars / 3.6) + toolOverhead, worst: Math.ceil(chars / 2.5) + toolOverhead * 2 }, output = { expected: 250, worst: maxTokens };
  const price = (tokens: { input: number; output: number }) => Math.ceil((tokens.input * rate.input + tokens.output * rate.output) * batchDiscount);
  return { items: 1, input, output, cost: { expected: price({ input: input.expected, output: output.expected }), worst: price({ input: input.worst, output: output.worst }) } };
}
export function estimateAll(items: Item[], model: string): Estimate {
  const total = empty();
  for (const item of items) { const one = estimateItem(item, model); total.items++; for (const key of ['input', 'output', 'cost'] as const) for (const kind of ['expected', 'worst'] as const) total[key][kind] += one[key][kind]; }
  return total;
}
/** What a returned message cost, at batch prices. */
export function costOf(usage: unknown, model: string): number {
  const rate = apiRates[model], row = (usage ?? {}) as Record<string, unknown>, count = (key: string) => typeof row[key] === 'number' && Number.isFinite(row[key]) && row[key] > 0 ? row[key] as number : 0;
  return Math.ceil((count('input_tokens') * rate.input + count('cache_creation_input_tokens') * rate.written + count('cache_read_input_tokens') * rate.cached + count('output_tokens') * rate.output) * batchDiscount);
}

/** The items the second judge re-judges: a fixed tenth, chosen by hash, so adding items never changes the choice. */
export const opusSample = (items: Item[]) => items.filter(item => parseInt(createHash('sha256').update(judgeSeed + '\u0000opus\u0000' + item.id).digest('hex').slice(0, 8), 16) / 0x1_0000_0000 < opusShare);

export function requestFor(item: Item, model: string) {
  return { custom_id: item.id, params: { model, max_tokens: maxTokens, tools: [{ ...answerTool, input_schema: answerSchemaJson(item.metric) }], system: [{ type: 'text', text: item.system }],
    messages: [{ role: 'user', content: item.prompt }], thinking: { type: 'adaptive' }, output_config: { effort: 'low' } } };
}

// ---------------------------------------------------------------- the API

export type Env = {
  /** .data/bench-judge */ directory: string;
  /** .data/bench */ bench: string;
  key: string; transport?: typeof fetch; now?: () => number;
};
export class ApiError extends Error { status: number | null; constructor(message: string, status: number | null) { super(message); this.status = status; } }
const base = endpoint + '/batches';
/** A client for the batch endpoints. The key stays in this closure: it is never in a message, a log or an error. */
export function client(env: Pick<Env, 'key' | 'transport'>) {
  const key = env.key.trim(), transport = env.transport ?? fetch;
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('The Claude API key is empty or has characters a key cannot have.');
  async function send(path: string, init: { method: string; body?: unknown } = { method: 'GET' }) {
    let response: Response;
    try { response = await transport(base + path, { method: init.method, headers: { 'x-api-key': key, 'anthropic-version': version, 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(120_000), body: init.body === undefined ? undefined : JSON.stringify(init.body) }); }
    catch (error) { throw new ApiError('The request did not complete (' + (error instanceof Error ? error.name : 'error') + ').', null); }
    const text = await response.text();
    if (text.includes(key)) throw new ApiError('The reply quoted the key and was dropped.', response.status);
    if (!response.ok) { let said = ''; try { const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message; if (typeof message === 'string') said = ': ' + message.slice(0, 300); } catch { /* not JSON */ } throw new ApiError('HTTP ' + response.status + said, response.status); }
    return text;
  }
  return {
    create: async (requests: unknown[]) => JSON.parse(await send('', { method: 'POST', body: { requests } })) as { id: string },
    get: async (id: string) => JSON.parse(await send('/' + encodeURIComponent(id))) as BatchInfo,
    results: async (id: string) => (await send('/' + encodeURIComponent(id) + '/results')).split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as BatchResult),
    /** Newest first, a few pages. */
    list: async (pages = 5) => { const out: BatchInfo[] = []; let after = ''; for (let page = 0; page < pages; page++) { const body = JSON.parse(await send('?limit=100' + after)) as { data: BatchInfo[]; has_more?: boolean; last_id?: string }; out.push(...body.data); if (!body.has_more || !body.last_id) break; after = '&after_id=' + encodeURIComponent(body.last_id); } return out; },
  };
}
export type BatchInfo = { id: string; processing_status: 'in_progress' | 'canceling' | 'ended'; created_at: string; request_counts: Record<'processing' | 'succeeded' | 'errored' | 'canceled' | 'expired', number> };
export type BatchResult = { custom_id: string; result: { type: 'succeeded' | 'errored' | 'canceled' | 'expired'; error?: { error?: { message?: string } }; message?: { model?: string; stop_reason?: string; content?: { type: string; name?: string; input?: unknown }[]; usage?: unknown } } };

// ---------------------------------------------------------------- files

const append = (file: string, value: unknown) => { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, JSON.stringify(value) + '\n'); };
export type Judgment = { id: string; model: string; batch: string; status: 'ok' | 'invalid' | 'errored' | 'expired' | 'canceled'; choice?: string; reason?: string; why?: string; cost: number; at: string };
export type Intent = { intent: string; at: string; kind: 'main' | 'test' | 'opus'; model: string; ids: string[]; worst: number; expected: number; batch?: string; state: 'open' | 'submitted' | 'abandoned' | 'collected'; spent?: number };
type Event = ({ event: 'intent' } & Omit<Intent, 'state' | 'batch' | 'spent'>) | { event: 'submitted'; intent: string; batch: string; at: string } | { event: 'abandoned'; intent: string; at: string; why: string } | { event: 'collected'; batch: string; at: string; cost: number };

/** The batches there have been, in the order written, each with where it stands. */
export function intents(directory: string): Intent[] {
  const out = new Map<string, Intent>();
  for (const event of readLines<Event>(judgePaths(directory).batches)) {
    if (event.event === 'intent') { const { event: _, ...rest } = event; out.set(event.intent, { ...rest, state: 'open' }); continue; }
    if (event.event === 'collected') { for (const item of out.values()) if (item.batch === event.batch) { item.state = 'collected'; item.spent = event.cost; } continue; }
    const item = out.get(event.intent);
    if (!item) continue;
    if (event.event === 'submitted') { item.batch = event.batch; item.state = 'submitted'; } else item.state = 'abandoned';
  }
  return [...out.values()];
}
export const pending = (list: Intent[]) => list.filter(item => item.state === 'open' || item.state === 'submitted');
export const judgments = (directory: string) => readLines<Judgment>(judgePaths(directory).judgments);
export const items = (directory: string) => readLines<Item>(judgePaths(directory).items);

/** Items with an accepted answer from a model, and items it has answered badly twice (not asked again). */
export function settled(list: Judgment[], model: string) {
  const ok = new Set<string>(), bad = new Map<string, number>();
  for (const judgment of list) if (judgment.model === model) { if (judgment.status === 'ok') ok.add(judgment.id); else if (judgment.status === 'invalid') bad.set(judgment.id, (bad.get(judgment.id) ?? 0) + 1); }
  return { ok, done: new Set([...ok, ...[...bad].filter(([, count]) => count >= 2).map(([id]) => id)]) };
}
/** The items a submit would send for a model: not answered, not already on a batch that has not come back. */
export function unjudged(directory: string, model: string, pool = items(directory)) {
  const { done } = settled(judgments(directory), model), busy = new Set(pending(intents(directory)).filter(item => item.model === model).flatMap(item => item.ids));
  return pool.filter(item => !done.has(item.id) && !busy.has(item.id));
}

// ---------------------------------------------------------------- the money

/** Microdollars of real API money spent so far, each run and each outside line counted once (as the queue counts them). */
export function spentSoFar(bench: string) {
  const files = paths(bench), state = readJson<State>(files.state);
  let spent = spentElsewhere(files.spend), judge = 0;
  if (existsSync(files.spend)) for (const line of readFileSync(files.spend, 'utf8').split('\n').filter(Boolean)) { const row = JSON.parse(line) as { what: string; cost: number }; if (/^judge /.test(row.what)) judge += Number(row.cost); }
  for (const [id, cell] of Object.entries(state?.cells ?? {})) spent += cell.status === 'running' ? Math.max(cell.cost, readJson<Progress>(files.run(id).progress)?.cost ?? 0) : cell.cost;
  return { spent, judge };
}
export type Cap = { cap: number; available: number; spent: number; judge: number; pending: number; reason: string };
/** What a new batch may cost at worst: the lower of the judge's own $45 and what is left of the $195 after the $6 for referees, less the worst case of batches not yet collected. */
export function capNow(env: Pick<Env, 'bench' | 'directory'>): Cap {
  const { spent, judge } = spentSoFar(env.bench), waiting = pending(intents(env.directory)).reduce((sum, item) => sum + item.worst, 0);
  const own = micro(judgeLimit) - judge - waiting, shared = micro(apiLimit) - spent - micro(refereeReserve) - waiting;
  return { cap: Math.min(micro(judgeLimit), micro(apiLimit) - spent - micro(refereeReserve)), available: Math.min(own, shared), spent, judge, pending: waiting, reason: own <= shared ? 'the judge\'s own $' + judgeLimit : 'the $' + apiLimit + ' of API dollars less $' + refereeReserve + ' for referees' };
}
export const money = (value: number) => '$' + (value / 1_000_000).toFixed(2);

// ---------------------------------------------------------------- submitting

/** Matches batches that exist but were never recorded (a crash after the request) with their intents, by time and size, or says what to do. */
export async function reconcile(env: Env): Promise<string[]> {
  const notes: string[] = [], files = judgePaths(env.directory), now = env.now ?? Date.now;
  const open = intents(env.directory).filter(item => item.state === 'open');
  if (!open.length) return notes;
  const known = new Set(intents(env.directory).flatMap(item => item.batch ? [item.batch] : [])), listed = await client(env).list();
  for (const item of open) {
    const near = listed.filter(batch => !known.has(batch.id) && Date.parse(batch.created_at) >= Date.parse(item.at) - 120_000 && Object.values(batch.request_counts).reduce((a, b) => a + b, 0) === item.ids.length);
    if (near.length === 1) { known.add(near[0].id); append(files.batches, { event: 'submitted', intent: item.intent, batch: near[0].id, at: new Date(now()).toISOString() } satisfies Event); notes.push('Intent ' + item.intent + ' matched batch ' + near[0].id + '.'); }
    else if (near.length > 1) throw new Error('Intent ' + item.intent + ' could be any of ' + near.length + ' batches (' + near.map(batch => batch.id).join(', ') + '). Nothing was changed: decide which is yours and add a "submitted" line to ' + files.batches + '.');
    else if (now() - Date.parse(item.at) < 10 * 60_000) throw new Error('Intent ' + item.intent + ' has no batch yet and is under ten minutes old: the request may still be arriving. Run collect again later.');
    else { append(files.batches, { event: 'abandoned', intent: item.intent, at: new Date(now()).toISOString(), why: 'no batch found after ten minutes' } satisfies Event); notes.push('Intent ' + item.intent + ' never became a batch; its items are free again.'); }
  }
  return notes;
}

export type SubmitOptions = { kind: 'main' | 'test' | 'opus'; model: string; yes: boolean; limit?: number };
/** Chooses the items for a kind of batch. */
export function chosen(env: Pick<Env, 'directory'>, options: Pick<SubmitOptions, 'kind' | 'model' | 'limit'>): Item[] {
  let pool = items(env.directory);
  if (options.kind === 'opus') pool = opusSample(pool);
  let rest = unjudged(env.directory, options.model, pool);
  if (options.kind === 'test') rest = metrics.flatMap(metric => rest.filter(item => item.metric === metric).sort((a, b) => a.id < b.id ? -1 : 1).slice(0, 2)).slice(0, 8);
  return options.limit ? rest.slice(0, options.limit) : rest;
}
/** Asks for one batch. Refuses without `yes`, over the cap, and with a batch whose request may still be unrecorded. */
export async function submit(env: Env, options: SubmitOptions): Promise<{ batch: string; items: number; worst: number; expected: number } | { refused: string }> {
  if (!options.yes) return { refused: 'Nothing was sent. Run again with --yes to submit.' };
  const files = judgePaths(env.directory);
  mkdirSync(env.directory, { recursive: true });
  const release = lock(files.lock);
  if (!release) return { refused: 'Another judge command is running.' };
  try {
    await reconcile(env);
    const list = chosen(env, options);
    if (!list.length) return { refused: 'Nothing to judge: every item has an answer or is on a batch that has not come back.' };
    const total = estimateAll(list, options.model), cap = capNow(env), limit = options.kind === 'test' ? Math.min(cap.available, micro(testLimit)) : cap.available;
    if (total.cost.worst > limit) return { refused: 'The worst case of ' + list.length + ' items is ' + money(total.cost.worst) + ', over the cap of ' + money(Math.max(0, limit)) + (options.kind === 'test' && limit < cap.available ? ' for a test' : ' (' + cap.reason + '; ' + money(cap.pending) + ' is held for batches not yet collected)') + '.' };
    const intent: Event = { event: 'intent', intent: randomBytes(6).toString('hex'), at: new Date((env.now ?? Date.now)()).toISOString(), kind: options.kind, model: options.model, ids: list.map(item => item.id), worst: total.cost.worst, expected: total.cost.expected };
    append(files.batches, intent);
    let made: { id: string };
    try { made = await client(env).create(list.map(item => requestFor(item, options.model))); } catch (error) {
      // A refusal (a 4xx) means no batch exists; anything else may have been accepted, and is matched by the next reconcile.
      if (error instanceof ApiError && error.status !== null && error.status >= 400 && error.status < 500) { append(files.batches, { event: 'abandoned', intent: intent.intent, at: new Date().toISOString(), why: error.message } satisfies Event); return { refused: 'The API refused the batch: ' + error.message }; }
      throw new Error('The batch request did not finish cleanly, so it may exist. Nothing was resubmitted. Run `collect`: it matches the intent to the batch. (' + (error instanceof Error ? error.message : String(error)) + ')');
    }
    append(files.batches, { event: 'submitted', intent: intent.intent, batch: made.id, at: new Date().toISOString() } satisfies Event);
    return { batch: made.id, items: list.length, worst: total.cost.worst, expected: total.cost.expected };
  } finally { release(); }
}

// ---------------------------------------------------------------- collecting

/** What a returned message says: a valid answer, or why not. */
export function answerOf(item: Item, result: BatchResult['result'], model: string): { status: Judgment['status']; choice?: string; reason?: string; why?: string } {
  if (result.type !== 'succeeded') return { status: result.type, ...(result.error?.error?.message ? { why: result.error.error.message.slice(0, 200) } : {}) };
  const message = result.message;
  if (message?.stop_reason === 'refusal') return { status: 'invalid', why: 'refused' };
  if (message?.stop_reason === 'max_tokens') return { status: 'invalid', why: 'cut off' };
  if (typeof message?.model !== 'string' || !message.model.startsWith(model)) return { status: 'invalid', why: 'another model answered' };
  const call = (message.content ?? []).find(block => block?.type === 'tool_use' && block.name === answerTool.name);
  const checked = answerSchemas[item.metric].safeParse(call?.input);
  return checked.success ? { status: 'ok', choice: checked.data.choice, reason: checked.data.reason } : { status: 'invalid', why: call ? 'does not fit the schema' : 'no answer given' };
}

export type Collected = { batch: string; state: 'waiting' | 'collected'; counts?: BatchInfo['request_counts']; ok?: number; invalid?: number; failed?: number; cost?: number; spendWritten?: boolean };
/** Fetches every batch that has ended, records its answers once, and appends its cost to spend.jsonl once. Safe to run twice. */
export async function collect(env: Env): Promise<{ notes: string[]; batches: Collected[] }> {
  const files = judgePaths(env.directory), spend = paths(env.bench).spend;
  mkdirSync(env.directory, { recursive: true });
  const release = lock(files.lock);
  if (!release) throw new Error('Another judge command is running.');
  try {
    const notes = await reconcile(env), out: Collected[] = [], byId = new Map(items(env.directory).map(item => [item.id, item]));
    for (const entry of intents(env.directory).filter(item => item.state === 'submitted')) {
      const api = client(env), info = await api.get(entry.batch!);
      if (info.processing_status !== 'ended') { out.push({ batch: entry.batch!, state: 'waiting', counts: info.request_counts }); continue; }
      const have = new Set(judgments(env.directory).filter(item => item.batch === entry.batch).map(item => item.id));
      let ok = 0, invalid = 0, failed = 0, cost = 0;
      for (const row of await api.results(entry.batch!)) {
        const item = byId.get(row.custom_id);
        if (!item) continue;
        const answer = answerOf(item, row.result, entry.model), price = row.result.type === 'succeeded' ? costOf(row.result.message?.usage, entry.model) : 0;
        cost += price;
        if (answer.status === 'ok') ok++; else if (answer.status === 'invalid') invalid++; else failed++;
        // A second run after a crash skips what is already written.
        if (!have.has(item.id)) append(files.judgments, { id: item.id, model: entry.model, batch: entry.batch!, ...answer, cost: price, at: new Date((env.now ?? Date.now)()).toISOString() } satisfies Judgment);
      }
      const what = 'judge ' + entry.kind + ' batch ' + entry.batch;
      // The spend line goes in once: a crash after it, before the batch is marked collected, finds it here.
      const written = existsSync(spend) && readFileSync(spend, 'utf8').split('\n').some(line => line && (JSON.parse(line) as { what: string }).what === what);
      if (!written && cost > 0) recordSpend(spend, what, cost, (env.now ?? Date.now)());
      append(files.batches, { event: 'collected', batch: entry.batch!, at: new Date((env.now ?? Date.now)()).toISOString(), cost } satisfies Event);
      out.push({ batch: entry.batch!, state: 'collected', ok, invalid, failed, cost, spendWritten: !written && cost > 0 });
    }
    return { notes, batches: out };
  } finally { release(); }
}
