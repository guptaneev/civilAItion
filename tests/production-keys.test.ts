import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { InjectOptions } from 'fastify';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { buildServer } from '../apps/server/index.ts';
import { assertPublicEnvironment, publicConfig } from '../apps/server/public.ts';
import type { PublicLimits } from '../apps/server/public.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { secretPattern } from '../packages/store/portable.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';

// Production, part A: the owner's key is never usable by anyone else, and a visitor's key is theirs alone.
// Public mode refuses a server-side key; visitors' keys live only in memory for their session; a visitor's runs can be
// triggered only by that visitor; and the sentinel key never reaches the database, an export, a log or a response.

const root = new URL('..', import.meta.url).pathname;
const origin = 'https://civil.test', host = 'civil.test';
const sentinelB = sentinel + '-B';
const setup = { ...scenarios[0].setup, years: 2, narrator: true };
const runInput = (label = 'Visitor run') => ({ label, seed: 'pub-1', mode: 'live', variant: 'riverbank', policy: 'selective', cap: 2000, engine: 'settlement-v1', settlement: setup });

/**
 * Every line the server logged while `body` ran (the console; the server has no other logger: Fastify's is off). Raw
 * stdout is left alone: under `node --test` it carries the runner's own reports.
 */
async function capturing<T>(body: (lines: string[]) => Promise<T>) {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  const keep = (...parts: unknown[]) => { lines.push(parts.map(part => typeof part === 'string' ? part : JSON.stringify(part) ?? String(part)).join(' ')); };
  console.log = console.error = console.warn = console.info = console.debug = keep;
  try { return await body(lines); }
  finally { Object.assign(console, saved); }
}

/** Every value in a database, raw and with deflated rows inflated (scene and journal rows are compressed). */
function databaseText(path: string) {
  const parts: string[] = [];
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) parts.push(readFileSync(path + suffix).toString('latin1'));
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]) {
      for (const row of db.prepare('SELECT * FROM "' + name + '"').all() as Record<string, unknown>[]) {
        for (const value of Object.values(row)) {
          if (value instanceof Uint8Array) { try { parts.push(inflateRawSync(value).toString()); } catch { parts.push(Buffer.from(value).toString('latin1')); } }
          else parts.push(String(value));
        }
      }
    }
  } finally { db.close(); }
  return parts.join('\n');
}

type Call = { auth: string | null; name: string };
function publicHarness(options: { database?: string; limits?: Partial<PublicLimits>; clock?: () => number; usage?: { input_tokens: number; input_tokens_details: { cached_tokens: number }; output_tokens: number; output_tokens_details: { reasoning_tokens: number } } } = {}) {
  const calls: Call[] = [];
  const inner = settlementTransport(undefined, options.usage ? { usage: options.usage } : {});
  const transport: typeof fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ auth: new Headers(init?.headers).get('authorization'), name: body?.text?.format?.name ?? 'metadata' });
    return inner(url, init);
  };
  const built = buildServer({ database: options.database ?? ':memory:', transport, clock: options.clock, public: { origin, limits: options.limits } });
  const responses: string[] = [];
  const inject = async (request: InjectOptions) => {
    const response = await built.app.inject(request);
    responses.push(response.body, JSON.stringify(response.headers));
    return response;
  };
  async function visitor(address = '10.0.0.1') {
    const opened = await inject({ url: '/api/v1/session', headers: { host }, remoteAddress: address });
    assert.equal(opened.statusCode, 200, opened.body);
    const session = opened.json() as { token: string; public: boolean };
    assert.equal(session.public, true);
    const headers = { host, origin, 'x-civil-session': session.token, 'content-type': 'application/json' };
    const get = (url: string) => inject({ url: '/api/v1' + url, headers: { host, 'x-civil-session': session.token }, remoteAddress: address });
    const post = (route: string, payload: object = {}) => inject({ method: 'POST', url: '/api/v1' + route, headers, payload: { commandId: randomUUID(), ...payload }, remoteAddress: address });
    const viewer = randomUUID();
    let generation = 1;
    const step = async (id: string) => {
      const head = (await get('/saves/' + id + '/status')).json() as { revision: number };
      return post('/saves/' + id + '/scenes/next', { viewer, generation: generation++, expected: head.revision, visible: true });
    };
    const connect = async (secret: string, spendCap = 5_000_000) => {
      const connected = await post('/provider/connect', { secret, verify: true, spendCap });
      assert.equal(connected.statusCode, 200, connected.body);
      const tested = await post('/provider/test');
      assert.equal(tested.json().result.state, 'ready', tested.body);
    };
    return { token: session.token, get, post, step, connect };
  }
  return { ...built, calls, responses, inject, visitor };
}

test('public mode refuses an OpenAI key in its environment, a server-side key, and a missing origin', () => {
  assert.throws(() => assertPublicEnvironment({ OPENAI_API_KEY: sentinel }), /Refusing to start in public mode: OPENAI_API_KEY/);
  assert.throws(() => assertPublicEnvironment({ OPENAI_ORG: 'x', OPENAI_API_KEY: '' }), /OPENAI_ORG/);
  assert.doesNotThrow(() => assertPublicEnvironment({ OPENAI_API_KEY: '  ', CIVIL_PUBLIC: '1' }));
  assert.throws(() => publicConfig({}), /CIVIL_PUBLIC_ORIGIN/);
  assert.equal(publicConfig({ CIVIL_PUBLIC_ORIGIN: 'https://civil.example.com/' }).host, 'civil.example.com');
  assert.throws(() => buildServer({ database: ':memory:', envKey: sentinel, public: { origin } }), /never takes a server-side key/);
  assert.throws(() => buildServer({ database: ':memory:', fixtures: true, public: { origin } }), /never serves fixtures/);
  // The real entry point: CIVIL_PUBLIC=1 with a key in the environment exits before listening, without echoing the key.
  const started = spawnSync(process.execPath, [join(root, 'apps/server/index.ts')], { cwd: root, encoding: 'utf8', timeout: 20_000,
    env: { PATH: process.env.PATH, CIVIL_PUBLIC: '1', CIVIL_PUBLIC_ORIGIN: origin, OPENAI_API_KEY: sentinel, CIVIL_DB: ':memory:', CIVIL_PORT: '0' } });
  assert.notEqual(started.status, 0);
  assert.match(started.stderr, /Refusing to start in public mode/);
  assert.equal((started.stdout + started.stderr).includes(sentinel), false, 'the refusal never prints the key');
});

test('visitor keys stay in memory, scoped to their session; runs are isolated; the sentinel never leaves', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'civil-public-'));
  const database = join(directory, 'public.sqlite');
  try {
    let exports: string[] = [];
    const lines = await capturing(async lines => {
      const server = publicHarness({ database });
      const { app, calls, inject, visitor, visitors, simulation } = server;
      try {
        // Host and origin: only the configured public origin is served; a loopback Host is refused.
        assert.equal((await inject({ url: '/api/v1/session', headers: { host: '127.0.0.1:4310' } })).statusCode, 403);
        const a = await visitor('10.0.0.1'), b = await visitor('10.0.0.2');
        assert.equal((await inject({ method: 'POST', url: '/api/v1/provider/test', headers: { host, origin, 'content-type': 'application/json' }, payload: { commandId: randomUUID() } })).statusCode, 403, 'no session, no command');
        assert.equal((await inject({ method: 'POST', url: '/api/v1/provider/test', headers: { host, origin: 'https://evil.test', 'x-civil-session': a.token, 'content-type': 'application/json' }, payload: { commandId: randomUUID() } })).statusCode, 403, 'cross-origin commands are refused');
        assert.equal((await a.post('/usage/periods', { limit: 10, spendLimit: 10 })).statusCode, 404, 'no installation budget to change in public mode');
        assert.equal((await a.get('/provider/status')).json().state, 'disconnected');
        // Without a key, nothing can start.
        assert.equal((await a.post('/saves', runInput())).json().code, 'provider_required');
        // A malformed key is refused without being echoed.
        const bad = await a.post('/provider/connect', { secret: sentinel + ' \r\nx', verify: false });
        assert.equal(bad.statusCode, 409);
        assert.equal(bad.body.includes(sentinel), false);

        await a.connect(sentinel);
        assert.equal((await b.get('/provider/status')).json().state, 'disconnected', "one visitor's key is not another's");
        const created = await a.post('/saves', runInput('A run'));
        assert.equal(created.statusCode, 200, created.body);
        const run = created.json().result as { id: string; lineage: string };
        for (let index = 0; index < 6; index++) {
          const stepped = await a.step(run.id);
          assert.equal(stepped.statusCode, 200, stepped.body);
          assert.equal(stepped.json().result.blocked, false, stepped.body);
        }
        assert.ok(calls.length > 3);
        assert.ok(calls.every(call => call.auth === 'Bearer ' + sentinel), "every call so far carried A's key");
        const before = calls.length;

        // B can watch A's run but never trigger its calls, change its caps, or replay it at A's cost.
        assert.equal((await b.get('/saves/' + run.id + '/places')).statusCode, 200);
        assert.equal((await b.get('/saves/' + run.id + '/snapshot')).statusCode, 200);
        assert.equal((await b.step(run.id)).json().code, 'not_owner');
        assert.equal((await b.post('/saves/' + run.id + '/playback', { viewer: randomUUID(), generation: 1, action: 'play', visible: true })).json().code, 'not_owner');
        assert.equal((await b.post('/saves/' + run.id + '/spend-cap', { spendCap: 40_000_000 })).json().code, 'not_owner');
        assert.equal((await b.post('/saves/' + run.id + '/allowance', { cap: 3000 })).json().code, 'not_owner');
        assert.equal((await b.get('/saves/' + run.id + '/replay')).statusCode, 403);
        assert.equal((await b.get('/usage/attempts?run=' + run.id)).statusCode, 403);
        assert.equal(((await b.get('/saves')).json().saves as { id: string }[]).some(save => save.id === run.id), false, "B's list holds only the curated runs and B's own");
        assert.ok(((await a.get('/saves')).json().saves as { id: string }[]).some(save => save.id === run.id));
        // Even with a key of their own, B still cannot step A's run.
        await b.connect(sentinelB);
        assert.equal((await b.step(run.id)).json().code, 'not_owner');
        assert.equal(calls.slice(before).every(call => call.auth === 'Bearer ' + sentinelB), true, "B's connection used only B's key");

        // B forks A's run into a run of B's own: a fresh lineage, paid with B's key only.
        const at = (await b.get('/saves/' + run.id + '/status')).json().revision - 1;
        const forked = await b.post('/saves/' + run.id + '/forks/settlement', { at, label: 'B fork', mode: 'live', change: { kind: 'hazard', hazard: 'harsh' } });
        assert.equal(forked.statusCode, 200, forked.body);
        const fork = forked.json().result as { id: string; lineage: string };
        assert.equal(fork.lineage, fork.id, 'a public fork never shares a ledger or caps with its parent');
        const forkStart = calls.length;
        for (let index = 0; index < 3; index++) assert.equal((await b.step(fork.id)).json().result.blocked, false);
        assert.ok(calls.length > forkStart);
        assert.ok(calls.slice(forkStart).every(call => call.auth === 'Bearer ' + sentinelB), "the fork's calls carried B's key only");
        assert.equal((await a.step(fork.id)).json().code, 'not_owner');

        // Disconnect clears A's key: A's run cannot advance until A connects again.
        assert.equal((await a.post('/provider/disconnect')).json().result.state, 'disconnected');
        assert.equal((await a.step(run.id)).json().code, 'provider_required');
        const own = (await a.get('/usage?run=' + run.id)).json();
        assert.ok(own.visitor.spent > 0 && own.visitor.spendCap === 5_000_000);
        assert.equal(own.attempted, 0, 'no installation-wide figures in public mode');

        // Each owner's export holds no key.
        exports = [(await a.get('/saves/' + run.id + '/export')).body, (await b.get('/saves/' + fork.id + '/export')).body];
        assert.equal((await b.get('/saves/' + run.id + '/export')).statusCode, 403, "only a run's owner downloads its full export");
        assert.ok(exports.every(text => text.length > 1000));
        // The attempts ledger charges each visitor's own rows (owner ids, never keys).
        const owners = server.store.db.prepare('SELECT DISTINCT owner FROM attempts').all() as { owner: string | null }[];
        assert.equal(owners.length, 2);
        assert.ok(owners.every(row => row.owner && !row.owner.includes('sk-')));
        assert.ok(visitors && simulation);
      } finally { await app.close(); }
      const all = server.responses.join('\n');
      assert.equal(all.includes(sentinel), false, 'no response carried the key');
      return lines;
    });
    assert.equal(lines.join('\n').includes(sentinel), false, 'nothing logged the key');
    for (const text of exports) { assert.equal(text.includes(sentinel), false); assert.equal(secretPattern.test(text), false); }
    const stored = databaseText(database);
    assert.ok(stored.includes('A run'), 'the scan reads the stored rows');
    assert.equal(stored.includes(sentinel), false, 'the database (runs, scenes, journal, commands, attempts) never holds the key');
    assert.equal(secretPattern.test(stored), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('per-visitor limits: the chosen spend cap, sessions per address, commands per minute, runs per session', async () => {
  const { app, visitor, inject, store } = publicHarness({ limits: { sessionsPerAddress: 3, commandsPerMinute: 40, runsPerSession: 1 } });
  try {
    const a = await visitor('10.0.0.9');
    // The cap the visitor chose ($0.03) stops calls before they pass it; the run pauses on the cap.
    await a.connect(sentinel, 30_000);
    const run = (await a.post('/saves', runInput())).json().result as { id: string };
    let blocked = false;
    for (let index = 0; index < 20 && !blocked; index++) {
      const stepped = await a.step(run.id);
      if (stepped.statusCode !== 200) { assert.equal(stepped.json().code, 'provider_required', stepped.body); break; }
      blocked = stepped.json().result.blocked;
    }
    assert.ok(blocked, 'the run paused on the visitor cap');
    assert.equal((await a.get('/saves/' + run.id + '/status')).json().frontier.pause, 'spend_cap');
    const owner = (store.db.prepare('SELECT owner FROM attempts WHERE owner IS NOT NULL LIMIT 1').get() as { owner: string }).owner;
    assert.ok(store.ownerSpend(owner) <= 30_000, 'spend never passes the cap: ' + store.ownerSpend(owner));
    assert.equal((await a.post('/provider/connect', { secret: sentinel, verify: false, spendCap: 60_000_000 })).statusCode, 409, 'a cap above the server maximum is refused');
    // One run per session here.
    assert.equal((await a.post('/saves', runInput())).json().code, 'rate_limited');
    // Sessions per address.
    await visitor('10.0.0.8'); await visitor('10.0.0.8'); await visitor('10.0.0.8');
    assert.equal((await inject({ url: '/api/v1/session', headers: { host }, remoteAddress: '10.0.0.8' })).statusCode, 429);
    // Commands per minute.
    const c = await visitor('10.0.0.7');
    let limited = false;
    for (let index = 0; index < 45 && !limited; index++) limited = (await c.post('/provider/disconnect')).statusCode === 429;
    assert.ok(limited);
  } finally { await app.close(); }
});

test('an idle visitor session ends: the key is dropped and the run can no longer be advanced', async () => {
  let now = Date.now();
  const { app, visitor, visitors } = publicHarness({ clock: () => now, limits: { idleMinutes: 5 } });
  try {
    const a = await visitor();
    await a.connect(sentinel);
    const run = (await a.post('/saves', runInput())).json().result as { id: string };
    assert.equal((await a.step(run.id)).json().result.blocked, false);
    const held = visitors!.ownerOf(run.id)!;
    assert.equal(held.provider.status().state, 'ready');
    now += 6 * 60_000;
    visitors!.sweep();
    assert.equal(held.provider.status().state, 'disconnected', 'the key was dropped from memory');
    assert.equal(visitors!.ownerOf(run.id), null);
    assert.equal((await a.step(run.id)).statusCode, 403, 'the expired session can no longer command');
  } finally { await app.close(); }
});

test('the viewer bundle holds no key, even when one is in the build environment', () => {
  const out = mkdtempSync(join(tmpdir(), 'civil-bundle-'));
  try {
    const built = spawnSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', join(root, 'apps/viewer/vite.config.ts'), '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
      { cwd: root, encoding: 'utf8', timeout: 120_000, env: { ...process.env, OPENAI_API_KEY: sentinel, VITE_OPENAI_API_KEY: sentinel, VITE_KEY: sentinel } });
    assert.equal(built.status, 0, built.stderr);
    const scan = (directory: string) => {
      const files: string[] = [];
      const walk = (path: string) => { for (const name of readdirSync(path)) { const full = join(path, name); if (statSync(full).isDirectory()) walk(full); else files.push(full); } };
      walk(directory);
      assert.ok(files.some(file => file.endsWith('.js')));
      for (const file of files) {
        const text = readFileSync(file, 'utf8');
        assert.equal(text.includes(sentinel), false, file + ' holds the build environment key');
        assert.equal(secretPattern.test(text), false, file + ' holds a key-shaped string: ' + secretPattern.exec(text)?.[0].slice(0, 8));
        assert.equal(/OPENAI_API_KEY/.test(text), false, file + ' names the server key variable');
      }
    };
    scan(out);
    // The checked-in or last-built bundle the server serves, when present.
    const dist = join(root, 'apps/viewer/dist');
    if (existsSync(join(dist, 'index.html'))) scan(dist);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
