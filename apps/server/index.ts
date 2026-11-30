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
import { runProviderSmoke } from './smoke.ts';
import { emergentProtocol, Simulation } from './simulation.ts';
import { registerSettlementReads } from './settlement.ts';
import { forkChangeSchema, settlementSceneLimit, settlementSetupSchema } from '../../packages/contracts/settlement.ts';
import type { FoundersResponse, ScenariosResponse } from '../../packages/contracts/settlement.ts';
import { scenarios } from '../../packages/scenarios/settlement-scenarios.ts';
import { defaultFounders } from '../../packages/sim/settlement.ts';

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

export function buildServer(options: { database?: string; port?: number; uiPort?: number; transport?: typeof fetch; envKey?: string; clock?: () => number; fixtures?: boolean } = {}) {
  const port = options.port ?? Number(process.env.CIVIL_PORT ?? 4310), uiPort = options.uiPort;
  const hosts = new Set([String(port), ...(uiPort ? [String(uiPort)] : [])].flatMap(port => ['127.0.0.1:' + port, 'localhost:' + port, '[::1]:' + port]));
  const token = randomBytes(36).toString('base64url');
  const app = Fastify({ logger: false, bodyLimit: 20_000, trustProxy: false });
  const store = new Store(options.database ?? process.env.CIVIL_DB ?? '.data/settlements.sqlite');
  const provider = new Provider(store, { transport: options.transport, envKey: options.envKey, concurrency: Number(process.env.CIVIL_PROVIDER_CONCURRENCY) });
  const fixtures = options.fixtures ?? Boolean(options.transport);
  const simulation = new Simulation(store, provider, options.clock, fixtures);
  const requireLive = (mode: string) => {
    if (!fixtures && mode !== 'live') throw new StoreError('unsupported_mode', 'Gameplay requires a live OpenAI settlement.');
  };
  const inflight = new Map<string, { binding: string; promise: Promise<unknown> }>();
  const streams = new Set<() => void>();

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host ?? '';
    if (!hosts.has(host)) return reply.code(403).send({ error: 'This server accepts only its expected loopback Host.' });
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
    if (!request.url.startsWith(api)) return;
    reply.header('cache-control', 'no-store');
    if (request.headers.origin && request.headers.origin !== serverOrigin(host)) return reply.code(403).send({ error: 'This request must use the same browser origin.' });
    if (request.method !== 'GET' && request.method !== 'HEAD' &&
      (request.headers.origin !== serverOrigin(host) || request.headers['x-civil-session'] !== token)) {
      return reply.code(403).send({ error: 'The local browser session could not authorize this command.' });
    }
  });
  app.setErrorHandler((failure, _request, reply) => {
    if (failure instanceof z.ZodError) return reply.code(400).send({ code: 'invalid_command', error: 'The input did not match the command contract.' });
    if (failure instanceof StoreError) return reply.code(failure.code.startsWith('missing') ? 404 : 409).send({ code: failure.code, error: failure.message });
    const status = failure && typeof failure === 'object' && 'statusCode' in failure && typeof failure.statusCode === 'number' ? failure.statusCode : 500;
    return reply.code(status < 500 ? status : 500).send({ code: 'local_error', error: 'The local server could not finish the request.' });
  });

  function post<T extends z.ZodType<{ commandId: string }>>(route: string, schema: T, handler: (input: z.output<T>, id: string) => unknown, atomic = false) {
    app.post(api + route, async (request, reply) => {
      const input = schema.parse(request.body);
      const id = route.includes(':id') ? uriParams.parse(request.params).id : '';
      const binding = route + ':' + id;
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
        ? store.transaction(() => remember(handler(input, id)))
        : Promise.resolve(handler(input, id)).then(remember))
        .finally(() => inflight.delete(input.commandId));
      inflight.set(input.commandId, { binding, promise: task });
      return reply.send({ disposition: 'accepted', result: await task });
    });
  }

  app.get(api + '/session', async () => ({ token, demo: fixtures ? 'riverbank-demo' : null, fixtures, societyVersion: 'v3', emergentProtocol }));
  app.get(api + '/saves', async () => ({ saves: store.list().filter(run => fixtures || (run.mode === 'live' && run.label !== 'OpenAI smoke test') || (run.mode === 'recorded' && run.engine === 'settlement-v1')) }));
  post('/saves', command.extend({
    label: z.string().trim().min(1).max(80), seed: z.string().trim().min(1).max(64),
    mode: z.enum(['scripted', 'live']), variant: z.enum(variants), policy: z.enum(['selective', 'rules-only']),
    cap: z.number().int().min(1).max(requestLimits.run), engine: z.enum(['emergent-v1', 'settlement-v1']).optional(), setup: emergentSetupSchema.optional(), settlement: settlementSetupSchema.optional(), rules: z.array(z.strictObject({ rule: z.unknown(), approval: z.strictObject({ reviewer: z.string().trim().min(1).max(100), ruleHash: z.string(), fixtureHash: z.string(), created: z.iso.datetime() }) })).max(1).optional(),
  }), async input => {
    requireLive(input.mode);
    const rules = input.rules?.map(entry => {
      if (!entry.rule) throw new StoreError('invalid_rule', 'The review record has no candidate rule.');
      const rule = validateRule(entry.rule);
      if (entry.approval.ruleHash !== digest(rule) || entry.approval.fixtureHash !== digest(reviewedFixtures)) throw new StoreError('invalid_rule', 'The review record does not match the candidate and fixtures.');
      return rule;
    }) ?? [];
    // Stream A (E23, wave 2): a live settlement on a preset is founded by one world call first (recorded in the setup);
    // the run is then created in one transaction. Scripted runs keep the preset's numbers (a counted fallback).
    const settlement = input.settlement && input.mode === 'live' && input.engine === 'settlement-v1' ? (await simulation.settlement.found(input.settlement)).setup : input.settlement;
    return store.transaction(() => simulation.create({ ...input, settlement, rules }));
  });
  // W8: the world writes a terrain from the player's one line; the viewer sends the result as the setup's terrainSpec.
  post('/settlement/terrain', command.extend({ prompt: z.string().trim().min(1).max(200),
    profile: z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), version: z.string().regex(/^[a-z0-9.-]{1,20}$/) }).optional() }), input => {
    requireLive('live');
    return simulation.settlement.describeTerrain(input.prompt, input.profile);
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
  app.get(api + '/saves/:id/fork-options', async request => simulation.settlement.forkOptions(settlementRun(uriParams.parse(request.params).id), sceneOf(request.query).at));
  post('/saves/:id/forks/settlement', command.extend({ at: revision, label: z.string().trim().min(1).max(80), mode: z.enum(['scripted', 'live']), change: forkChangeSchema }),
    (input, id) => {
      requireLive(input.mode);
      const run = settlementRun(id);
      return simulation.settlement.fork(run, input.at, input.label, input.mode, input.change);
    }, true);
  post('/saves/:id/spend-cap', command.extend({ spendCap: z.number().int().min(10_000).max(requestLimits.maxSpend) }),
    (input, id) => store.raiseRunSpendCap(id, input.spendCap), true);
  app.get(api + '/saves/:id/status', async request => simulation.status(uriParams.parse(request.params).id));
  app.get(api + '/saves/:id/stream', async (request, reply) => {
    const id = uriParams.parse(request.params).id;
    const { viewer: client } = z.object({ viewer: z.uuid() }).parse(request.query);
    simulation.run(id);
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
    const cleanup = () => { clearInterval(ping); unsubscribe(); streams.delete(shutdown); simulation.disconnect(client, id); };
    const shutdown = () => { cleanup(); reply.raw.end(); };
    streams.add(shutdown);
    reply.raw.on('close', cleanup);
    update();
  });
  post('/saves/:id/scenes/next', viewer.extend({ expected: revision, visible: z.literal(true), routines: z.boolean().optional() }),
    (input, id) => {
      requireLive(simulation.run(id).mode);
      if (!fixtures && input.routines) throw new StoreError('unsupported_mode', 'Resume the live decision window to continue.');
      return simulation.step(id, input.viewer, input.generation, input.expected, input.routines ?? false);
    });
  post('/saves/:id/playback', viewer.extend({ action: z.enum(['play', 'renew', 'pause']), visible: z.boolean(), pace: z.number().int().min(300).max(5000).optional() }), (input, id) => {
    requireLive(simulation.run(id).mode);
    if (input.action === 'pause' || !input.visible) return simulation.pause(id, input.viewer, input.generation);
    if (input.action === 'renew') return simulation.renew(id, input.viewer, input.generation);
    return simulation.play(id, input.viewer, input.generation, input.pace ?? 1100);
  });
  post('/saves/:id/forks', command.extend({ at: revision, label: z.string().trim().min(1).max(80), mode: z.enum(['scripted', 'live']) }),
    (input, id) => {
      requireLive(input.mode);
      requireLive(simulation.run(id).mode);
      return store.fork(id, input.at, input.label, input.mode);
    }, true);
  post('/saves/:id/allowance', command.extend({ cap: z.number().int().min(1).max(requestLimits.run) }),
    (input, id) => store.raiseRunLimit(id, input.cap), true);
  post('/saves/:id/interventions', viewer.extend({ expected: revision, text: z.string().trim().min(1).max(240), remote: z.boolean(), visible: z.literal(true), closure: routeClosureSchema.optional() }),
    (input, id) => simulation.inject(id, input.expected, input.text, input.remote, input.viewer, input.generation, input.closure));
  app.get(api + '/saves/:id/replay', async request => simulation.replay(uriParams.parse(request.params).id));
  app.get(api + '/saves/:id/compare', async request => simulation.compare(uriParams.parse(request.params).id, uriParams.parse({ id: (request.query as { other?: string }).other }).id));
  app.get(api + '/saves/:id/export', async (request, reply) => {
    const { id } = uriParams.parse(request.params);
    return reply.header('content-disposition', 'attachment; filename="civilAItion-' + id + '.json"').send(simulation.export(id));
  });
  post('/provider/connect', command.extend({ secret: z.string().trim().min(8).max(512).nullable(), verify: z.boolean() }), async input => {
    simulation.stopAll();
    return provider.connect(input.secret, input.verify, input.commandId);
  });
  post('/provider/test', command, input => provider.test(input.commandId));
  if (fixtures) post('/provider/smoke', command, async () => {
    if (provider.status().state === 'disconnected') throw new StoreError('provider_required', 'Connect an OpenAI project key first.');
    const run = simulation.create({ label: 'OpenAI smoke test', mode: 'live', seed: 'river-042', variant: 'riverbank', policy: 'selective', cap: 3, rules: [] });
    return runProviderSmoke(store, provider, run);
  });
  post('/provider/disconnect', command, () => { simulation.stopAll(); return provider.disconnect(); });
  app.get(api + '/provider/status', async () => provider.status());
  app.get(api + '/usage', async request => store.usage(z.object({ run: z.string().optional() }).parse(request.query).run ?? null));
  app.get(api + '/usage/attempts', async request => {
    const { period, run } = z.object({ period: z.coerce.number().int().positive().optional(), run: z.uuid().optional() }).parse(request.query);
    return { attempts: run ? store.attemptsForRun(run) : store.attempts(period) };
  });
  post('/usage/periods', command.extend({ limit: z.number().int().min(1).max(requestLimits.maxInstallation), spendLimit: z.number().int().min(1).max(requestLimits.maxSpend) }),
    input => store.nextBudget(input.limit, input.spendLimit), true);

  app.get('/*', async (request, reply) => {
    const url = request.url.split('?')[0];
    if (url.startsWith('/api/')) return reply.code(404).send({ error: 'Unknown API route.' });
    const target = url === '/' ? resolve(dist, 'index.html') : resolve(dist, '.' + decodeURIComponent(url));
    if (!target.startsWith(resolve(dist) + sep)) return reply.code(404).send();
    try { return reply.type(mime[extname(target)] ?? 'application/octet-stream').send(await readFile(target)); }
    catch { return reply.code(404).type('text/plain').send('Viewer asset unavailable. Run npm run build or start npm run dev.'); }
  });
  app.addHook('preClose', async () => { for (const close of [...streams]) close(); simulation.stopAll(); });
  app.addHook('onClose', async () => { store.close(); });
  return { app, store, provider, simulation, port };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { app, port } = buildServer({ envKey: process.env.OPENAI_API_KEY });
  await app.listen({ host: '127.0.0.1', port });
  console.log('civilAItion running at http://127.0.0.1:' + port);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
}
