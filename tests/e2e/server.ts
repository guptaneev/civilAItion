import { buildServer } from '../../apps/server/index.ts';
import type { ChronicleAction } from '../../packages/contracts/index.ts';
import { decision } from '../../packages/scenarios/scripted.ts';
import { fakeResponses, structured } from '../fixtures/responses.ts';

const founderTransport: typeof fetch = async (url, init) => {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (body?.text?.format?.name !== 'civil_founder_v2') return fakeResponses(url, init);
  const view = JSON.parse(body.input);
  let chronicle: ChronicleAction | null = null;
  if (view.year === 0 && view.actor === 'ari') chronicle = {
    kind: 'offer', title: 'Water and grain exchange', purpose: 'Build a basin and exchange supplies.',
    workers: [{ resident: 'ari', effort: 30 }], years: 25, replaces: null,
    activity: { kind: 'program', steps: [
      { kind: 'build', purpose: 'water' },
      { kind: 'exchange', from: 'ari', to: 'bryn', give: 'water', amount: .2, receive: 'food', payment: .1 },
    ] },
  };
  if (view.actor === 'bryn' && view.pending.length) {
    chronicle = { kind: 'accept', practice: view.pending[0].id, revision: view.pending[0].revision };
  }
  return structured(decision('Check the new provisions.', [], { chronicle }));
};

const fixtures = buildServer({ port: 4312, uiPort: 4313, database: ':memory:', transport: fakeResponses });
const production = buildServer({ port: 4314, database: ':memory:', transport: founderTransport, fixtures: false });
await production.app.listen({ host: '127.0.0.1', port: 4314 });
await fixtures.app.listen({ host: '127.0.0.1', port: 4312 });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  void Promise.all([fixtures.app.close(), production.app.close()]);
});
