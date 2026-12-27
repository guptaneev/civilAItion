import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// The bench's files: JSON replaced whole (a reader never sees half a file, whatever was killed) and locks the system frees.

/** Writes a temporary file beside the target and renames it over, so the target is always the old or the new content. */
export function writeJson(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = file + '.' + process.pid + '.tmp', handle = openSync(temporary, 'w');
  try { writeSync(handle, JSON.stringify(value, null, 1) + '\n'); fsyncSync(handle); } finally { closeSync(handle); }
  renameSync(temporary, file);
}
export function readJson<T>(file: string): T | null { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as T : null; }

/**
 * Takes a lock, or returns null when another process holds it. The lock is an exclusive SQLite transaction held open for
 * the holder's life: the system drops it when the process ends, however it ends, so a crash or a reboot leaves no stale
 * lock and no process id has to be trusted.
 */
export function lock(file: string): (() => void) | null {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 0 });
  try { db.exec('BEGIN EXCLUSIVE'); } catch (error) {
    db.close();
    if (/locked|busy/i.test(error instanceof Error ? error.message : '')) return null;
    throw error;
  }
  let held = true;
  return () => { if (held) { held = false; db.close(); } };
}
/** Whether another holder has the lock now. */
export function locked(file: string) {
  if (!existsSync(file)) return false;
  const release = lock(file);
  release?.();
  return !release;
}

/** A run's real API spend and list price so far, from its own ledger (0 without a database). */
export function ledger(database: string) {
  if (!existsSync(database)) return { cost: 0, notional: 0, uncertain: 0 };
  const db = new DatabaseSync(database, { readOnly: true, timeout: 5_000 });
  try { return spentIn(db); } catch (error) {
    // A process killed while it was still making its tables has spent nothing.
    if (/no such (table|column)/.test(error instanceof Error ? error.message : '')) return { cost: 0, notional: 0, uncertain: 0 };
    throw error;
  } finally { db.close(); }
}
export function spentIn(db: DatabaseSync) {
  const row = db.prepare("SELECT COALESCE(SUM(CASE WHEN route='api' THEN COALESCE(cost,reserve) ELSE 0 END),0) AS cost, COALESCE(SUM(notional),0) AS notional, COALESCE(SUM(status='started'),0) AS uncertain FROM attempts").get()!;
  return { cost: Number(row.cost), notional: Number(row.notional), uncertain: Number(row.uncertain) };
}

export const paths = (directory: string) => ({ directory, state: join(directory, 'state.json'), lock: join(directory, 'daemon.lock'), pid: join(directory, 'daemon.pid'), log: join(directory, 'daemon.log'), probe: join(directory, 'probe.plan.jsonl'), metrics: join(directory, 'metrics.json'), spend: join(directory, 'spend.jsonl'),
  run: (cell: string) => { const base = join(directory, 'runs', cell); return { database: base + '.sqlite', lock: base + '.lock', progress: base + '.json', log: base + '.log', plan: base + '.plan.jsonl', api: base + '.api.jsonl' }; } });

/** Real API dollars (micro) spent outside the runs: the foundings, and whatever later tool appends its own line. */
export function spentElsewhere(file: string) {
  if (!existsSync(file)) return 0;
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).reduce((sum, line) => sum + Number((JSON.parse(line) as { cost: number }).cost), 0);
}
export const recordSpend = (file: string, what: string, cost: number, at = Date.now()) => { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, JSON.stringify({ at: new Date(at).toISOString(), what, cost }) + '\n'); };
