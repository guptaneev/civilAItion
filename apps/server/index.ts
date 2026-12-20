import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { emergentSetupSchema, maxSceneRevision, requestLimits, routeClosureSchema, variants } from '../../packages/contracts/index.ts';
import { reviewedFixtures, validateRule } from '../../packages/adjudication/index.ts';
import { digest } from '../../packages/scenarios/index.ts';
import { Store, StoreError } from '../../packages/store/index.ts';
import { Provider } from '../../packages/agency/provider.ts';
import type { PlanOptions } from '../../packages/agency/claude-plan.ts';
import type { ApiOptions } from '../../packages/agency/claude-api.ts';
import { runProviderSmoke } from './smoke.ts';
import { emergentProtocol, recordingsDirectory, Simulation } from './simulation.ts';
import { registerSettlementReads, SettlementRunner } from './settlement.ts';
import { registerBenchRoutes } from '../../packages/bench/compare-routes.ts';
import type { BenchRoutes } from '../../packages/bench/compare-routes.ts';
import { forkChangeSchema, settlementSceneLimit, settlementSetupSchema } from '../../packages/contracts/settlement.ts';
import type { FoundersResponse, ScenariosResponse } from '../../packages/contracts/settlement.ts';
import { scenarios } from '../../packages/scenarios/settlement-scenarios.ts';
import { defaultFounders } from '../../packages/sim/settlement.ts';
import type { Run, Usage } from '../../packages/contracts/index.ts';
import type { FastifyRequest } from 'fastify';
import { assertPublicEnvironment, defaultPublicLimits, publicConfig, publicRequested, Visitors } from './public.ts';
import type { PublicLimits, Visitor } from './public.ts';

const api = '/api/v1';
const command = z.strictObject({ commandId: z.uuid() });
const viewer = command.extend({ viewer: z.uuid(), generation: z.number().int().nonnegative() });
const uriParams = z.object({ id: z.string().regex(/^[a-z0-9-]{1,90}$/) });
const revision = z.number().int().min(0).max(Math.max(maxSceneRevision, settlementSceneLimit));
const recordParams = z.object({ id: z.string().regex(/^[a-z0-9-]{1,90}$/), record: z.string().regex(/^[a-zA-Z0-9_:-]{1,90}$/) });
const sceneQuery = z.object({ at: z.string().regex(/^\d{1,5}$/).optional(), year: z.string().regex(/^\d{1,4}$/).optional() });
const serverOrigin = (host: string) => 'http://' + host;
const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const dist = fileURLToPath(new URL('../viewer/dist/', import.meta.url));
/** An OpenAI key as a visitor may send it (public mode): no whitespace or header-breaking characters. */
const visitorKey = z.string().trim().regex(/^sk-[A-Za-z0-9_-]{8,500}$/);
/** Public-mode response headers: the viewer loads only its own scripts and talks only to its own origin. */
const publicHeaders = (https: boolean) => ({
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
    "connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', 'cross-origin-opener-policy': 'same-origin',
  ...(https ? { 'strict-transport-security': 'max-age=31536000' } : {}),
});

/**
 * `public` builds the hosted mode (apps/server/public.ts): no server-side key (an `envKey` is refused), visitor sessions
 * with keys of their own, curated recordings read-only, and only the configured origin accepted.
 */
export type PublicOptions = { origin: string; limits?: Partial<PublicLimits>; trustProxy?: boolean; recordings?: string };

/** The bench pages are off unless `CIVIL_BENCH=1` (local mode only; the public mode refuses them). */
export const benchRequested = (env: NodeJS.ProcessEnv = process.env) => env.CIVIL_BENCH === '1';

export function buildServer(options: { bench?: Omit<BenchRoutes, 'runnerFor'>; database?: string; port?: number; uiPort?: number; transport?: typeof fetch; envKey?: string; clock?: () => number; fixtures?: boolean; public?: PublicOptions; recordings?: string; plan?: PlanOptions; anthropic?: ApiOptions } = {}) {
  const port = options.port ?? Number(process.env.CIVIL_PORT ?? 4310), uiPort = options.uiPort;
  const open = options.public ?? null;
  if (open && options.envKey !== undefined) throw new Error('A public server never takes a server-side key.');
  if (open && options.plan) throw new Error('A public server never uses this machine\'s Claude plan.');
  if (open && options.anthropic) throw new Error('A public server never takes a Claude API key.');
  if (open && options.fixtures) throw new Error('A public server never serves fixtures.');
  if (open && options.bench) throw new Error('A public server never serves the bench pages.');
  const publicOrigin = open ? new URL(open.origin).origin : null;
  const hosts = open ? new Set([new URL(open.origin).host])
    : new Set([String(port), ...(uiPort ? [String(uiPort)] : [])].flatMap(port => ['127.0.0.1:' + port, 'localhost:' + port, '[::1]:' + port]));
  const originOf = (host: string) => publicOrigin ?? serverOrigin(host);
  const token = randomBytes(36).toString('base64url');
  const app = Fastify({ logger: false, bodyLimit: 20_000, trustProxy: open?.trustProxy ?? false });
  const store = new Store(options.database ?? process.env.CIVIL_DB ?? '.data/settlements.sqlite');
  // In public mode this provider holds no key and makes no call: every call goes through a visitor's own provider.
  const provider = new Provider(store, { transport: options.transport, envKey: open ? undefined : options.envKey, concurrency: Number(process.env.CIVIL_PROVIDER_CONCURRENCY), plan: options.plan, anthropic: options.anthropic });
  const fixtures = open ? false : options.fixtures ?? Boolean(options.transport);
  const limits: PublicLimits = { ...defaultPublicLimits, ...open?.limits };
  let simulation: Simulation;
  const visitors = open ? new Visitors(store, limits, { transport: options.transport, clock: options.clock,
    onEnd: visitor => { for (const run of visitor.runs) simulation?.halt(run); } }) : null;
  simulation = new Simulation(store, provider, options.clock, fixtures, {
    recordings: open?.recordings ?? options.recordings,
    ...(visitors ? { providerFor: (run: Run) => visitors.ownerOf(run.id)?.provider ?? null } : {}),
  });
  const requireLive = (mode: string) => {
    if (!fixtures && mode !== 'live') throw new StoreError('unsupported_mode', 'Gameplay requires a live OpenAI settlement.');
  };
  const inflight = new Map<string, { binding: string; promise: Promise<unknown> }>();
  const streams = new Set<() => void>();
  // Public mode: the visitor session a request carries (X-Civil-Session), resolved once per request.
  const sessions = new WeakMap<FastifyRequest, Visitor>();
  const visitorOf = (request: FastifyRequest) => sessions.get(request) ?? null;
  const requireVisitor = (request: FastifyRequest) => {
    const visitor = visitorOf(request);
    if (!visitor) throw new StoreError('session_required', 'Your session expired. Reload the page to start a new one.');
    return visitor;
  };
  /** Public mode: only the session that started a run can trigger its calls or change its caps. */
  const requireOwner = (request: FastifyRequest, id: string) => {
    if (!visitors) return;
    const visitor = requireVisitor(request);
    if (!visitors.owns(visitor, id)) throw new StoreError('not_owner', 'Only the visitor who started this settlement can advance it. You can watch it, or fork it with your own key.');
  };
  /** Public mode: the visitor's provider must hold a tested key before anything is called with it. */
  const visitorProvider = (request: FastifyRequest) => {
    const visitor = requireVisitor(request);
    if (visitor.provider.status().state !== 'ready') throw new StoreError('provider_required', 'Connect and test your own OpenAI key first.');
    return visitor;
  };
  const halt = (visitor: Visitor) => { for (const run of visitor.runs) simulation.halt(run); };

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host ?? '';
    if (!hosts.has(host)) return reply.code(403).send({ error: open ? 'This server accepts only its configured public host.' : 'This server accepts only its expected loopback Host.' });
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
    if (open) reply.headers(publicHeaders(publicOrigin!.startsWith('https:')));
    if (!request.url.startsWith(api)) return;
    reply.header('cache-control', 'no-store');
    if (request.headers.origin && request.headers.origin !== originOf(host)) return reply.code(403).send({ error: 'This request must use the same browser origin.' });
    const header = request.headers['x-civil-session'];
    if (visitors) {
      const visitor = visitors.get(typeof header === 'string' ? header : undefined);
      if (visitor) sessions.set(request, visitor);
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        if (request.headers.origin !== publicOrigin || !visitor) return reply.code(403).send({ code: 'session_required', error: 'Your session expired. Reload the page to start a new one.' });
        try { visitors.command(visitor); }
        catch (failure) { return reply.code(429).send({ code: 'rate_limited', error: (failure as Error).message }); }
      }
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' &&
      (request.headers.origin !== serverOrigin(host) || header !== token)) {
      return reply.code(403).send({ error: 'The local browser session could not authorize this command.' });
    }
  });
  app.setErrorHandler((failure, _request, reply) => {
    if (failure instanceof z.ZodError) return reply.code(400).send({ code: 'invalid_command', error: 'The input did not match the command contract.' });
    if (failure instanceof StoreError) return reply.code(failure.code.startsWith('missing') ? 404 : failure.code === 'rate_limited' ? 429
      : failure.code === 'not_owner' || failure.code === 'session_required' || failure.code === 'not_public' ? 403 : 409).send({ code: failure.code, error: failure.message });
    const status = failure && typeof failure === 'object' && 'statusCode' in failure && typeof failure.statusCode === 'number' ? failure.statusCode : 500;
    return reply.code(status < 500 ? status : 500).send({ code: 'local_error', error: 'The local server could not finish the request.' });
  });

  function post<T extends z.ZodType<{ commandId: string }>>(route: string, schema: T, handler: (input: z.output<T>, id: string, request: FastifyRequest) => unknown, atomic = false) {
    app.post(api + route, async (request, reply) => {
      const input = schema.parse(request.body);
      const id = route.includes(':id') ? uriParams.parse(request.params).id : '';
      // Public mode: a command ID is bound to the visitor too, so no one can replay another session's command.
      const binding = route + ':' + id + (visitors ? ':' + requireVisitor(request).id : '');
      const prior = store.command(input.commandId);
      if (prior) {
        if (prior.binding !== binding) throw new StoreError('command_conflict', 'This command ID was already used for another action.');
        return { disposition: 'duplicate', result: prior.value };
      }
      const pending = inflight.get(input.commandId);
      if (pending) {
        if (pending.binding !== binding) throw new StoreError('command_conflict', 'This command ID is already in use.');
        return { disposition: 'duplicate', result: await pending.promise };
      }
      const remember = (value: unknown) => {
        store.remember(input.commandId, binding, value);
        return value;
      };
      const task = Promise.resolve().then(() => atomic
        ? store.transaction(() => remember(handler(input, id, request)))
        : Promise.resolve(handler(input, id, request)).then(remember))
        .finally(() => inflight.delete(input.commandId));
      inflight.set(input.commandId, { binding, promise: task });
      return reply.send({ disposition: 'accepted', result: await task });
    });
  }

  app.get(api + '/session', async request => {
    if (!visitors) return { token, demo: fixtures ? 'riverbank-demo' : null, fixtures, public: false, societyVersion: 'v3', emergentProtocol };
    // A tab resumes its session (its token in sessionStorage); otherwise a new one opens, rate-limited per address.
    const visitor = visitorOf(request) ?? visitors.open(request.ip);
    return { token: visitor.token, demo: null, fixtures: false, public: true, societyVersion: 'v3', emergentProtocol,
      spend: { spent: visitors.spent(visitor), spendCap: visitor.spendCap, maxSpendCap: limits.maxSpendCap } };
  });
  app.get(api + '/saves', async request => {
    const curated = (run: Run) => run.mode === 'recorded' && run.engine === 'settlement-v1';
    // Public mode: the curated recordings, then this visitor's own runs (anyone may still open a run by its id).
    if (visitors) {
      const visitor = visitorOf(request);
      return { saves: store.list().filter(run => curated(run) || (visitor && visitors.owns(visitor, run.id))) };
    }
    return { saves: store.list().filter(run => fixtures || (run.mode === 'live' && run.label !== 'OpenAI smoke test') || curated(run)) };
  });
  post('/saves', command.extend({
    label: z.string().trim().min(1).max(80), seed: z.string().trim().min(1).max(64),
    mode: z.enum(['scripted', 'live']), variant: z.enum(variants), policy: z.enum(['selective', 'rules-only']),
    cap: z.number().int().min(1).max(requestLimits.run), engine: z.enum(['emergent-v1', 'settlement-v1']).optional(), setup: emergentSetupSchema.optional(), settlement: settlementSetupSchema.optional(), rules: z.array(z.strictObject({ rule: z.unknown(), approval: z.strictObject({ reviewer: z.string().trim().min(1).max(100), ruleHash: z.string(), fixtureHash: z.string(), created: z.iso.datetime() }) })).max(1).optional(),
  }), async (input, _id, request) => {
    requireLive(input.mode);
    const visitor = visitors ? visitorProvider(request) : null;
    if (visitor) {
      if (input.engine !== 'settlement-v1' || !input.settlement || input.setup || input.rules?.length) throw new StoreError('unsupported_mode', 'Only settlement runs can be started on this server.');
      visitors!.allowStart(visitor);
    }
    const rules = input.rules?.map(entry => {
      if (!entry.rule) throw new StoreError('invalid_rule', 'The review record has no candidate rule.');
      const rule = validateRule(entry.rule);
      if (entry.approval.ruleHash !== digest(rule) || entry.approval.fixtureHash !== digest(reviewedFixtures)) throw new StoreError('invalid_rule', 'The review record does not match the candidate and fixtures.');
      return rule;
    }) ?? [];
    // Stream A (E23, wave 2): a live settlement on a preset is founded by one world call first (recorded in the setup);
    // the run is then created in one transaction. Scripted runs keep the preset's numbers (a counted fallback).
    const settlement = input.settlement && input.mode === 'live' && input.engine === 'settlement-v1' ? (await simulation.settlement.found(input.settlement, visitor?.provider)).setup : input.settlement;
    const run = store.transaction(() => simulation.create({ ...input, settlement, rules }));
    if (visitor) visitors!.claim(visitor, run.id);
    return run;
  });
  // W8: the world writes a terrain from the player's one line; the viewer sends the result as the setup's terrainSpec.
  post('/settlement/terrain', command.extend({ prompt: z.string().trim().min(1).max(200),
    profile: z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), version: z.string().regex(/^[a-z0-9.-]{1,20}$/) }).optional() }), (input, _id, request) => {
    requireLive('live');
    return simulation.settlement.describeTerrain(input.prompt, input.profile, visitors ? visitorProvider(request).provider : undefined);
  });
  app.get(api + '/saves/:id/snapshot', async request => {
    const id = uriParams.parse(request.params).id;
    const { at } = z.object({ at: z.string().regex(/^\d{1,5}$/).optional() }).parse(request.query);
    return simulation.projection(id, at === undefined ? undefined : revision.parse(Number(at)));
  });
  app.get(api + '/settlement/founders', async (): Promise<FoundersResponse> => ({ founders: defaultFounders }));
  app.get(api + '/settlement/scenarios', async (): Promise<ScenariosResponse> => ({ scenarios }));
  const settlementRun = (id: string) => {
    const run = simulation.run(id);
    if (run.engine !== 'settlement-v1') throw new StoreError('missing_settlement', 'This save is not a settlement-v1 run.');
    return run;
  };
  const sceneOf = (query: unknown) => {
    const { at, year } = sceneQuery.parse(query);
    return { at: at === undefined ? undefined : revision.parse(Number(at)), year: year === undefined ? undefined : Number(year) };
  };
  app.get(api + '/saves/:id/places', async request => {
    const { at, year } = sceneOf(request.query);
    return simulation.settlement.places(settlementRun(uriParams.parse(request.params).id), at, year);
  });
  app.get(api + '/saves/:id/places/:record', async request => {
    const { id, record } = recordParams.parse(request.params);
    return simulation.settlement.place(settlementRun(id), record, sceneOf(request.query).at);
  });
  app.get(api + '/saves/:id/threads/:record', async request => {
    const { id, record } = recordParams.parse(request.params);
    return simulation.settlement.thread(settlementRun(id), record, sceneOf(request.query).at);
  });
  app.get(api + '/saves/:id/people', async request => {
    const { at, year } = sceneOf(request.query);
    return simulation.settlement.people(settlementRun(uriParams.parse(request.params).id), at, year);
  });
  app.get(api + '/saves/:id/eras', async request => simulation.settlement.eras(settlementRun(uriParams.parse(request.params).id), sceneOf(request.query).at));
  app.get(api + '/saves/:id/moments/index', async request => simulation.settlement.momentIndex(settlementRun(uriParams.parse(request.params).id), sceneOf(request.query).at));
  app.get(api + '/saves/:id/moments', async request => {
    const { at, year } = sceneOf(request.query);
    const { record } = z.object({ record: z.string().regex(/^[a-zA-Z0-9_:-]{1,90}$/).optional() }).parse(request.query);
    return simulation.settlement.moments(settlementRun(uriParams.parse(request.params).id), { at, year, record });
  });
  // Stream D read routes (codex, beats, live feed, laws inventory, scenario options): apps/server/settlement.ts.
  registerSettlementReads(app, api, simulation.settlement, settlementRun);
  // The bench pages read finished bench runs, read-only, from files of their own; the runner is only asked to read.
  if (options.bench) registerBenchRoutes(app, api, { ...options.bench, runnerFor: benchStore => new SettlementRunner(benchStore, provider) });
  app.get(api + '/saves/:id/fork-options', async request => simulation.settlement.forkOptions(settlementRun(uriParams.parse(request.params).id), sceneOf(request.query).at));
  post('/saves/:id/forks/settlement', command.extend({ at: revision, label: z.string().trim().min(1).max(80), mode: z.enum(['scripted', 'live']), change: forkChangeSchema }),
    (input, id, request) => {
      requireLive(input.mode);
      const run = settlementRun(id);
      // Public mode: anyone may fork any run (a curated recording included) into a run of their own, paid with their own
      // key; the fork gets a lineage of its own, so it never shares a ledger or a cap with the run it came from.
      const visitor = visitors ? visitorProvider(request) : null;
      if (visitor) visitors!.allowStart(visitor);
      const fork = simulation.settlement.fork(run, input.at, input.label, input.mode, input.change, { fresh: !!visitor });
      if (visitor) visitors!.claim(visitor, fork.id);
      return fork;
    }, true);
  post('/saves/:id/spend-cap', command.extend({ spendCap: z.number().int().min(10_000).max(requestLimits.maxSpend) }),
    (input, id, request) => { requireOwner(request, id); return store.raiseRunSpendCap(id, input.spendCap); }, true);
  app.get(api + '/saves/:id/status', async request => simulation.status(uriParams.parse(request.params).id));
  app.get(api + '/saves/:id/stream', async (request, reply) => {
    const id = uriParams.parse(request.params).id;
    const { viewer: client } = z.object({ viewer: z.uuid() }).parse(request.query);
    simulation.run(id);
    const release = visitors ? visitors.stream(request.ip) : () => {};
    if (!release) throw new StoreError('rate_limited', 'Too many open settlement views from this address.');
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    let sent: number | undefined;
    const update = () => {
      if (reply.raw.destroyed) return;
      if (reply.raw.writableLength >= 1_000_000) { reply.raw.destroy(); return; }
      const status = simulation.status(id);
      const event = sent === status.revision ? 'status' : sent !== undefined && sent + 1 === status.revision ? 'scene' : 'projection';
      const payload = event === 'status' ? status : event === 'scene' ? simulation.delta(id, status) : simulation.projection(id);
      sent = status.revision;
      reply.raw.write('id: ' + status.revision + '\nevent: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
    };
    const unsubscribe = simulation.subscribe(id, update);
    const ping = setInterval(() => { if (!reply.raw.destroyed) reply.raw.write(': heartbeat\n\n'); }, 12_000);
    const cleanup = () => { clearInterval(ping); unsubscribe(); streams.delete(shutdown); simulation.disconnect(client, id); release(); };
    const shutdown = () => { cleanup(); reply.raw.end(); };
    streams.add(shutdown);
    reply.raw.on('close', cleanup);
    update();
  });
  post('/saves/:id/scenes/next', viewer.extend({ expected: revision, visible: z.literal(true), routines: z.boolean().optional() }),
    (input, id, request) => {
      requireLive(simulation.run(id).mode);
      requireOwner(request, id);
      if (!fixtures && input.routines) throw new StoreError('unsupported_mode', 'Resume the live decision window to continue.');
      return simulation.step(id, input.viewer, input.generation, input.expected, input.routines ?? false);
    });
  post('/saves/:id/playback', viewer.extend({ action: z.enum(['play', 'renew', 'pause']), visible: z.boolean(), pace: z.number().int().min(300).max(5000).optional() }), (input, id, request) => {
    requireLive(simulation.run(id).mode);
    requireOwner(request, id);
    if (visitors && input.action === 'play') {
      const visitor = requireVisitor(request);
      const playing = [...visitor.runs].filter(run => run !== id && simulation.busy(run)).length;
      if (playing >= limits.playingPerVisitor) throw new StoreError('rate_limited', 'You can play ' + limits.playingPerVisitor + ' settlements at once; pause one first.');
    }
    if (input.action === 'pause' || !input.visible) return simulation.pause(id, input.viewer, input.generation);
    if (input.action === 'renew') return simulation.renew(id, input.viewer, input.generation);
    return simulation.play(id, input.viewer, input.generation, input.pace ?? 1100);
  });
  post('/saves/:id/forks', command.extend({ at: revision, label: z.string().trim().min(1).max(80), mode: z.enum(['scripted', 'live']) }),
    (input, id) => {
      if (visitors) throw new StoreError('not_public', 'Fork a settlement from a scene instead.');
      requireLive(input.mode);
      requireLive(simulation.run(id).mode);
      return store.fork(id, input.at, input.label, input.mode);
    }, true);
  post('/saves/:id/allowance', command.extend({ cap: z.number().int().min(1).max(requestLimits.run) }),
    (input, id, request) => { requireOwner(request, id); return store.raiseRunLimit(id, input.cap); }, true);
  post('/saves/:id/interventions', viewer.extend({ expected: revision, text: z.string().trim().min(1).max(240), remote: z.boolean(), visible: z.literal(true), closure: routeClosureSchema.optional() }),
    (input, id, request) => {
      if (visitors) throw new StoreError('not_public', 'Events are not available on this server.');
      return simulation.inject(id, input.expected, input.text, input.remote, input.viewer, input.generation, input.closure);
    });
  app.get(api + '/saves/:id/replay', async request => {
    const id = uriParams.parse(request.params).id;
    // Public mode: replaying a whole history is costly; curated recordings were replayed on import, and owners may verify theirs.
    if (visitors && !visitors.owns(visitorOf(request), id)) throw new StoreError('not_owner', 'Only the visitor who started this settlement can replay-check it.');
    return simulation.replay(id);
  });
  app.get(api + '/saves/:id/compare', async request => simulation.compare(uriParams.parse(request.params).id, uriParams.parse({ id: (request.query as { other?: string }).other }).id));
  app.get(api + '/saves/:id/export', async (request, reply) => {
    const { id } = uriParams.parse(request.params);
    // Public mode: a full export rebuilds every state, so only a run's owner can download it (recordings ship as files).
    if (visitors && !visitors.owns(visitorOf(request), id)) throw new StoreError('not_owner', 'Only the visitor who started this settlement can export it.');
    return reply.header('content-disposition', 'attachment; filename="civilAItion-' + id + '.json"').send(simulation.export(id));
  });
  post('/provider/connect', command.extend({ secret: z.string().trim().min(8).max(512).nullable(), verify: z.boolean(),
    spendCap: z.number().int().min(10_000).max(requestLimits.maxSpend).optional() }), async (input, _id, request) => {
    if (visitors) {
      // The key is held in this visitor's provider memory only; the command receipt stores the returned status, never the input.
      const visitor = requireVisitor(request);
      const secret = input.secret === null ? null : visitorKey.safeParse(input.secret);
      if (secret && !secret.success) throw new StoreError('invalid_key', 'That does not look like an OpenAI API key (sk-…).');
      if (input.spendCap !== undefined) visitors.setSpendCap(visitor, input.spendCap);
      halt(visitor);
      return { ...await visitor.provider.connect(secret ? secret.data : null, input.verify, input.commandId), spendCap: visitor.spendCap };
    }
    simulation.stopAll();
    return provider.connect(input.secret, input.verify, input.commandId);
  });
  post('/provider/test', command, (input, _id, request) => visitors ? requireVisitor(request).provider.test(input.commandId) : provider.test(input.commandId));
  if (visitors) post('/provider/spend-cap', command.extend({ spendCap: z.number().int().min(10_000).max(requestLimits.maxSpend) }), (input, _id, request) => {
    const visitor = requireVisitor(request);
    visitors.setSpendCap(visitor, input.spendCap);
    return { spent: visitors.spent(visitor), spendCap: visitor.spendCap, maxSpendCap: limits.maxSpendCap };
  });
  if (fixtures) post('/provider/smoke', command, async () => {
    if (provider.status().state === 'disconnected') throw new StoreError('provider_required', 'Connect an OpenAI project key first.');
    const run = simulation.create({ label: 'OpenAI smoke test', mode: 'live', seed: 'river-042', variant: 'riverbank', policy: 'selective', cap: 3, rules: [] });
    return runProviderSmoke(store, provider, run);
  });
  post('/provider/disconnect', command, (_input, _id, request) => {
    if (visitors) { const visitor = requireVisitor(request); halt(visitor); return visitor.provider.disconnect(); }
    simulation.stopAll(); return provider.disconnect();
  });
  app.get(api + '/provider/status', async request => {
    if (!visitors) return provider.status();
    const visitor = visitorOf(request);
    return visitor ? visitor.provider.status() : { state: 'disconnected', model: provider.status().model, detail: 'Connect your own OpenAI key to start a settlement.' };
  });
  app.get(api + '/usage', async request => {
    const run = z.object({ run: z.string().optional() }).parse(request.query).run ?? null;
    if (!visitors) return store.usage(run);
    // Public mode: the visitor's own spend and cap, and the run's own counts; no installation-wide figures.
    const visitor = visitorOf(request), usage = store.usage(run && store.run(run) ? run : null);
    const spent = visitor ? visitors.spent(visitor) : 0;
    return { period: 0, limit: 0, attempted: 0, remaining: 0, inference: 0, metadata: 0, confirmed: spent, reserved: 0, spendLimit: visitor?.spendCap ?? 0,
      tokens: { input: 0, cached: 0, output: 0 }, purposes: {}, run: usage.run,
      visitor: { spent, spendCap: visitor?.spendCap ?? 0, maxSpendCap: limits.maxSpendCap } } satisfies Usage & { visitor: object };
  });
  app.get(api + '/usage/attempts', async request => {
    const { period, run } = z.object({ period: z.coerce.number().int().positive().optional(), run: z.uuid().optional() }).parse(request.query);
    if (visitors) {
      if (!run || !visitors.owns(visitorOf(request), run)) throw new StoreError('not_owner', 'Only your own runs’ attempts are listed here.');
      return { attempts: store.attemptsForRun(run) };
    }
    return { attempts: run ? store.attemptsForRun(run) : store.attempts(period) };
  });
  if (!visitors) post('/usage/periods', command.extend({ limit: z.number().int().min(1).max(requestLimits.maxInstallation), spendLimit: z.number().int().min(1).max(requestLimits.maxSpend) }),
    input => store.nextBudget(input.limit, input.spendLimit), true);

  app.get('/*', async (request, reply) => {
    const url = request.url.split('?')[0];
    if (url.startsWith('/api/')) return reply.code(404).send({ error: 'Unknown API route.' });
    const target = url === '/' ? resolve(dist, 'index.html') : resolve(dist, '.' + decodeURIComponent(url));
    if (!target.startsWith(resolve(dist) + sep)) return reply.code(404).send();
    try { return reply.type(mime[extname(target)] ?? 'application/octet-stream').send(await readFile(target)); }
    catch { return reply.code(404).type('text/plain').send('Viewer asset unavailable. Run npm run build or start npm run dev.'); }
  });
  app.addHook('preClose', async () => { for (const close of [...streams]) close(); simulation.stopAll(); visitors?.close(); });
  app.addHook('onClose', async () => { store.close(); });
  return { app, store, provider, simulation, port, visitors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (publicRequested()) {
    // Public (hosted) mode: refuse to start with any OpenAI key in the environment; visitors bring their own.
    // A configuration refusal is one plain line and exit code 1 (no stack trace in the deploy log; never a value).
    let config: ReturnType<typeof publicConfig>;
    try { assertPublicEnvironment(); config = publicConfig(); }
    catch (error) { console.error((error as Error).message); process.exit(1); }
    const { app, port } = buildServer({ port: config.port, public: { origin: config.origin, trustProxy: config.trustProxy, recordings: config.recordings ?? recordingsDirectory, limits: config.limits } });
    await app.listen({ host: config.listen, port });
    console.log('civilAItion (public mode, no server key) listening on ' + config.listen + ':' + port + ' for ' + config.origin);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
  } else {
    const { app, port } = buildServer({ envKey: process.env.OPENAI_API_KEY, recordings: recordingsDirectory, ...benchRequested() ? { bench: {} } : {} });
    await app.listen({ host: '127.0.0.1', port });
    console.log('civilAItion running at http://127.0.0.1:' + port);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
  }
}
