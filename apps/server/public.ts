import { randomBytes, randomUUID } from 'node:crypto';
import { Provider } from '../../packages/agency/provider.ts';
import type { Store } from '../../packages/store/index.ts';
import { StoreError } from '../../packages/store/index.ts';

// Production, part A: the public (hosted) mode. The owner's rule: their OpenAI key must never be usable by anyone else.
//
// - A public server never reads a key from its environment: `assertPublicEnvironment` refuses to start when
//   OPENAI_API_KEY (or any OPENAI_* variable) is set, and `buildServer` refuses an `envKey` in public mode.
// - Each visitor gets a session (a random bearer token, held only in that browser tab's memory) with a provider of its
//   own. A visitor's key lives only in that provider's memory: never in the database, a log, an export, an error or a
//   response. It is cleared when the visitor disconnects, when the tab closes (the viewer sends a disconnect), after
//   `idleMinutes` without a request, and after `sessionHours` at most.
// - A live run belongs to the session that created it (in memory). Only that session can trigger its calls; everyone
//   else can watch it, or fork it into a run of their own paid with their own key. After a restart no one owns it.
// - Per-visitor limits: a dollar cap the visitor chooses (checked atomically against their own ledger rows), model calls
//   per minute, in-flight calls, commands per minute, runs per session; per address: new sessions per window.

export type PublicLimits = {
  /** Idle time after which a visitor's key is dropped and their runs pause. */
  idleMinutes: number;
  /** Hard lifetime of a visitor session (and the key held for it). */
  sessionHours: number;
  /** Most visitor sessions held at once (the oldest idle session is ended to make room). */
  maxSessions: number;
  /** New sessions per address per window. */
  sessionsPerAddress: number;
  sessionWindowMinutes: number;
  /** Commands (POSTs) per visitor per minute. */
  commandsPerMinute: number;
  /** Model calls per visitor per minute, and in flight at once. */
  callsPerMinute: number;
  parallelCalls: number;
  /** Runs a visitor may start (create or fork) in one session, and play at once. */
  runsPerSession: number;
  playingPerVisitor: number;
  /** Open event streams per address. */
  streamsPerAddress: number;
  /** The visitor's dollar cap: default when not chosen, and the most they can choose (microdollars). */
  defaultSpendCap: number;
  maxSpendCap: number;
};
export const defaultPublicLimits: PublicLimits = {
  idleMinutes: 20, sessionHours: 6, maxSessions: 400, sessionsPerAddress: 30, sessionWindowMinutes: 10, commandsPerMinute: 120,
  callsPerMinute: 240, parallelCalls: 8, runsPerSession: 6, playingPerVisitor: 2, streamsPerAddress: 12, defaultSpendCap: 2_000_000, maxSpendCap: 50_000_000,
};

export type PublicConfig = { origin: string; host: string; listen: string; port: number; trustProxy: boolean; recordings?: string; limits: PublicLimits };

/** Whether the environment asks for the public mode (`CIVIL_PUBLIC=1`). */
export const publicRequested = (env: NodeJS.ProcessEnv = process.env) => env.CIVIL_PUBLIC === '1' || env.CIVIL_PUBLIC === 'true';

/** Refuses to start a public server whose environment holds an OpenAI key (the owner's key must never serve visitors). */
export function assertPublicEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const held = Object.keys(env).filter(name => /^OPENAI_/i.test(name) && (env[name] ?? '').trim() !== '');
  if (held.length) throw new Error('Refusing to start in public mode: ' + held.join(', ') + ' is set. A public server never uses a server-side key; ' +
    'unset it (and start without --env-file, e.g. `npm run start:public`).');
}

/** Reads the public configuration from the environment (after `assertPublicEnvironment`). */
export function publicConfig(env: NodeJS.ProcessEnv = process.env): PublicConfig {
  const origin = (env.CIVIL_PUBLIC_ORIGIN ?? '').trim().replace(/\/$/, '');
  if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(origin)) throw new Error('Public mode needs CIVIL_PUBLIC_ORIGIN, the exact origin visitors use (e.g. https://civil.example.com).');
  const number = (name: string, fallback: number) => {
    const value = env[name];
    if (value === undefined || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(name + ' must be a positive number.');
    return parsed;
  };
  const limits: PublicLimits = { ...defaultPublicLimits,
    idleMinutes: number('CIVIL_IDLE_MINUTES', defaultPublicLimits.idleMinutes),
    maxSessions: number('CIVIL_MAX_SESSIONS', defaultPublicLimits.maxSessions),
    callsPerMinute: number('CIVIL_CALLS_PER_MINUTE', defaultPublicLimits.callsPerMinute),
    maxSpendCap: Math.round(number('CIVIL_MAX_VISITOR_DOLLARS', defaultPublicLimits.maxSpendCap / 1e6) * 1e6) };
  return { origin, host: new URL(origin).host, listen: env.CIVIL_HOST ?? '0.0.0.0', port: number('PORT', number('CIVIL_PORT', 4310)),
    trustProxy: env.CIVIL_TRUST_PROXY === '1', recordings: env.CIVIL_RECORDINGS || undefined, limits };
}

/** A sliding one-window counter. */
class Window {
  private times: number[] = [];
  private limit: number;
  private span: number;
  constructor(limit: number, span: number) { this.limit = limit; this.span = span; }
  take(now: number) {
    while (this.times.length && this.times[0] <= now - this.span) this.times.shift();
    if (this.times.length >= this.limit) return false;
    this.times.push(now);
    return true;
  }
}

export type Visitor = {
  /** Opaque id (ledger `owner`, run ownership); never derived from the key or the token. */
  id: string;
  /** The bearer token the viewer sends as X-Civil-Session. */
  token: string;
  address: string;
  provider: Provider;
  created: number;
  seen: number;
  spendCap: number;
  runs: Set<string>;
  started: number;
  commands: Window;
  calls: Window;
};

/** Visitor sessions of a public server, each with its own provider and limits (see the header comment). */
export class Visitors {
  private sessions = new Map<string, Visitor>();
  private byId = new Map<string, Visitor>();
  private openings = new Map<string, Window>();
  private streams = new Map<string, number>();
  /** Run id → owning visitor id (in memory only). */
  readonly owners = new Map<string, string>();
  private sweeper: ReturnType<typeof setInterval>;
  private store: Store;
  private limits: PublicLimits;
  private options: { transport?: typeof fetch; clock?: () => number; onEnd?: (visitor: Visitor) => void };

  constructor(store: Store, limits: PublicLimits, options: { transport?: typeof fetch; clock?: () => number; onEnd?: (visitor: Visitor) => void } = {}) {
    this.store = store; this.limits = limits; this.options = options;
    this.sweeper = setInterval(() => this.sweep(), 30_000);
    this.sweeper.unref?.();
  }
  private now() { return (this.options.clock ?? Date.now)(); }
  get size() { return this.sessions.size; }

  /** Opens a session for an address, or refuses when the address opened too many lately. */
  open(address: string): Visitor {
    const now = this.now();
    this.sweep();
    let window = this.openings.get(address);
    if (!window) { window = new Window(this.limits.sessionsPerAddress, this.limits.sessionWindowMinutes * 60_000); this.openings.set(address, window); }
    if (!window.take(now)) throw new StoreError('rate_limited', 'Too many new sessions from this address. Wait a few minutes and reload.');
    if (this.sessions.size >= this.limits.maxSessions) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.seen - b.seen)[0];
      if (oldest) this.end(oldest);
    }
    const id = randomUUID(), token = randomBytes(32).toString('base64url');
    const visitor: Visitor = { id, token, address, created: now, seen: now, spendCap: this.limits.defaultSpendCap, runs: new Set(), started: 0,
      commands: new Window(this.limits.commandsPerMinute, 60_000), calls: new Window(this.limits.callsPerMinute, 60_000),
      provider: undefined as unknown as Provider };
    // No envKey: this provider can only ever hold the key this visitor connects.
    visitor.provider = new Provider(this.store, { transport: this.options.transport, owner: {
      id, spendCap: () => visitor.spendCap, parallelCap: this.limits.parallelCalls,
      gate: () => visitor.calls.take(this.now()) ? null : { code: 'visitor_rate', detail: 'This session reached its model calls per minute; it resumes shortly.' },
    } });
    this.sessions.set(token, visitor);
    this.byId.set(id, visitor);
    return visitor;
  }
  /** The live session for a token (touching it), or null. */
  get(token: string | undefined): Visitor | null {
    if (!token) return null;
    const visitor = this.sessions.get(token);
    if (!visitor) return null;
    if (this.expired(visitor)) { this.end(visitor); return null; }
    visitor.seen = this.now();
    return visitor;
  }
  private expired(visitor: Visitor) {
    const now = this.now();
    return now - visitor.seen > this.limits.idleMinutes * 60_000 || now - visitor.created > this.limits.sessionHours * 3_600_000;
  }
  /** Counts a command against the visitor's per-minute limit. */
  command(visitor: Visitor) {
    if (!visitor.commands.take(this.now())) throw new StoreError('rate_limited', 'Too many actions in a minute. Wait a moment and try again.');
  }
  /** Sets the visitor's dollar cap (microdollars), never above the server's maximum or below what they already spent. */
  setSpendCap(visitor: Visitor, cap: number) {
    if (cap > this.limits.maxSpendCap) throw new StoreError('invalid_setup', 'Choose a spend cap of at most $' + (this.limits.maxSpendCap / 1e6).toFixed(2) + '.');
    visitor.spendCap = Math.max(cap, 0);
  }
  spent(visitor: Visitor) { return this.store.ownerSpend(visitor.id); }
  /** Records a run the visitor started; refuses past the per-session run limit. */
  claim(visitor: Visitor, run: string) {
    visitor.runs.add(run);
    this.owners.set(run, visitor.id);
  }
  allowStart(visitor: Visitor) {
    if (visitor.started >= this.limits.runsPerSession) throw new StoreError('rate_limited', 'This session already started ' + this.limits.runsPerSession + ' settlements.');
    visitor.started++;
  }
  /** The connected visitor that owns a run, or null (no one can then trigger its calls). */
  ownerOf(run: string): Visitor | null {
    const id = this.owners.get(run);
    const visitor = id ? this.byId.get(id) : undefined;
    if (!visitor || this.expired(visitor)) return null;
    return visitor;
  }
  owns(visitor: Visitor | null, run: string) { return !!visitor && this.owners.get(run) === visitor.id; }
  /** Opens an event stream slot for an address; returns its release, or null when the address has too many open. */
  stream(address: string) {
    const open = this.streams.get(address) ?? 0;
    if (open >= this.limits.streamsPerAddress) return null;
    this.streams.set(address, open + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.streams.get(address) ?? 1) - 1;
      if (left <= 0) this.streams.delete(address); else this.streams.set(address, left);
    };
  }
  /** Ends a session: drops the key from memory and stops the visitor's runs. */
  end(visitor: Visitor) {
    visitor.provider.disconnect();
    this.sessions.delete(visitor.token);
    this.byId.delete(visitor.id);
    this.options.onEnd?.(visitor);
  }
  /** Ends idle or expired sessions and forgets stale address windows. */
  sweep() {
    for (const visitor of [...this.sessions.values()]) if (this.expired(visitor)) this.end(visitor);
    if (this.openings.size > 10_000) this.openings.clear();
  }
  close() {
    clearInterval(this.sweeper);
    for (const visitor of [...this.sessions.values()]) this.end(visitor);
  }
}
