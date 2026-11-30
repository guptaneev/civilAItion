// Stream D e2e server: the fixtures API on CIVIL_PORT (default 4331) with the hand-built v4 viewer run loaded.
import { buildServer } from '../../../apps/server/index.ts';
import { scenarios } from '../../../packages/scenarios/settlement-scenarios.ts';
import { fakeResponses } from '../../fixtures/responses.ts';
import { fixtureScenes, fixtureSeed } from '../../fixtures/settlement-v4-viewer.ts';

const port = Number(process.env.CIVIL_PORT ?? 4331), uiPort = Number(process.env.CIVIL_UI_PORT ?? 4332);
const server = buildServer({ port, uiPort, database: ':memory:', transport: fakeResponses });
server.store.create({ label: 'v4 viewer fixture', seed: fixtureSeed, mode: 'recorded', variant: 'riverbank', policy: 'selective', rules: [], cap: 100, engine: 'settlement-v1',
  settlement: { ...scenarios[0].setup, years: 50 } }, fixtureScenes());
await server.app.listen({ host: '127.0.0.1', port });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.app.close(); });
