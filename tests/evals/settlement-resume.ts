// Resume live study runs that stopped mid-way (machine slept or the process ended): steps each run to its horizon or
// its own dollar cap. Usage: node --env-file-if-exists=.env tests/evals/settlement-resume.ts --database <file> [--run <id>]... [--plan] (--plan: the run uses Claude models on this machine's Claude plan)
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { buildServer } from '../../apps/server/index.ts';
import { planFromEnvironment } from './plan-models.ts';

const { values } = parseArgs({ options: { database: { type: 'string' }, run: { type: 'string', multiple: true }, plan: { type: 'boolean', default: false } } });
if (!values.database) throw new Error('--database is required');
const built = buildServer({ database: values.database, envKey: process.env.OPENAI_API_KEY, port: 0, ...(values.plan ? { plan: planFromEnvironment(values.database) } : {}) });
const { simulation, store } = built as any;
await built.provider.connect(null, false, randomUUID());
if ((await built.provider.test(randomUUID())).state !== 'ready') throw new Error('The provider is not ready.');
const ids: string[] = values.run ?? [];
await Promise.all(ids.map(async id => {
  let expected = store.run(id).head, generation = 1, retries = 0;
  console.log(id.slice(0, 8) + ': resuming at scene ' + expected);
  while (!simulation.status(id).complete) {
    const result = await simulation.step(id, randomUUID(), generation++, expected, false);
    if (result.blocked) {
      const code = store.frontier(id)?.pause ?? 'provider';
      if (code === 'viewer' || ((code === 'provider' || code === 'request_cap') && retries < 12)) {
        if (code !== 'viewer') { retries++; await new Promise(done => setTimeout(done, Math.min(60_000, 1000 * 2 ** (retries - 1)))); }
        continue;
      }
      console.log(id.slice(0, 8) + ': stopped (' + code + '): ' + result.reason); break;
    }
    retries = 0; expected = result.revision;
    if (expected % 25 === 0) console.log(id.slice(0, 8) + ': scene ' + expected + ', year ' + store.scene(id, expected).state.settlement.clock.year + ', $' + (store.runSpend(store.run(id).lineage) / 1e6).toFixed(2));
  }
  console.log(id.slice(0, 8) + ': done at scene ' + store.run(id).head);
}));
