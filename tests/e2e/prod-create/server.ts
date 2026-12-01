// "Start your own" e2e server: a PUBLIC server (visitor sessions, no server key) on CIVIL_PORT (default 4391) for the
// Vite UI on CIVIL_UI_PORT (default 5231), with the fake settlement transport (tests/fixtures/settlement.ts): no model is
// ever called and no .env is read. A short scripted run is recorded at start and imported as the curated run to fork.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../../../apps/server/index.ts';
import { scenarios } from '../../../packages/scenarios/settlement-scenarios.ts';
import { Store } from '../../../packages/store/index.ts';
import { exportSettlement, writeRecording } from '../../../packages/store/portable.ts';
import { settlementTransport } from '../../fixtures/settlement.ts';

if (Object.keys(process.env).some(name => /^OPENAI_/i.test(name) && process.env[name])) throw new Error('This e2e server never runs with an OpenAI key in its environment.');
const port = Number(process.env.CIVIL_PORT ?? 4391), uiPort = Number(process.env.CIVIL_UI_PORT ?? 5231);
const directory = mkdtempSync(join(tmpdir(), 'civil-create-e2e-'));
const recordings = join(directory, 'recordings');
mkdirSync(recordings);

// A curated run: an offline scripted settlement (no calls), recorded like `npm run record:settlement` does.
const local = buildServer({ database: join(directory, 'local.sqlite'), transport: settlementTransport(), fixtures: true });
const created = local.simulation.create({ label: 'The Practice Bend', seed: 'curated-e2e', mode: 'scripted', variant: 'riverbank', policy: 'selective', cap: 2000, rules: [], engine: 'settlement-v1',
  settlement: { ...scenarios[0].setup, years: 8, narrator: true, script: 'grain-store' } });
let generation = 1, expected = 0;
while (!local.simulation.status(created.id).complete) expected = (await local.simulation.step(created.id, randomUUID(), generation++, expected, false)).revision;
writeRecording(join(recordings, 'practice-bend.json'), exportSettlement(local.store as Store, created.id, { label: 'The Practice Bend', summary: 'Eight scripted years on the river bend, for the e2e checks.' }));
await local.app.close();

// The public server: only the UI origin is accepted (the Vite proxy keeps the browser's Host and Origin).
const transport = settlementTransport(undefined, { delay: Number(process.env.CIVIL_E2E_DELAY ?? 25) });
const server = buildServer({ database: join(directory, 'public.sqlite'), transport, recordings, public: { origin: 'http://127.0.0.1:' + uiPort } });
await server.app.listen({ host: '127.0.0.1', port });
console.log('create e2e API (public mode, fake transport) on http://127.0.0.1:' + port + ' for http://127.0.0.1:' + uiPort);
const stop = () => { void server.app.close().finally(() => rmSync(directory, { recursive: true, force: true })); };
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
