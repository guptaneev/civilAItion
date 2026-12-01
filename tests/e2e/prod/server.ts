// Production viewer e2e server on CIVIL_PORT (default 4381), with no model key (never reads .env).
// CIVIL_DB=<a copy of a recorded database> serves real recorded runs read-only in practice; without it, the hand-built
// v4 viewer fixture run is loaded into memory on the fixtures transport.
import { buildServer } from '../../../apps/server/index.ts';
import { scenarios } from '../../../packages/scenarios/settlement-scenarios.ts';
import { fakeResponses } from '../../fixtures/responses.ts';
import { fixtureScenes, fixtureSeed } from '../../fixtures/settlement-v4-viewer.ts';

const port = Number(process.env.CIVIL_PORT ?? 4381), uiPort = Number(process.env.CIVIL_UI_PORT ?? 5221);
const database = process.env.CIVIL_DB;
const server = database
  ? buildServer({ port, uiPort, database, envKey: undefined })
  : buildServer({ port, uiPort, database: ':memory:', transport: fakeResponses });
if (!database) server.store.create({ label: 'v4 viewer fixture', seed: fixtureSeed, mode: 'recorded', variant: 'riverbank', policy: 'selective', rules: [], cap: 100, engine: 'settlement-v1',
  settlement: { ...scenarios[0].setup, years: 50 } }, fixtureScenes());
await server.app.listen({ host: '127.0.0.1', port });
console.log('prod viewer API on http://127.0.0.1:' + port + (database ? ' (' + database + ')' : ' (fixture)'));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.app.close(); });
