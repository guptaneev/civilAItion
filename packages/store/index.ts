import { digest } from '../scenarios/index.ts';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Frontier, Run, Scene, Usage, WorldEvent } from '../contracts/index.ts';
import { model, requestLimits } from '../contracts/index.ts';
import { nonResidentPurposes } from '../contracts/limits.ts';

type Sql = string | number | null;
type Row = Record<string, Sql>;
export type Purpose = 'metadata' | 'probe' | 'resident' | 'referee' | 'event' | 'rule' | 'audit' | 'world' | 'narrator';
export type AttemptResult = { status: string; requestId?: string; input?: number; cached?: number; output?: number; reasoning?: number; cost?: number; elapsed?: number; result?: unknown };
export type StoredAttempt = { id: number; status: string; result: unknown };
type CommandReceipt = { value: unknown; binding: string };

export class StoreError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
const decode = <T>(item: Sql | undefined) => JSON.parse(String(item)) as T;

export class Store {
  db: DatabaseSync;
  private statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000;');
    const version = this.get('PRAGMA user_version')?.user_version;
    if (version === 0) this.transaction(() => {
      this.db.exec(`
        CREATE TABLE runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE scenes (run TEXT NOT NULL REFERENCES runs(id), number INTEGER NOT NULL, minute INTEGER NOT NULL,
          hash TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,number));
        CREATE TABLE journal (run TEXT NOT NULL, scene INTEGER NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
          PRIMARY KEY(run,scene,seq), FOREIGN KEY(run,scene) REFERENCES scenes(run,number));
        CREATE TABLE frontiers (run TEXT PRIMARY KEY REFERENCES runs(id), data TEXT NOT NULL);
        CREATE TABLE commands (id TEXT PRIMARY KEY, binding TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE budgets (id INTEGER PRIMARY KEY, request_limit INTEGER NOT NULL, spend_limit INTEGER NOT NULL, created TEXT NOT NULL);
        CREATE TABLE attempts (id INTEGER PRIMARY KEY, period INTEGER NOT NULL REFERENCES budgets(id), run TEXT REFERENCES runs(id),
          purpose TEXT NOT NULL, binding TEXT NOT NULL, model TEXT NOT NULL, reserve INTEGER NOT NULL, status TEXT NOT NULL,
          request_id TEXT, input INTEGER, cached INTEGER, output INTEGER, cost INTEGER, elapsed INTEGER, result TEXT);
        CREATE INDEX attempts_run ON attempts(run);
        CREATE INDEX attempts_period ON attempts(period);
        CREATE INDEX attempts_binding ON attempts(run,binding);
        INSERT INTO budgets(request_limit,spend_limit,created) VALUES (${requestLimits.installation},${requestLimits.spend},datetime('now'));
        PRAGMA user_version=1;
      `);
    });
    else if (version !== 1) throw new Error('Unsupported civilAItion database version.');
    // settlement-v1 ledger columns. Added without bumping user_version so the database still opens in older builds,
    // which name their attempt columns explicitly.
    const columns = new Set(this.all('PRAGMA table_info(attempts)').map(row => String(row.name)));
    if (!columns.has('reasoning')) this.db.exec('ALTER TABLE attempts ADD COLUMN reasoning INTEGER');
    if (!columns.has('bucket')) this.db.exec('ALTER TABLE attempts ADD COLUMN bucket TEXT');
    if (version === 1) this.write('UPDATE budgets SET request_limit=? WHERE id=1 AND request_limit=500 AND spend_limit=? AND NOT EXISTS (SELECT 1 FROM budgets WHERE id>1)',
      requestLimits.installation, requestLimits.spend);
  }
  private statement(sql: string) {
    let prepared = this.statements.get(sql);
    if (!prepared) { prepared = this.db.prepare(sql); this.statements.set(sql, prepared); }
    return prepared;
  }
  private get(sql: string, ...params: Sql[]) { return this.statement(sql).get(...params) as Row | undefined; }
  private all(sql: string, ...params: Sql[]) { return this.statement(sql).all(...params) as Row[]; }
  private write(sql: string, ...params: Sql[]) { return this.statement(sql).run(...params); }
  transaction<T>(write: () => T): T {
    if (this.db.isTransaction) return write();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.db.close(); }
  list(): Run[] { return this.all('SELECT data FROM runs ORDER BY rowid DESC').map(row => decode<Run>(row.data)); }
  run(id: string): Run | null {
    const row = this.get('SELECT data FROM runs WHERE id=?', id);
    return row ? decode<Run>(row.data) : null;
  }
  scene(id: string, number: number): Scene | null {
    const row = this.get('SELECT data FROM scenes WHERE run=? AND number=?', id, number);
    return row ? decode<Scene>(row.data) : null;
  }
  /** Every scene through `through`, with its events. `map` runs on each scene as it is read (a reader that needs less of each state can drop the rest). */
  history(id: string, through: number, map: (scene: Scene) => Scene = scene => scene): Scene[] {
    const events = Map.groupBy(this.events(id, through), event => event.scene);
    return this.all('SELECT data FROM scenes WHERE run=? AND number<=? ORDER BY number', id, through).map(row => {
      const scene = decode<Scene>(row.data);
      return map({ ...scene, events: events.get(scene.number) ?? [] });
    });
  }
  sceneIndex(id: string, through: number) {
    return this.all("SELECT number,minute,hash,COALESCE((SELECT json_extract(data,'$.title') FROM journal WHERE run=scenes.run AND scene=scenes.number AND json_extract(data,'$.title') NOT IN ('Scene boundary','Queue reconciled','Decision window','Scene complete') ORDER BY seq DESC LIMIT 1),'Initial state') AS title FROM scenes WHERE run=? AND number<=? ORDER BY number", id, through)
      .map(row => ({ number: Number(row.number), minute: Number(row.minute), hash: String(row.hash), title: String(row.title) }));
  }
  events(id: string, through: number): WorldEvent[] {
    return this.all('SELECT data FROM journal WHERE run=? AND scene<=? ORDER BY scene,seq', id, through).map(row => decode<WorldEvent>(row.data));
  }
  sceneEvents(id: string, number: number) {
    return this.all('SELECT data FROM journal WHERE run=? AND scene=? ORDER BY seq', id, number).map(row => decode<WorldEvent>(row.data));
  }
  private writeScene(id: string, scene: Scene) {
    const record = { ...scene, events: [], evidence: scene.evidence ?? { input: digest(scene.input), journal: digest(scene.events) } };
    this.write('INSERT INTO scenes(run,number,minute,hash,data) VALUES (?,?,?,?,?)', id, scene.number, scene.minute, scene.hash, JSON.stringify(record));
    for (const [index, event] of scene.events.entries()) this.write('INSERT INTO journal VALUES (?,?,?,?)', id, scene.number, index, JSON.stringify(event));
  }
  create(input: Pick<Run, 'label' | 'mode' | 'seed' | 'variant' | 'policy' | 'rules' | 'cap' | 'engine' | 'setup' | 'protocol' | 'settlement' | 'spendCap' | 'models'> & Partial<Pick<Run, 'fork'>>, scenes: Scene[], options: { id?: string; lineage?: string } = {}): Run {
    const id = options.id ?? randomUUID();
    const run: Run = { ...input, id, model, lineage: options.lineage ?? id, created: new Date().toISOString(), head: scenes.at(-1)!.number, first: scenes[0].number };
    this.transaction(() => {
      this.write('INSERT INTO runs VALUES (?,?)', run.id, JSON.stringify(run));
      for (const scene of scenes) this.writeScene(run.id, scene);
    });
    return run;
  }
  fork(id: string, number: number, label: string, mode: Run['mode'], patch: Partial<Pick<Run, 'settlement' | 'fork'>> = {}): Run {
    const parent = this.run(id);
    if (!parent || !this.scene(id, number)) throw new StoreError('missing_scene', 'That revision is unavailable.');
    const history = this.history(id, number);
    // A plain fork copies history only; a settlement fork-from-here passes its change in the patch.
    const { fork: _fork, ...rest } = parent;
    return this.create({ ...rest, label, mode, ...patch }, history, { lineage: parent.lineage });
  }
  raiseRunLimit(id: string, cap: number) {
    const run = this.run(id);
    if (!run || run.mode !== 'live') throw new StoreError('missing_save', 'This live settlement is unavailable.');
    if (cap <= run.cap) throw new StoreError('invalid_setup', 'Choose a higher run limit.');
    this.write("UPDATE runs SET data=json_set(data,'$.cap',?) WHERE json_extract(data,'$.lineage')=?", cap, run.lineage);
    return this.usage(id);
  }
  commit(id: string, scene: Scene) {
    return this.transaction(() => {
      const run = this.run(id);
      if (!run || run.head + 1 !== scene.number) throw new StoreError('stale_revision', 'The settlement revision changed.');
      run.head = scene.number;
      this.writeScene(id, scene);
      this.write('UPDATE runs SET data=? WHERE id=?', JSON.stringify(run), id);
      this.write('DELETE FROM frontiers WHERE run=?', id);
      return run;
    });
  }
  frontier(run: string): Frontier | null {
    const row = this.get('SELECT data FROM frontiers WHERE run=?', run);
    return row ? decode<Frontier>(row.data) : null;
  }
  pending(run: string, frontier: Frontier) {
    this.write('INSERT INTO frontiers VALUES (?,?) ON CONFLICT(run) DO UPDATE SET data=excluded.data', run, JSON.stringify(frontier));
  }
  command(id: string): CommandReceipt | null {
    const row = this.get('SELECT binding,data FROM commands WHERE id=?', id);
    return row ? { binding: String(row.binding), value: decode(row.data) } : null;
  }
  remember(id: string, binding: string, value: unknown) {
    this.write('INSERT INTO commands VALUES (?,?,?)', id, binding, JSON.stringify(value));
  }
  private budget() { return this.get('SELECT * FROM budgets ORDER BY id DESC LIMIT 1')!; }
  nextBudget(limit: number, spendLimit: number) {
    this.write('INSERT INTO budgets(request_limit,spend_limit,created) VALUES (?,?,datetime(\'now\'))', limit, spendLimit);
    return this.usage(null);
  }
  raiseRunSpendCap(id: string, spendCap: number) {
    const run = this.run(id);
    if (!run || run.mode !== 'live' || run.engine !== 'settlement-v1') throw new StoreError('missing_save', 'This live settlement is unavailable.');
    if (spendCap <= (run.spendCap ?? 0)) throw new StoreError('invalid_setup', 'Choose a higher dollar cap.');
    this.write("UPDATE runs SET data=json_set(data,'$.spendCap',?) WHERE json_extract(data,'$.lineage')=?", spendCap, run.lineage);
    return this.usage(id);
  }
  /** Estimated spend of a run lineage: confirmed costs plus open reservations. */
  runSpend(lineage: string) {
    const row = this.get("SELECT COALESCE(SUM(COALESCE(cost, reserve)),0) AS spend FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=?", lineage);
    return Number(row?.spend ?? 0);
  }
  /** Spend of a run lineage grouped by attempt bucket (settlement-v1 era envelopes, reserve and exempt pool). */
  bucketSpend(lineage: string) {
    return Object.fromEntries(this.all("SELECT COALESCE(bucket,'') AS bucket, COALESCE(SUM(COALESCE(cost, reserve)),0) AS spend, count(*) AS calls FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=? GROUP BY bucket", lineage)
      .map(row => [String(row.bucket), { spend: Number(row.spend), calls: Number(row.calls) }]));
  }
  /** Spend and attempt counts of a run lineage grouped by purpose (the pacing governor's measured cost per resident call). */
  purposeSpend(lineage: string) {
    return Object.fromEntries(this.all("SELECT purpose, COALESCE(SUM(COALESCE(cost, reserve)),0) AS spend, count(*) AS calls FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=? GROUP BY purpose", lineage)
      .map(row => [String(row.purpose), { spend: Number(row.spend), calls: Number(row.calls) }]));
  }
  reserve(run: string | null, purpose: Purpose, binding: string, reserve: number, options: { model?: string; bucket?: string } = {}) {
    return this.transaction(() => {
      const budget = this.usage(run);
      if (!budget.remaining || (budget.run && budget.run.attempted >= budget.run.limit)) throw new StoreError('request_budget', 'The request allowance is exhausted.');
      if (budget.confirmed + budget.reserved + reserve > budget.spendLimit) throw new StoreError('spend_budget', 'This attempt would exceed the estimated-spend allowance.');
      if (run) {
        const saved = this.run(run)!;
        if (saved.spendCap !== undefined && this.runSpend(saved.lineage) + reserve > saved.spendCap) {
          throw new StoreError('run_spend_budget', 'This attempt would exceed the run’s dollar cap.');
        }
      }
      if (run) {
        const group: readonly string[] = purpose === 'resident' ? ['resident'] : nonResidentPurposes;
        const saved = this.run(run)!;
        const used = Number(this.get("SELECT count(*) AS count FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=? AND purpose IN (" +
          group.map(() => '?').join(',') + ')', saved.lineage, ...group)?.count ?? 0);
        const limit = saved.engine ? (purpose === 'resident' ? saved.cap : Math.max(10, Math.ceil(saved.cap / 3)))
          : (purpose === 'resident' ? Math.max(82, Math.ceil(saved.cap * .82)) : Math.max(10, Math.ceil(saved.cap / 10)));
        if (used >= limit) throw new StoreError('purpose_budget', 'The run’s allowance for this request purpose is exhausted.');
      }
      return Number(this.write('INSERT INTO attempts(period,run,purpose,binding,model,reserve,status,bucket) VALUES (?,?,?,?,?,?,?,?)',
        budget.period, run, purpose, binding, options.model ?? model, reserve, 'started', options.bucket ?? null).lastInsertRowid);
    });
  }
  cancelUnsent(id: number) { this.write("DELETE FROM attempts WHERE id=? AND status='started'", id); }
  settle(id: number, result: AttemptResult) {
    this.write("UPDATE attempts SET status=?,request_id=?,input=?,cached=?,output=?,reasoning=?,cost=?,elapsed=?,result=? WHERE id=? AND status='started'",
      result.status, result.requestId ?? null, result.input ?? null, result.cached ?? null, result.output ?? null, result.reasoning ?? null, result.cost ?? null,
      result.elapsed ?? null, result.result === undefined ? null : JSON.stringify(result.result), id);
  }
  priorAttempts(run: string, binding: string): StoredAttempt[] {
    return this.all('SELECT id,status,result FROM attempts WHERE run=? AND binding=? ORDER BY id', run, binding)
      .map(row => ({ id: Number(row.id), status: String(row.status), result: row.result ? decode(row.result) : null }));
  }
  usage(run: string | null): Usage {
    const budget = this.budget(), period = Number(budget.id), limit = Number(budget.request_limit), spendLimit = Number(budget.spend_limit);
    const rows = this.all('SELECT purpose,status,input,cached,output,cost,reserve FROM attempts WHERE period=?', period);
    const purposes: Record<string, number> = {}, tokens = { input: 0, cached: 0, output: 0 };
    let confirmed = 0, reserved = 0;
    for (const item of rows) {
      const purpose = String(item.purpose);
      purposes[purpose] = (purposes[purpose] ?? 0) + 1;
      tokens.input += Number(item.input ?? 0); tokens.cached += Number(item.cached ?? 0); tokens.output += Number(item.output ?? 0);
      confirmed += Number(item.cost ?? 0);
      if (item.cost === null) reserved += Number(item.reserve);
    }
    const active = run ? this.run(run) : null;
    const runUsage = active ? { attempted: Number(this.get("SELECT count(*) AS count FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=?", active.lineage)?.count ?? 0), limit: active.cap,
      ...(active.spendCap === undefined ? {} : { spend: this.runSpend(active.lineage), spendCap: active.spendCap }) } : null;
    return { period, limit, attempted: rows.length, remaining: Math.max(0, limit - rows.length), inference: rows.length - (purposes.metadata ?? 0),
      metadata: purposes.metadata ?? 0, confirmed, reserved, spendLimit, tokens, purposes, run: runUsage };
  }
  attemptsForRun(run: string) {
    return this.all('SELECT id,period,run,purpose,binding,model,reserve,status,request_id,input,cached,output,reasoning,cost,elapsed,bucket FROM attempts WHERE run=? ORDER BY id', run);
  }
  attempts(through = Number(this.budget().id)) {
    return this.all('SELECT id,period,run,purpose,binding,model,reserve,status,request_id,input,cached,output,cost,elapsed FROM attempts WHERE period=? ORDER BY id', through);
  }
}
