import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import type { Cell } from './spec.ts';
import { models, played, residents } from './spec.ts';

// What the Claude plan has left and what each run took of it, read from the rate-limit events the plan backend logs beside
// every run (<cell>.plan.jsonl). Nothing here calls a model, and everything can be rebuilt from the logs after a crash.

/** `shared`: the week, all models. `fable`: Fable's own week. `short`: any other window (a five-hour limit, if one appears). */
export type Scope = 'shared' | 'fable' | 'short';
export type Reading = { utilization: number; resetsAt: number; at: number };
export type Limit = { scope: Scope; type: string; at: number; resetsAt: number | null };
type Info = { status?: string; resetsAt?: number; rateLimitType?: string; isUsingOverage?: boolean; unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }> };
export type PlanLine = { at: string; event: string; info?: Info; model?: string; status?: string; notional?: number };
/** Answers to calls already under way when a limit struck still say "allowed"; only a later one means the limit is over. */
const settling = 5 * 60_000;
const windows = { shared: 'seven_day', fable: 'seven_day_overage_included' } as const;

/** Reads the lines added to a log since the last look. A half-written last line is left for next time. */
export class Tail {
  private offset = 0;
  private file: string;
  constructor(file: string) { this.file = file; }
  read(): PlanLine[] {
    if (!existsSync(this.file)) return [];
    const size = statSync(this.file).size;
    if (size < this.offset) this.offset = 0;
    if (size === this.offset) return [];
    const bytes = Buffer.alloc(size - this.offset), handle = openSync(this.file, 'r');
    let length = 0;
    try { length = readSync(handle, bytes, 0, bytes.length, this.offset); } finally { closeSync(handle); }
    const end = bytes.subarray(0, length).lastIndexOf(10) + 1;
    this.offset += end;
    // A line a crash cut short is skipped, not fatal.
    return bytes.subarray(0, end).toString('utf8').split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line) as PlanLine]; } catch { return []; } });
  }
}

type Track = { reading: Reading | null; high: number; open: Map<string, number>; share: Map<string, number>; counted: number; moved: number };
const track = (): Track => ({ reading: null, high: 0, open: new Map(), share: new Map(), counted: 0, moved: 0 });
/**
 * Utilization and each run's share of it. The meter moves in whole percents and runs overlap, so when it moves the step is
 * divided among the calls logged since it last moved, by their list price. What has not moved the meter yet is counted at the
 * price per percent measured so far. Use of the same account outside the bench cannot be told apart and lands on these runs.
 */
export class Usage {
  private tails = new Map<string, Tail>();
  private tracks = { shared: track(), fable: track() };
  private limits = new Map<Scope, Limit>();
  /** The latest moment the plan reported that extra, separately billed usage was being drawn. */
  overageAt: number | null = null;
  lastAt = 0;
  /** Takes in what the logs gained; `logs` maps a cell id ('' for the daemon's own probe calls) to its log file. */
  update(logs: Iterable<[string, string]>) {
    const added: { cell: string; at: number; line: PlanLine }[] = [];
    for (const [cell, file] of logs) {
      let tail = this.tails.get(file);
      if (!tail) this.tails.set(file, tail = new Tail(file));
      for (const line of tail.read()) added.push({ cell, at: Date.parse(line.at), line });
    }
    for (const item of added.sort((a, b) => a.at - b.at)) this.take(item.cell, item.at, item.line);
  }
  take(cell: string, at: number, line: PlanLine) {
    if (line.event === 'call') {
      const notional = line.notional ?? 0;
      if (notional <= 0) return;
      for (const scope of line.model === models.fable ? ['shared', 'fable'] as const : ['shared'] as const) { const open = this.tracks[scope].open; open.set(cell, (open.get(cell) ?? 0) + notional); }
      return;
    }
    if (line.event !== 'rate_limit' || !line.info) return;
    const info = line.info;
    this.lastAt = Math.max(this.lastAt, at);
    if (info.isUsingOverage) this.overageAt = at;
    const rejected = info.status === 'rejected';
    for (const scope of ['shared', 'fable'] as const) {
      const window = info.unifiedWindows?.[windows[scope]];
      if (!window || typeof window.utilization !== 'number' || typeof window.resetsAt !== 'number') continue;
      this.read(this.tracks[scope], { utilization: window.utilization, resetsAt: window.resetsAt * 1000, at });
      if (window.status === 'rejected') this.limits.set(scope, { scope, type: windows[scope], at, resetsAt: window.resetsAt * 1000 });
      else if (!rejected) this.clear(scope, at);
    }
    if (!rejected) { this.clear('short', at); return; }
    const type = info.rateLimitType ?? 'unknown';
    // The refused window names itself; only a weekly one may stop the week.
    const scope: Scope = type === windows.shared ? 'shared' : type.startsWith('seven_day') ? 'fable' : 'short';
    this.limits.set(scope, { scope, type, at, resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : null });
  }
  private clear(scope: Scope, at: number) { const limit = this.limits.get(scope); if (limit && at - limit.at > settling) this.limits.delete(scope); }
  private read(item: Track, reading: Reading) {
    const previous = item.reading;
    item.reading = reading;
    if (!previous) { item.high = reading.utilization; item.open.clear(); return; }
    // A later reset is a new week, which starts from nothing. (A jitter of seconds in the reset time is the same week.)
    if (reading.resetsAt > previous.resetsAt + 3_600_000) item.high = 0;
    // A large fall inside the same week is a reset the account's owner used: the meter counts on from where it landed.
    else if (reading.utilization < item.high - .05) item.high = reading.utilization;
    const step = reading.utilization - item.high;
    if (step <= 0) return;
    item.high = reading.utilization;
    const total = [...item.open.values()].reduce((sum, value) => sum + value, 0);
    if (!total) return;
    for (const [cell, value] of item.open) item.share.set(cell, (item.share.get(cell) ?? 0) + step * value / total);
    item.counted += total; item.moved += step;
    item.open.clear();
  }
  /** The window now: a window whose reset has passed is empty until someone reads it again. */
  reading(scope: 'shared' | 'fable', now: number): (Reading & { reset: boolean }) | null {
    const reading = this.tracks[scope].reading;
    return reading && { ...reading, ...(reading.resetsAt <= now ? { utilization: 0, reset: true } : { reset: false }) };
  }
  /** A limit still in force. One with a known reset ends `margin` after it; one without ends when a later call is answered. */
  limit(scope: Scope, now: number, margin: number): Limit | null {
    const limit = this.limits.get(scope);
    return limit && (limit.resetsAt === null || now < limit.resetsAt + margin) ? limit : null;
  }
  /** A run's share of a window, as a fraction of a week. */
  share(scope: 'shared' | 'fable', cell: string) {
    const item = this.tracks[scope];
    return (item.share.get(cell) ?? 0) + (item.counted ? (item.open.get(cell) ?? 0) * item.moved / item.counted : 0);
  }
}

/** PLUMBING: shares of a week for one 50-year run until runs have been measured (docs/eval-pilot-results.md). Fable's shared draw is an assumption. */
export const estimates: Record<string, number> = { [models.haiku]: .003, [models.sonnet]: .03, [models.opus]: .065, [models.fable]: .125 };
export type Measured = Record<string, { runs: number; shared: number; fable: number }>;
/** Mean measured share of a finished, plain 50-year plan run by resident model (a mixed society is a label of its own). */
export function measure(finished: Cell[], usage: Pick<Usage, 'share'>): Measured {
  const groups = new Map<string, Cell[]>();
  for (const cell of finished) if (cell.pool !== 'api' && played(cell) === 50) groups.set(residents(cell), [...groups.get(residents(cell)) ?? [], cell]);
  return Object.fromEntries([...groups].map(([label, cells]) => [label, { runs: cells.length, shared: cells.reduce((sum, cell) => sum + usage.share('shared', cell.id), 0) / cells.length, fable: cells.reduce((sum, cell) => sum + usage.share('fable', cell.id), 0) / cells.length }]));
}
/** The runs a measured Opus number needs before it replaces the estimate and before anything may be trimmed. */
export const calibrationRuns = 4;
/** What a whole run of this cell should take of the shared week. */
export function expectedShare(cell: Cell, measured: Measured) {
  const own = measured[residents(cell)];
  if (own && own.shared > 0 && own.runs >= (cell.agents[0].model === models.opus ? calibrationRuns : 1)) return own.shared * played(cell) / 50;
  return cell.agents.reduce((sum, agent) => { const known = measured[agent.model]; return sum + (agent.route !== 'plan' ? 0 : known && known.shared > 0 && known.runs >= (agent.model === models.opus ? calibrationRuns : 1) ? known.shared : estimates[agent.model] ?? .03) / 4; }, 0) * played(cell) / 50;
}

export const week = 7 * 86_400_000;
/** The share of a week the sweep may still use before `end`: what is left of this one under the stop line, then each full week. */
export function capacity(reading: Reading | null, now: number, end: number, stopAt: number) {
  if (!reading) return Math.ceil(Math.max(0, end - now) / week) * stopAt;
  let resets = reading.resetsAt, total = now < resets ? Math.max(0, stopAt - reading.utilization) : 0;
  while (resets + week <= now) resets += week;
  for (; resets < end; resets += week) total += stopAt;
  return total;
}
/** Shares of a week: `wanted` for everything, `demand` for what was kept, `capacity` for what there is. */
export type Forecast = { wanted: number; demand: number; capacity: number; trimmed: string[]; fits: boolean };
/**
 * Which cells to drop so the rest fits: the mixed societies first, then the Sonnet prompt cells, last in priority first,
 * and never a core, gate or pilot run. `remaining` holds the cells not finished with the share each still needs.
 * Computed afresh each time, so a cell dropped on an early forecast comes back if later measurements make room.
 */
export function trim(remaining: { cell: Cell; share: number; started: boolean }[], room: number, blocks = ['mixed', 'prompts-sonnet']): Forecast {
  const wanted = remaining.reduce((sum, item) => sum + item.share, 0);
  let demand = wanted;
  const trimmed: string[] = [];
  for (const block of blocks) for (const item of remaining.filter(item => !item.started && item.cell.blocks.every(name => name === block)).sort((a, b) => b.cell.priority - a.cell.priority)) {
    if (demand <= room) break;
    demand -= item.share; trimmed.push(item.cell.id);
  }
  return { wanted, demand, capacity: room, trimmed, fits: demand <= room };
}
