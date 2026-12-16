import { digest } from '../scenarios/index.ts';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Frontier, Run, Scene, Usage, World, WorldEvent } from '../contracts/index.ts';
import { model, requestLimits } from '../contracts/index.ts';
import { nonResidentPurposes } from '../contracts/limits.ts';
import { apply, diff, share } from './delta.ts';
import type { Patch } from './delta.ts';

type Sql = string | number | null | Uint8Array;
type Row = Record<string, Sql>;
export type Purpose = 'metadata' | 'probe' | 'resident' | 'referee' | 'event' | 'rule' | 'audit' | 'world' | 'narrator';
export type AttemptResult = { status: string; requestId?: string; input?: number; cached?: number; output?: number; reasoning?: number; cost?: number; elapsed?: number; result?: unknown;
  /** Claude calls: the list-price figure (microdollars; on the plan `cost` is 0, on the API it is the cost) and what the run's own budget counts. */
  notional?: number; pace?: number;
  /** Claude calls: the answers the model gave before this result (1: well-formed at the first try; at most 3). */
  turns?: number };
export type StoredAttempt = { id: number; status: string; result: unknown };
type CommandReceipt = { value: unknown; binding: string };

export class StoreError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
const decode = <T>(item: Sql | undefined) => JSON.parse(item instanceof Uint8Array ? inflateRawSync(item).toString() : String(item)) as T;
/** Scene and journal rows are stored as deflated JSON (database version 2); version 1 rows are plain JSON text and still read. */
const encode = (value: unknown) => deflateRawSync(JSON.stringify(value));
/**
 * Every `keyframeInterval`-th scene (and a run's first) stores its whole state; the others store a patch against the
 * scene before. Reading a scene costs at most one full state and `keyframeInterval - 1` small patches.
 */
export const keyframeInterval = 32;
/** A stored scene row: the scene without its events, with either its whole state or a patch against the scene before. */
type SceneRecord = Omit<Scene, 'state' | 'events'> & { events: []; state?: World; patch?: Patch };
/**
 * A stored journal row. Within a scene, a change key an earlier event already carried (the settlement state, a person)
 * is stored as a patch against that earlier value in `$p`, with the change's key order in `$k`.
 */
type EventRecord = WorldEvent & { $p?: Record<string, Patch>; $k?: string[] };
/** Encodes one scene's events, each change key patched against its last value earlier in the scene. */
function encodeEvents(events: WorldEvent[]) {
  const last: Record<string, unknown> = {};
  return events.map(event => {
    const change: Record<string, unknown> = {}, patches: Record<string, Patch> = {};
    const keys = Object.keys(event.change).filter(key => (event.change as Record<string, unknown>)[key] !== undefined);
    for (const key of keys) {
      const value = (event.change as Record<string, unknown>)[key];
      if (Object.hasOwn(last, key)) patches[key] = diff(last[key], value) ?? { o: {} };
      else change[key] = value;
      last[key] = value;
    }
    return Object.keys(patches).length ? { ...event, change, $p: patches, $k: keys } as EventRecord : event;
  });
}
/** Decodes journal rows in (scene, seq) order back into events. */
function decodeEvents(rows: Row[]) {
  let scene: Sql = null, last: Record<string, unknown> = {};
  return rows.map(row => {
    if (row.scene !== scene) { scene = row.scene; last = {}; }
    const { $p, $k, ...event } = decode<EventRecord>(row.data);
    if ($p && $k) {
      const stored = event.change as Record<string, unknown>, change: Record<string, unknown> = {};
      for (const key of $k) change[key] = Object.hasOwn($p, key) ? apply(last[key], $p[key]) : stored[key];
      event.change = change;
    }
    for (const [key, value] of Object.entries(event.change)) last[key] = value;
    return event as WorldEvent;
  });
}
export type HistoryOptions = {
  /** Drop each event's `change` (the gates and reports read only titles and details). */
  changes?: boolean;
};

export class Store {
  db: DatabaseSync;
  private statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();

  /** The latest scene state this store wrote per run, for the next scene's patch. */
  private written = new Map<string, { number: number; hash: string; state: World }>();
  /** Whether the scene table has the keyframe column (a version 1 database opened read-only does not). */
  private keyframes = true;
  /** Wave 11: whether the attempts ledger has the effort column (older read-only databases may not). */
  private efforts = true;
  /** SQL prefix: a Claude plan call counts its pacing charge, not its zero cost, in a run's own budget. Empty when the columns are missing. */
  private paced = 'pace, ';
  /** Whether the attempts ledger has the bench's route, strategy, line and turns columns (older read-only databases may not). */
  private routed = true;
  readonly readOnly: boolean;

  /** `readOnly` opens an existing database without migrating or writing anything (for re-scoring saved studies). */
  constructor(path: string, options: { readOnly?: boolean } = {}) {
    this.readOnly = !!options.readOnly;
    if (this.readOnly) {
      this.db = new DatabaseSync(path, { readOnly: true });
      this.db.exec('PRAGMA busy_timeout=2000;');
      const version = this.get('PRAGMA user_version')?.user_version;
      if (version !== 1 && version !== 2) throw new Error('Unsupported civilAItion database version.');
      this.keyframes = this.all('PRAGMA table_info(scenes)').some(row => row.name === 'keyframe');
      this.efforts = this.all('PRAGMA table_info(attempts)').some(row => row.name === 'effort');
      if (!this.all('PRAGMA table_info(attempts)').some(row => row.name === 'pace')) this.paced = '';
      this.routed = this.all('PRAGMA table_info(attempts)').some(row => row.name === 'turns');
      return;
    }
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000;');
    let version = this.get('PRAGMA user_version')?.user_version;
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
    version = this.get('PRAGMA user_version')?.user_version;
    if (version !== 1 && version !== 2) throw new Error('Unsupported civilAItion database version.');
    // Version 2: scene and journal rows may be deflated JSON, scenes between keyframes store patches, and journal rows
    // carry their title in a column (deflated rows cannot be read with json_extract). Version 1 rows read unchanged.
    if (version === 1) this.transaction(() => {
      this.db.exec(`ALTER TABLE scenes ADD COLUMN keyframe INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE journal ADD COLUMN title TEXT;
        PRAGMA user_version=2;`);
    });
    // settlement-v1 ledger columns. Added without bumping user_version so the database still opens in older builds,
    // which name their attempt columns explicitly.
    const columns = new Set(this.all('PRAGMA table_info(attempts)').map(row => String(row.name)));
    if (!columns.has('reasoning')) this.db.exec('ALTER TABLE attempts ADD COLUMN reasoning INTEGER');
    if (!columns.has('bucket')) this.db.exec('ALTER TABLE attempts ADD COLUMN bucket TEXT');
    // Wave 11: the reasoning effort a call was sent with (live calls only; replay never calls).
    if (!columns.has('effort')) this.db.exec('ALTER TABLE attempts ADD COLUMN effort TEXT');
    // Production (public mode): the visitor session an attempt was made for (an opaque random id, never derived from a
    // key), so each visitor's own spend cap is checked against their own attempts only. Null on local installs.
    if (!columns.has('owner')) this.db.exec('ALTER TABLE attempts ADD COLUMN owner TEXT');
    // Claude plan calls: `billing` is 'plan', `cost` is 0, `notional` is the list-price estimate, `pace` the run-budget charge.
    for (const [name, type] of [['billing', 'TEXT'], ['notional', 'INTEGER'], ['pace', 'INTEGER']]) if (!columns.has(name)) this.db.exec('ALTER TABLE attempts ADD COLUMN ' + name + ' ' + type);
    // Bench: how a call was paid for ('plan', 'api' or 'openai'), the prompt strategy it was sent with, and the founding line
    // (0..3) of the person it was made for; and how many answers a Claude model needed to give a well-formed one. Null on older rows and wherever the caller does not say.
    for (const [name, type] of [['route', 'TEXT'], ['strategy', 'TEXT'], ['line', 'INTEGER'], ['turns', 'INTEGER']]) if (!columns.has(name)) this.db.exec('ALTER TABLE attempts ADD COLUMN ' + name + ' ' + type);
    this.db.exec('CREATE INDEX IF NOT EXISTS attempts_owner ON attempts(owner)');
    this.write('UPDATE budgets SET request_limit=? WHERE id=1 AND request_limit=500 AND spend_limit=? AND NOT EXISTS (SELECT 1 FROM budgets WHERE id>1)',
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
  /** One scene's record (without events), its state rebuilt from the nearest keyframe at or before it. */
  scene(id: string, number: number): Scene | null {
    const row = this.get('SELECT number FROM scenes WHERE run=? AND number=?', id, number);
    if (!row) return null;
    let last: Scene | null = null;
    for (const scene of this.walk(id, number, number, false)) last = scene;
    return last && { ...last, events: [] };
  }
  /**
   * The scenes from `from` through `through` in order, each with its events, read one at a time: a reader that keeps
   * only what it needs never holds a whole history. Consecutive states share their unchanged parts (treat them as
   * read-only). `map` runs on each scene as it is read.
   */
  *scenes(id: string, from: number, through: number, options: HistoryOptions = {}): Generator<Scene> {
    for (const scene of this.walk(id, from, through, true)) {
      const events = this.sceneEvents(id, scene.number);
      yield { ...scene, events: options.changes === false ? events.map(event => ({ ...event, change: {} })) : events };
    }
  }
  /** Every scene through `through`, with its events. `map` runs on each scene as it is read (a reader that needs less of each state can drop the rest). */
  history(id: string, through: number, map: (scene: Scene) => Scene = scene => scene, options: HistoryOptions = {}): Scene[] {
    const out: Scene[] = [];
    for (const scene of this.scenes(id, 0, through, options)) out.push(map(scene));
    return out;
  }
  /** Scene records from the keyframe at or before `from` through `through`, states rebuilt; yields those from `from` on. */
  private *walk(id: string, from: number, through: number, shareFull: boolean): Generator<Omit<Scene, 'events'> & { events: [] }> {
    const start = this.keyframes
      ? this.get('SELECT max(number) AS number FROM scenes WHERE run=? AND number<=? AND keyframe=1', id, from)?.number
      : from;
    const first = start === null || start === undefined ? 0 : Number(start);
    let state: World | null = null;
    // Rows are read one at a time (an iterator, not `all`), so a century of rows is never held at once.
    // A statement of its own: walks can nest (a reader of one walk may read another scene).
    for (const row of this.db.prepare('SELECT number,data FROM scenes WHERE run=? AND number>=? AND number<=? ORDER BY number').iterate(id, first, through) as Iterable<Row>) {
      const { patch, state: full, ...record } = decode<SceneRecord>(row.data);
      if (full) state = shareFull && state ? share(state, full) : full;
      else if (patch && state) state = apply(state, patch) as World;
      else throw new StoreError('missing_scene', 'A stored scene patch has no earlier state to apply to.');
      if (record.number >= from) yield { ...record, state, events: [] };
    }
  }
  sceneIndex(id: string, through: number) {
    // Version 2 journal rows are deflated and keep their title in a column; version 1 rows are JSON text.
    const title = this.keyframes ? "COALESCE(title, CASE WHEN typeof(data)='text' THEN json_extract(data,'$.title') END)" : "json_extract(data,'$.title')";
    return this.all("SELECT number,minute,hash,COALESCE((SELECT " + title + " AS t FROM journal WHERE run=scenes.run AND scene=scenes.number AND t NOT IN ('Scene boundary','Queue reconciled','Decision window','Scene complete') ORDER BY seq DESC LIMIT 1),'Initial state') AS title FROM scenes WHERE run=? AND number<=? ORDER BY number", id, through)
      .map(row => ({ number: Number(row.number), minute: Number(row.minute), hash: String(row.hash), title: String(row.title) }));
  }
  events(id: string, through: number): WorldEvent[] {
    return decodeEvents(this.all('SELECT scene,data FROM journal WHERE run=? AND scene<=? ORDER BY scene,seq', id, through));
  }
  sceneEvents(id: string, number: number) {
    return decodeEvents(this.all('SELECT scene,data FROM journal WHERE run=? AND scene=? ORDER BY seq', id, number));
  }
  /** The state the next scene's patch is taken against: this store's last write, else the stored scene rebuilt. */
  private previous(id: string, number: number) {
    const cached = this.written.get(id);
    const row = this.get('SELECT hash FROM scenes WHERE run=? AND number=?', id, number);
    if (!row) return null;
    if (cached && cached.number === number && cached.hash === row.hash) return cached.state;
    return this.scene(id, number)?.state ?? null;
  }
  private writeScene(id: string, scene: Scene, previous: World | null) {
    const { state, ...rest } = scene;
    const keyframe = !previous || scene.number % keyframeInterval === 0;
    const record: SceneRecord = { ...rest, events: [], evidence: scene.evidence ?? { input: digest(scene.input), journal: digest(scene.events) },
      ...(keyframe ? { state } : { patch: diff(previous, state) ?? { o: {} } }) };
    this.write('INSERT INTO scenes(run,number,minute,hash,data,keyframe) VALUES (?,?,?,?,?,?)', id, scene.number, scene.minute, scene.hash, encode(record), keyframe ? 1 : 0);
    for (const [index, event] of encodeEvents(scene.events).entries()) this.write('INSERT INTO journal(run,scene,seq,data,title) VALUES (?,?,?,?,?)', id, scene.number, index, encode(event), event.title);
  }
  /** Remembers a committed scene's state as the base for the next patch (only after its transaction committed). */
  private cacheWritten(id: string, scene: Scene) {
    // A JSON copy: the patch must be taken against exactly what storage holds, whatever the caller later does to its state.
    this.written.set(id, { number: scene.number, hash: scene.hash, state: JSON.parse(JSON.stringify(scene.state)) as World });
  }
  create(input: Pick<Run, 'label' | 'mode' | 'seed' | 'variant' | 'policy' | 'rules' | 'cap' | 'engine' | 'setup' | 'protocol' | 'settlement' | 'spendCap' | 'models'> & Partial<Pick<Run, 'fork'>>, scenes: Scene[], options: { id?: string; lineage?: string } = {}): Run {
    const id = options.id ?? randomUUID();
    const run: Run = { ...input, id, model, lineage: options.lineage ?? id, created: new Date().toISOString(), head: scenes.at(-1)!.number, first: scenes[0].number };
    this.transaction(() => {
      this.write('INSERT INTO runs VALUES (?,?)', run.id, JSON.stringify(run));
      let previous: World | null = null;
      for (const scene of scenes) { this.writeScene(run.id, scene, previous); previous = scene.state; }
    });
    this.cacheWritten(run.id, scenes.at(-1)!);
    return run;
  }
  /**
   * `fresh` gives the fork a lineage of its own (public mode): a visitor's fork then never shares a spend ledger, a dollar
   * cap or a request limit with the run it was forked from, which may belong to someone else.
   */
  fork(id: string, number: number, label: string, mode: Run['mode'], patch: Partial<Pick<Run, 'settlement' | 'fork'>> = {}, options: { fresh?: boolean } = {}): Run {
    const parent = this.run(id);
    if (!parent || !this.scene(id, number)) throw new StoreError('missing_scene', 'That revision is unavailable.');
    // A plain fork copies history only; a settlement fork-from-here passes its change in the patch. The stored rows
    // are copied as they are (keyframes, patches and journal), so a fork of a long run never rebuilds its states.
    const { fork: _fork, ...rest } = parent;
    const first = Number(this.get('SELECT min(number) AS number FROM scenes WHERE run=?', id)!.number);
    const forkId = randomUUID();
    const run: Run = { ...rest, label, mode, ...patch, id: forkId, model, lineage: options.fresh ? forkId : parent.lineage, created: new Date().toISOString(), head: number, first };
    this.transaction(() => {
      this.write('INSERT INTO runs VALUES (?,?)', run.id, JSON.stringify(run));
      this.write('INSERT INTO scenes(run,number,minute,hash,data,keyframe) SELECT ?,number,minute,hash,data,keyframe FROM scenes WHERE run=? AND number<=? ORDER BY number', run.id, id, number);
      this.write('INSERT INTO journal(run,scene,seq,data,title) SELECT ?,scene,seq,data,title FROM journal WHERE run=? AND scene<=? ORDER BY scene,seq', run.id, id, number);
    });
    return run;
  }
  /**
   * Removes a recorded run and its rows (a curated recording replaced by a newer file). Only `recorded` runs, which never
   * hold attempts, can be removed.
   */
  removeRecorded(id: string) {
    const run = this.run(id);
    if (!run) return false;
    if (run.mode !== 'recorded') throw new StoreError('invalid_setup', 'Only a recorded run can be replaced.');
    this.transaction(() => {
      this.write('DELETE FROM journal WHERE run=?', id);
      this.write('DELETE FROM scenes WHERE run=?', id);
      this.write('DELETE FROM frontiers WHERE run=?', id);
      this.write('DELETE FROM runs WHERE id=?', id);
    });
    this.written.delete(id);
    return true;
  }
  /** Estimated spend of one visitor session (public mode): confirmed costs plus open reservations. */
  ownerSpend(owner: string) {
    return Number(this.get('SELECT COALESCE(SUM(COALESCE(cost, reserve)),0) AS spend FROM attempts WHERE owner=?', owner)?.spend ?? 0);
  }
  raiseRunLimit(id: string, cap: number) {
    const run = this.run(id);
    if (!run || run.mode !== 'live') throw new StoreError('missing_save', 'This live settlement is unavailable.');
    if (cap <= run.cap) throw new StoreError('invalid_setup', 'Choose a higher run limit.');
    this.write("UPDATE runs SET data=json_set(data,'$.cap',?) WHERE json_extract(data,'$.lineage')=?", cap, run.lineage);
    return this.usage(id);
  }
  commit(id: string, scene: Scene) {
    const run = this.transaction(() => {
      const run = this.run(id);
      if (!run || run.head + 1 !== scene.number) throw new StoreError('stale_revision', 'The settlement revision changed.');
      run.head = scene.number;
      this.writeScene(id, scene, this.previous(id, scene.number - 1));
      this.write('UPDATE runs SET data=? WHERE id=?', JSON.stringify(run), id);
      this.write('DELETE FROM frontiers WHERE run=?', id);
      return run;
    });
    this.cacheWritten(id, scene);
    return run;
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
    const row = this.get("SELECT COALESCE(SUM(COALESCE(" + this.paced + "cost, reserve)),0) AS spend FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=?", lineage);
    return Number(row?.spend ?? 0);
  }
  /** Spend of a run lineage grouped by attempt bucket (settlement-v1 era envelopes, reserve and exempt pool). */
  bucketSpend(lineage: string) {
    return Object.fromEntries(this.all("SELECT COALESCE(bucket,'') AS bucket, COALESCE(SUM(COALESCE(" + this.paced + "cost, reserve)),0) AS spend, count(*) AS calls FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=? GROUP BY bucket", lineage)
      .map(row => [String(row.bucket), { spend: Number(row.spend), calls: Number(row.calls) }]));
  }
  /** Spend and attempt counts of a run lineage grouped by purpose (the pacing governor's measured cost per resident call). */
  purposeSpend(lineage: string) {
    return Object.fromEntries(this.all("SELECT purpose, COALESCE(SUM(COALESCE(" + this.paced + "cost, reserve)),0) AS spend, count(*) AS calls FROM attempts JOIN runs ON attempts.run=runs.id WHERE json_extract(runs.data,'$.lineage')=? GROUP BY purpose", lineage)
      .map(row => [String(row.purpose), { spend: Number(row.spend), calls: Number(row.calls) }]));
  }
  /**
   * `owner` (public mode) charges the attempt to a visitor session: their own dollar cap replaces the installation's
   * allowance (visitors pay with their own keys, so one visitor can never exhaust an allowance others share).
   * `plan`: the subscription pays, so nothing is held against the installation's dollars. `pace`: what the call holds in the
   * run's own budget when that is not its price (both Claude routes), while `reserve` still guards the real dollars.
   */
  reserve(run: string | null, purpose: Purpose, binding: string, reserve: number, options: { model?: string; bucket?: string; effort?: string; owner?: { id: string; spendCap: number }; plan?: boolean; pace?: number; route?: string; strategy?: string; line?: number } = {}) {
    const pace = options.pace ?? (options.plan ? reserve : null);
    return this.transaction(() => {
      const budget = this.usage(run);
      if (options.owner) {
        if (budget.run && budget.run.attempted >= budget.run.limit) throw new StoreError('request_budget', 'The request allowance is exhausted.');
        if (this.ownerSpend(options.owner.id) + reserve > options.owner.spendCap) throw new StoreError('visitor_spend_budget', 'This attempt would exceed the spend cap you chose for this session.');
      } else {
        if (!budget.remaining || (budget.run && budget.run.attempted >= budget.run.limit)) throw new StoreError('request_budget', 'The request allowance is exhausted.');
        if (!options.plan && budget.confirmed + budget.reserved + reserve > budget.spendLimit) throw new StoreError('spend_budget', 'This attempt would exceed the estimated-spend allowance.');
      }
      if (run) {
        const saved = this.run(run)!;
        if (saved.spendCap !== undefined && this.runSpend(saved.lineage) + (pace ?? reserve) > saved.spendCap) {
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
      return Number(this.write('INSERT INTO attempts(period,run,purpose,binding,model,reserve,status,bucket,effort,owner,billing,cost,pace,route,strategy,line) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        budget.period, run, purpose, binding, options.model ?? model, reserve, 'started', options.bucket ?? null, options.effort ?? null, options.owner?.id ?? null,
        options.plan ? 'plan' : null, options.plan ? 0 : null, pace, options.route ?? null, options.strategy ?? null, options.line ?? null).lastInsertRowid);
    });
  }
  cancelUnsent(id: number) { this.write("DELETE FROM attempts WHERE id=? AND status='started'", id); }
  settle(id: number, result: AttemptResult) {
    this.write("UPDATE attempts SET status=?,request_id=?,input=?,cached=?,output=?,reasoning=?,cost=?,elapsed=?,result=?,notional=?,pace=COALESCE(?,pace),turns=? WHERE id=? AND status='started'",
      result.status, result.requestId ?? null, result.input ?? null, result.cached ?? null, result.output ?? null, result.reasoning ?? null, result.cost ?? null,
      result.elapsed ?? null, result.result === undefined ? null : JSON.stringify(result.result), result.notional ?? null, result.pace ?? null, result.turns ?? null, id);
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
    return this.all('SELECT id,period,run,purpose,binding,model,reserve,status,request_id,input,cached,output,reasoning,cost,elapsed,bucket' + (this.efforts ? ',effort' : '') + (this.paced ? ',billing,notional,pace' : '') + (this.routed ? ',route,strategy,line,turns' : '') + ' FROM attempts WHERE run=? ORDER BY id', run);
  }
  attempts(through = Number(this.budget().id)) {
    return this.all('SELECT id,period,run,purpose,binding,model,reserve,status,request_id,input,cached,output,cost,elapsed FROM attempts WHERE period=? ORDER BY id', through);
  }
}
