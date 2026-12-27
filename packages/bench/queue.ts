import { createHash, randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planEnvironment } from '../agency/claude-plan.ts';
import { busy } from './cell.ts';
import type { PauseCode, Progress, Task } from './cell.ts';
import { ledger, lock, locked, paths, readJson, spentElsewhere, writeJson } from './files.ts';
import { apiReserveFor, limits as specLimits, models, selected, uses } from './spec.ts';
import type { Cell } from './spec.ts';
import { calibrationRuns, capacity, expectedShare, measure, trim, Usage } from './usage.ts';
import type { Forecast, Measured } from './usage.ts';
import { worldFile } from './worlds.ts';

// The bench daemon: starts cells in order of priority, one process each, inside the plan's weekly windows and the API's
// dollars, and picks everything up again after a limit, a crash or a reboot. Its state file only remembers decisions;
// what a run did is read from the run's own files, so nothing is played twice and nothing finished is lost.

export type CellStatus = 'queued' | 'running' | 'paused' | 'complete' | 'parked' | 'trimmed';
type Windows = { shared: number | null; fable: number | null };
export type CellState = {
  status: CellStatus; launches: number; crashes: number; waits: number; resumeAt: number; reason?: string;
  startedAt?: number; finishedAt?: number;
  /** API microdollars this run may use in total, and has used. */
  cap: number; cost: number;
  /** The plan's windows when the run first started and when it finished, and the run's own share of them (usage.ts). */
  before?: Windows; after?: Windows; share?: { shared: number; fable: number };
};
export type State = {
  version: 1; status: 'running' | 'stopping' | 'stopped' | 'finished'; reason?: string; pid: number; startedAt: number; heartbeat: number; only: string | null;
  /** The signed-in Claude account, as a salted hash: enough to notice another one, useless for anything else. */
  salt: string; account: string | null;
  cells: Record<string, CellState>;
  windows: { shared: { utilization: number; resetsAt: number; at: number } | null; fable: { utilization: number; resetsAt: number; at: number } | null; limit: string | null };
  api: { spent: number; reserved: number; holdUntil: number };
  measured: Measured; forecast: (Forecast & { unmeasuredFable: number; at: number }) | null; finishedPlan: number; calibratedAt: number;
  /** Why nothing more starts in a pool, for `status`, and the cells next in line. */
  blocked: Partial<Record<Cell['pool'], string>>; next: string[];
};
export type Handle = { pid: number; done: () => boolean; code: () => number | null; stop: () => void };
export type Settings = { -readonly [key in keyof typeof specLimits]: (typeof specLimits)[key] extends number ? number : (typeof specLimits)[key] };
export type DaemonOptions = {
  directory: string; worlds?: string; cells: Cell[]; only?: string | null;
  launch: (task: Task, key: string | null) => Handle;
  /** The API key as .env has it now. */
  key: () => string | null;
  /** Whatever identifies the signed-in Claude account, or null when nobody is signed in or it cannot be told. */
  account: () => Promise<string | null>;
  /** One tiny plan call, logged to the probe file, so the windows are read again. */
  probe: () => Promise<void>;
  now?: () => number; log?: (line: string) => void; tickMs?: number; settings?: Partial<Settings>;
  /** Take a changed account as the expected one from now on. */
  acceptAccount?: boolean;
  /** End instead of waiting when all that is left lacks a key or a world (for `run <cell>`). */
  foreground?: boolean;
  /** Give parked runs another chance (their cause was mended). */
  retryParked?: boolean;
};

const minute = 60_000;
/** PLUMBING: waits. A reset is trusted two minutes late; a window reading is good for ten minutes; an unknown limit is asked about every half hour. */
export const timing = { resetMargin: 2 * minute, fresh: 10 * minute, poll: 30 * minute, account: 5 * minute, crash: 30_000, provider: 5 * minute, hold: 30 * minute, heartbeat: 30_000 };
/** A crashed run is started again this many times, then parked. */
export const crashRetries = 3;
export const accountHash = (salt: string, identity: string) => createHash('sha256').update(salt + '\n' + identity).digest('hex');
export const accountProblem = 'The signed-in Claude account is not the one this bench started with. Sign in to that one, or run `start --accept-account` to go on with this one.';
const dollars = (micro: number) => '$' + (micro / 1_000_000).toFixed(2);
const freshCell = (cell: Cell): CellState => ({ status: 'queued', launches: 0, crashes: 0, waits: 0, resumeAt: 0, cap: apiReserveFor(cell), cost: 0 });

export class Daemon {
  state: State;
  readonly usage = new Usage();
  private options: DaemonOptions;
  private files: ReturnType<typeof paths>;
  private handles = new Map<string, Handle>();
  private cells: Map<string, Cell>;
  private limits: Settings;
  private now: () => number;
  private log: (line: string) => void;
  private release: () => void;
  private stopping = false;
  private probedAt = -Infinity;
  private accountAt = -Infinity;
  private accountOk: boolean | null = null;
  private written = '';
  private writtenAt = -Infinity;
  private wake = () => {};
  private only: string | null;
  private asked = new Set<string>();
  private books: { spent: number; reserved: number } | null = null;

  constructor(options: DaemonOptions) {
    this.options = options; this.now = options.now ?? Date.now; this.log = options.log ?? (() => {});
    this.files = paths(options.directory); this.limits = { ...specLimits, ...options.settings };
    this.cells = new Map(options.cells.map(cell => [cell.id, cell]));
    let release = lock(this.files.lock);
    // `status` may be looking at the lock at this very moment.
    for (let tries = 0; !release && tries < 20; tries++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); release = lock(this.files.lock); }
    if (!release) throw new Error('The bench is already running.');
    this.release = release;
    try {
      const saved = readJson<State>(this.files.state);
      const state: State = saved ?? { version: 1, status: 'running', pid: 0, startedAt: 0, heartbeat: 0, only: null, salt: randomBytes(16).toString('hex'), account: null, cells: {}, windows: { shared: null, fable: null, limit: null },
        api: { spent: 0, reserved: 0, holdUntil: 0 }, measured: {}, forecast: null, finishedPlan: 0, calibratedAt: 0, blocked: {}, next: [] };
      Object.assign(state, { status: 'running', reason: undefined, pid: process.pid, startedAt: this.now() });
      // What a start is limited to stays in force over a crash: a plain `start` resumes the gate, it does not open the sweep.
      this.only = options.only === undefined ? state.only : options.only === 'all' ? null : options.only;
      if (!options.foreground) state.only = this.only;
      if (options.acceptAccount) state.account = null;
      if (this.only && !options.cells.some(cell => selected(cell, this.only))) throw new Error('No cell or block is called ' + this.only + '.');
      this.state = state;
      for (const cell of options.cells) this.adopt(cell);
      if (options.retryParked) for (const item of Object.values(state.cells)) if (item.status === 'parked') Object.assign(item, { status: item.launches ? 'paused' : 'queued', crashes: 0, resumeAt: 0, reason: undefined, finishedAt: undefined });
      writeFileSync(this.files.pid, process.pid + '\n');
      this.save(true);
    } catch (error) { release(); throw error; }
  }
  /** Finds out what became of a cell while no daemon was watching. */
  private adopt(cell: Cell) {
    const state = this.state.cells[cell.id] ??= freshCell(cell), run = this.files.run(cell.id), progress = readJson<Progress>(run.progress);
    if (locked(run.lock)) {
      // Its process outlived the last daemon. It is watched by its lock; its progress file names its process.
      state.status = 'running'; state.launches = Math.max(state.launches, progress?.launch ?? 0);
      this.handles.set(cell.id, this.watch(cell.id));
    } else if (progress && progress.status !== 'running' && (progress.launch > state.launches || state.status === 'running' && progress.launch === state.launches)) {
      state.launches = progress.launch; this.settle(cell, null);
    } else if (state.status === 'running') this.pause(cell.id, 0, 'interrupted');
    if (state.status !== 'running' && uses(cell, 'api')) state.cost = Math.max(state.cost, ledger(run.database).cost);
  }
  private watch(id: string): Handle {
    const file = this.files.run(id);
    // A file an earlier process left could name a process that is now something else entirely.
    const pid = () => { const progress = readJson<Progress>(file.progress); return progress && progress.launch >= this.state.cells[id].launches ? progress.pid : 0; };
    return { pid: pid(), done: () => !locked(file.lock), code: () => null, stop: () => { if (pid() && locked(file.lock)) try { process.kill(pid(), 'SIGTERM'); } catch { /* It just ended. */ } } };
  }
  private pause(id: string, wait: number, reason: string) { Object.assign(this.state.cells[id], { status: 'paused', resumeAt: this.now() + wait, reason }); }
  private windowsNow(): Windows { const at = this.now(); return { shared: this.usage.reading('shared', at)?.utilization ?? null, fable: this.usage.reading('fable', at)?.utilization ?? null }; }

  /** Decides what a finished process means for its cell. `code` is its exit code when this daemon started it. */
  private settle(cell: Cell, code: number | null) {
    const state = this.state.cells[cell.id], run = this.files.run(cell.id), progress = readJson<Progress>(run.progress);
    if (code === busy) { if (locked(run.lock)) this.handles.set(cell.id, this.watch(cell.id)); else this.pause(cell.id, 0, 'interrupted'); return; }
    if (uses(cell, 'api')) state.cost = ledger(run.database).cost;
    const mine = progress && progress.launch === state.launches ? progress : null;
    const park = (reason: string) => Object.assign(state, { status: 'parked', reason, finishedAt: this.now() });
    if (mine?.status === 'complete') {
      Object.assign(state, { status: 'complete', reason: undefined, finishedAt: mine.at, after: this.windowsNow() });
      if (cell.pool !== 'api') this.state.finishedPlan++;
    } else if (mine?.status === 'verify_failed' || mine?.status === 'refused') park(mine.reason ?? mine.status);
    else if (mine?.status === 'paused') {
      const reason = mine.reason ?? mine.code ?? 'paused', wait: Record<PauseCode, () => void> = {
        stop: () => this.pause(cell.id, 0, 'stopped at a scene boundary'), deadline: () => this.pause(cell.id, 0, reason),
        spend_cap: () => park(reason), model_unavailable: () => park(reason),
        // The window itself says when it reopens (block()); without a word from it, the probe asks every half hour.
        plan_limit: () => { if (!this.limited()) this.usage.take('', this.now(), { at: '', event: 'rate_limit', info: { status: 'rejected', rateLimitType: 'unknown' } }); this.pause(cell.id, 0, 'waiting for the plan limit to reset'); },
        plan_login: () => { this.accountOk = null; this.pause(cell.id, 2 * timing.provider, reason); },
        api_account: () => { this.state.api.holdUntil = this.now() + timing.hold; this.pause(cell.id, timing.hold, reason); },
        api_cap: () => { state.cap = Math.max(state.cap, state.cost) + Math.round(apiReserveFor(cell) / 2); this.pause(cell.id, 0, 'needs more API dollars than were set aside'); },
        // An outage is nobody's fault: the wait grows to half an hour and the run is never given up for it.
        provider: () => this.pause(cell.id, Math.min(timing.poll, timing.provider * 2 ** Math.min(8, state.waits++)), reason),
      };
      wait[mine.code ?? 'provider']();
      if (mine.code !== 'provider') state.waits = 0;
    } else {
      const reason = mine?.status === 'crashed' ? mine.reason ?? 'crashed' : 'its process ended without a word' + (code === null ? '' : ' (exit ' + code + ')');
      if (++state.crashes > crashRetries) park('crashed ' + state.crashes + ' times: ' + reason);
      else this.pause(cell.id, timing.crash * state.crashes, 'crashed: ' + reason);
    }
    this.log(cell.id + ': ' + state.status + (state.reason ? ' (' + state.reason + ')' : ''));
  }
  private limited() { const at = this.now(); return (['shared', 'fable', 'short'] as const).some(scope => this.usage.limit(scope, at, timing.resetMargin)); }
  private readLogs() {
    this.usage.update([['', this.files.probe], ...[...this.cells.values()].filter(cell => uses(cell, 'plan') && this.state.cells[cell.id].launches > 0).map((cell): [string, string] => [cell.id, this.files.run(cell.id).plan])]);
  }

  /** API microdollars already spent, and those running cells may still spend. */
  private money() {
    if (this.books) return this.books;
    let spent = spentElsewhere(this.files.spend), reserved = 0;
    for (const id of this.cells.keys()) {
      const state = this.state.cells[id];
      const cost = state.status === 'running' ? Math.max(state.cost, readJson<Progress>(this.files.run(id).progress)?.cost ?? 0) : state.cost;
      spent += cost;
      if (state.status === 'running') reserved += Math.max(0, state.cap - cost);
    }
    return this.books = { spent, reserved };
  }
  /** Why a cell cannot start now, or null. `key` and `world` are the two only a person can mend. */
  private block(cell: Cell, key: string | null): { kind: 'key' | 'world' | 'wait'; reason: string } | null {
    const at = this.now(), wait = (reason: string) => ({ kind: 'wait' as const, reason }), when = (time: number) => new Date(time).toISOString().slice(0, 16) + 'Z';
    if (!existsSync(worldFile(cell, this.options.worlds))) return { kind: 'world', reason: 'no frozen world: run `bench worlds`' };
    if (uses(cell, 'api')) {
      if (!key) return { kind: 'key', reason: 'no ANTHROPIC_API_KEY in .env (the referee and Haiku residents are on the API)' };
      if (this.state.api.holdUntil > at) return wait('the API refused the key or the account is out of credit; trying again at ' + when(this.state.api.holdUntil));
      const { spent, reserved } = this.money(), need = Math.max(0, this.state.cells[cell.id].cap - this.state.cells[cell.id].cost), line = (cell.pool === 'api' ? this.limits.apiPoolDollars : this.limits.apiDollars) * 1_000_000;
      if (spent + reserved + need > line) return wait('API dollars: ' + dollars(spent) + ' spent and ' + dollars(reserved) + ' set aside of ' + dollars(line));
    }
    if (uses(cell, 'plan')) {
      if (this.accountOk === false) return wait(accountProblem);
      if (this.usage.overageAt !== null && at - this.usage.overageAt < timing.poll) return wait('the plan is drawing separately billed usage');
      for (const scope of cell.pool === 'fable' ? ['short', 'shared', 'fable'] as const : ['short', 'shared'] as const) {
        const limit = this.usage.limit(scope, at, timing.resetMargin);
        if (limit) return wait('plan limit (' + limit.type + ') reached; ' + (limit.resetsAt ? 'resuming at ' + when(limit.resetsAt + timing.resetMargin) : 'asking every half hour'));
        const reading = scope === 'short' ? null : this.usage.reading(scope, at);
        if (reading && reading.utilization >= this.limits.weekStop) return wait((scope === 'fable' ? 'the Fable week' : 'the week') + ' is at ' + Math.round(reading.utilization * 100) + '%; it resets at ' + when(reading.resetsAt));
      }
    }
    return null;
  }
  private async checkAccount() {
    const identity = await this.options.account().catch(() => null);
    this.accountAt = this.now();
    if (!identity) { this.accountOk = null; return false; }
    const hash = accountHash(this.state.salt, identity);
    this.state.account ??= hash;
    this.accountOk = this.state.account === hash;
    if (!this.accountOk) this.log(accountProblem);
    return this.accountOk;
  }
  /** Asks the plan for its windows when the last word is old. False when nothing was learned, so nothing starts on a guess. */
  private async freshReading() {
    const at = this.now(), known = () => { const reading = this.usage.reading('shared', this.now()); return !!reading && !reading.reset && this.now() - reading.at < timing.fresh; };
    if (known()) return true;
    if (at - this.probedAt < timing.provider) return false;
    this.probedAt = at;
    await this.options.probe().catch(error => this.log('The usage probe failed: ' + String(error).slice(0, 200)));
    this.readLogs();
    return known();
  }

  /** Forecasts the rest of the sweep and drops what does not fit; runs after every fourth finished plan run. */
  private calibrate() {
    const at = this.now(), all = [...this.cells.values()], done = all.filter(cell => this.state.cells[cell.id].status === 'complete');
    this.state.measured = measure(done, this.usage);
    if (this.state.finishedPlan - this.state.calibratedAt < 4 && this.state.forecast) return;
    this.state.calibratedAt = this.state.finishedPlan;
    const started = (cell: Cell) => this.state.cells[cell.id].launches > 0;
    const opus = this.state.measured[models.opus]?.runs ?? 0, fableKnown = (this.state.measured[models.fable]?.shared ?? 0) > 0;
    const left = all.filter(cell => cell.pool !== 'api' && !['complete', 'parked'].includes(this.state.cells[cell.id].status));
    const share = (cell: Cell) => Math.max(0, expectedShare(cell, this.state.measured) - this.usage.share('shared', cell.id));
    // What Fable takes from the shared week is a guess until a run is measured, and nothing is dropped on a guess.
    const counted = left.filter(cell => cell.pool !== 'fable' || fableKnown), room = capacity(this.usage.reading('shared', at), at, this.limits.end, this.limits.weekStop);
    const forecast = trim(counted.map(cell => ({ cell, share: share(cell), started: started(cell) })), room, opus < calibrationRuns ? [] : undefined);
    this.state.forecast = { ...forecast, unmeasuredFable: fableKnown ? 0 : left.filter(cell => cell.pool === 'fable').reduce((sum, cell) => sum + share(cell), 0), at };
    for (const cell of left) {
      const state = this.state.cells[cell.id], drop = forecast.trimmed.includes(cell.id);
      if (drop && state.status !== 'trimmed') { Object.assign(state, { status: 'trimmed', reason: 'the forecast needs ' + Math.round(forecast.wanted * 100) + '% of a week and ' + Math.round(room * 100) + '% is left' }); this.log(cell.id + ': trimmed (' + state.reason + ')'); }
      else if (!drop && state.status === 'trimmed') { Object.assign(state, { status: 'queued', reason: undefined }); this.log(cell.id + ': back in the queue, there is room for it after all'); }
    }
  }

  private async start(cell: Cell, key: string | null) {
    // Nobody signed in: asked again once a minute, not at every look.
    if (uses(cell, 'plan') && this.accountOk === null && this.now() - this.accountAt < minute) return false;
    if (uses(cell, 'plan') && (!await this.checkAccount() || !await this.freshReading())) return false;
    // The check may have taken a while or read a fuller window.
    if (this.stopping || this.block(cell, key)) return false;
    const state = this.state.cells[cell.id], fresh = state.launches === 0;
    Object.assign(state, { status: 'running', reason: undefined, launches: state.launches + 1 });
    this.books = null; this.asked.delete(cell.id);
    if (fresh) Object.assign(state, { startedAt: this.now(), ...(uses(cell, 'plan') ? { before: this.windowsNow() } : {}) });
    // Written before the process exists: after a crash in between, the cell is found interrupted, never forgotten.
    this.save(true);
    try {
      this.handles.set(cell.id, this.options.launch({ cell: cell.id, directory: this.options.directory, worlds: this.options.worlds, launch: state.launches, apiCap: state.cap, deadline: this.limits.end }, uses(cell, 'api') ? key : null));
      this.log(cell.id + ': ' + (fresh ? 'started' : 'resumed'));
      return true;
    } catch (error) { this.log(cell.id + ': could not be launched: ' + String(error).slice(0, 200)); state.crashes++; this.pause(cell.id, timing.crash * state.crashes, 'could not be launched'); return false; }
  }

  /** One look at everything. Returns false when the daemon has nothing left to do. */
  async tick(): Promise<boolean> {
    const at = this.now(), key = this.options.key(), running = () => [...this.handles.keys()].map(id => this.cells.get(id)!);
    this.books = null;
    this.readLogs();
    for (const [id, handle] of [...this.handles]) if (handle.done()) { this.handles.delete(id); this.settle(this.cells.get(id)!, handle.code()); }
    for (const cell of this.cells.values()) if (this.state.cells[cell.id].launches && uses(cell, 'plan')) this.state.cells[cell.id].share = { shared: this.usage.share('shared', cell.id), fable: this.usage.share('fable', cell.id) };
    this.books = null;
    this.calibrate();
    const stop = (cells: Cell[], why: string) => { for (const cell of cells) if (!this.asked.has(cell.id)) { this.asked.add(cell.id); this.log(cell.id + ': asked to pause, ' + why); this.handles.get(cell.id)!.stop(); } };
    if (at >= this.limits.end && !this.stopping) { this.stopping = true; this.state.reason = 'the bench period is over'; stop(running(), this.state.reason); }
    const money = this.money();
    Object.assign(this.state.api, money);
    if (money.spent >= this.limits.apiDollars * 1_000_000) stop(running().filter(cell => uses(cell, 'api')), 'the API dollars are spent');
    // Calls already under way would be charged to whoever is signed in now, or billed on top of the plan.
    const onPlan = running().filter(cell => uses(cell, 'plan'));
    if ((onPlan.length || this.accountOk === false) && at - this.accountAt > timing.account) await this.checkAccount();
    if (this.accountOk === false) stop(onPlan, 'another Claude account is signed in');
    if (this.usage.overageAt !== null && at - this.usage.overageAt < timing.poll) stop(onPlan, 'the plan is drawing separately billed usage');
    // The last of a week is left to the account's owner: runs under way pause at the same line that stops new ones.
    for (const scope of ['shared', 'fable'] as const) {
      const reading = this.usage.reading(scope, at);
      if (reading && !reading.reset && reading.utilization >= this.limits.weekStop) stop(scope === 'fable' ? onPlan.filter(cell => cell.pool === 'fable') : onPlan, (scope === 'fable' ? 'the Fable week' : 'the week') + ' is at ' + Math.round(reading.utilization * 100) + '%');
    }

    if (this.stopping) {
      this.state.status = 'stopping'; this.state.next = []; this.state.blocked = {};
      if (!this.handles.size) { this.state.status = 'stopped'; this.save(true); return false; }
      // Asked at every look: a process that was only just starting did not hear the first time.
      for (const handle of this.handles.values()) handle.stop();
      this.save(); return true;
    }
    const left = this.options.cells.filter(cell => selected(cell, this.only) && ['queued', 'paused'].includes(this.state.cells[cell.id].status));
    if (!left.length && !this.handles.size) { Object.assign(this.state, { status: 'finished', next: [], blocked: {} }); this.save(true); return false; }
    await this.fill(left, key);
    const waiting = left.filter(cell => this.state.cells[cell.id].status !== 'running');
    this.state.next = waiting.slice(0, 8).map(cell => cell.id);
    this.state.blocked = {};
    for (const pool of ['plan', 'fable', 'api'] as const) {
      const reasons = waiting.filter(cell => cell.pool === pool).map(cell => this.block(cell, key)?.reason ?? null);
      if (reasons.length && reasons.every(Boolean)) this.state.blocked[pool] = reasons[0]!;
      else if (reasons.length && pool !== 'api' && this.accountOk === null && !onPlan.length) this.state.blocked[pool] = 'nobody is signed in to Claude, or the account could not be read';
    }
    const { limit } = this.state.windows;
    for (const scope of ['shared', 'fable'] as const) { const reading = this.usage.reading(scope, this.now()); this.state.windows[scope] = reading && { utilization: reading.utilization, resetsAt: reading.resetsAt, at: reading.at }; }
    this.state.windows.limit = (['short', 'shared', 'fable'] as const).map(scope => this.usage.limit(scope, this.now(), timing.resetMargin)?.type).find(Boolean) ?? null;
    if (this.state.windows.limit !== limit) this.log(this.state.windows.limit ? 'Plan limit reached: ' + this.state.windows.limit : 'The plan limit is over.');
    // A limit with no known end is asked about now and then; an answer clears it.
    if ((['short', 'shared', 'fable'] as const).some(scope => this.usage.limit(scope, this.now(), 0)?.resetsAt === null) && at - this.probedAt >= timing.poll) { this.probedAt = at; await this.options.probe().catch(() => {}); this.readLogs(); }
    this.save();
    return !(this.options.foreground && !this.handles.size && waiting.length && waiting.every(cell => ['key', 'world'].includes(this.block(cell, key)?.kind ?? '')));
  }
  /** Starts what may start: half-played runs before new ones, then priority. */
  private async fill(left: Cell[], key: string | null) {
    const ready = left.filter(cell => this.state.cells[cell.id].resumeAt <= this.now())
      .sort((a, b) => Number(this.state.cells[b.id].launches > 0) - Number(this.state.cells[a.id].launches > 0) || a.priority - b.priority);
    const count = (...pools: Cell['pool'][]) => [...this.handles.keys()].filter(id => pools.includes(this.cells.get(id)!.pool)).length;
    const tried = new Set<string>();
    const next = (pool: Cell['pool']) => ready.find(cell => cell.pool === pool && !tried.has(cell.id) && !this.handles.has(cell.id) && !this.block(cell, key));
    while (count('plan', 'fable') < this.limits.planRuns) {
      const plan = next('plan'), fable = next('fable');
      // Fable keeps its one slot beside the other models, but never ahead of the gate and the pilot.
      const early = plan?.blocks.some(block => /^(gate|pilot)/.test(block));
      const cell = fable && (!plan || !early && count('fable') < this.limits.fableRuns) ? fable : plan;
      if (!cell) break;
      tried.add(cell.id);
      // An unknown account or an unread window stops every plan run; anything else is this run's own affair.
      if (!await this.start(cell, key) && (!this.accountOk || !this.usage.reading('shared', this.now()))) break;
    }
    while (count('api') < this.limits.apiRuns) {
      const cell = next('api');
      if (!cell) break;
      tried.add(cell.id);
      await this.start(cell, key);
    }
  }
  private save(always = false) {
    const text = JSON.stringify(this.state);
    if (!always && text === this.written && this.now() - this.writtenAt < timing.heartbeat) return;
    this.written = text; this.writtenAt = this.now();
    writeJson(this.files.state, { ...this.state, heartbeat: this.now() });
  }
  /** Asks every run to pause at its next scene boundary; the daemon ends when they have. */
  stop(reason = 'stopped by request') {
    if (this.stopping) return;
    this.stopping = true; this.state.reason = reason;
    for (const handle of this.handles.values()) handle.stop();
    this.wake();
  }
  async run() {
    this.log('The bench daemon is running (process ' + process.pid + ')' + (this.only ? ', limited to ' + this.only : '') + '.');
    try {
      for (;;) {
        let more = true;
        try { more = await this.tick(); } catch (error) { this.log('A look failed and will be repeated: ' + (error instanceof Error ? error.stack : String(error))); }
        if (!more) break;
        await new Promise<void>(done => { const timer = setTimeout(done, this.options.tickMs ?? 5_000); this.wake = () => { clearTimeout(timer); done(); }; });
      }
      this.log('The bench daemon ended: ' + this.state.status + (this.state.reason ? ' (' + this.state.reason + ')' : '') + '.');
    } finally { this.close(); }
  }
  close() { rmSync(this.files.pid, { force: true }); this.release(); }
}

/**
 * The environment of the daemon and its runs: what the Claude login needs and nothing of the session that started it. A key
 * is handed over only to a run that uses the API, so it can never turn a plan call into a billed one.
 */
export function processEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const kept = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'CLAUDE_CONFIG_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS',
    // A Claude Code session's own token ends with the session; one the user set up outlives it.
    ...(env.CLAUDECODE ? [] : ['CLAUDE_CODE_OAUTH_TOKEN'])];
  return Object.fromEntries(kept.filter(name => env[name]).map(name => [name, env[name]!]));
}
/** Runs a cell in a process of its own session, its output in a file, so neither the terminal nor the daemon can take it down. */
export const launcher = (entry = fileURLToPath(new URL('./cell.ts', import.meta.url)), extra: Record<string, string> = {}) => (task: Task, key: string | null): Handle => {
  const file = paths(task.directory).run(task.cell).log;
  mkdirSync(dirname(file), { recursive: true });
  const output = openSync(file, 'a');
  let code: number | null = null, done = false;
  const child = spawn(process.execPath, [entry, JSON.stringify(task)], { detached: true, stdio: ['ignore', output, output], env: { ...processEnvironment(), ...extra, ...(key ? { ANTHROPIC_API_KEY: key } : {}) } });
  closeSync(output);
  child.on('exit', value => { code = value; done = true; });
  child.on('error', () => { done = true; });
  child.unref();
  return { pid: child.pid ?? 0, done: () => done, code: () => code, stop: () => { child.kill('SIGTERM'); } };
};
/** The Claude program the runs themselves use, so an installed copy that is missing or will not start cannot stop the bench. */
const claudeProgram = () => { try { return createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk-' + process.platform + '-' + process.arch + '/claude'); } catch { return 'claude'; } };
/** The signed-in account, read as plan calls will see it. The email is only hashed, never written. */
export const claudeAccount = () => new Promise<string | null>(resolve => {
  execFile(claudeProgram(), ['auth', 'status'], { env: planEnvironment(processEnvironment()), timeout: 30_000 }, (_error, output) => {
    try { const status = JSON.parse(output) as { loggedIn?: boolean; email?: string; orgId?: string }; resolve(status.loggedIn && status.email ? status.email + '\n' + (status.orgId ?? '') : null); } catch { resolve(null); }
  });
});
