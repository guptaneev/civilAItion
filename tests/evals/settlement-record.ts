import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Store } from '../../packages/store/index.ts';
import { digest } from '../../packages/scenarios/index.ts';
import { recordingsDirectory } from '../../apps/server/simulation.ts';

// Exports a finished settlement-v1 run from a local database as a recorded starter
// (packages/scenarios/recordings/<name>.json). The server imports recordings at start, replaying and
// checking every scene, so players with no key can browse them. Makes no model calls.

const { values } = parseArgs({ options: { database: { type: 'string', default: '.data/settlements.sqlite' }, save: { type: 'string' }, as: { type: 'string' }, label: { type: 'string' } } });
if (!values.save || !values.as || !/^[a-z0-9-]{1,60}$/.test(values.as)) throw new Error('Usage: npm run record:settlement -- --save <run id> --as <name> [--label "Riverbank"] [--database path]');
const store = new Store(values.database!);
const run = store.run(values.save);
if (!run || run.engine !== 'settlement-v1') throw new Error('No settlement-v1 run ' + values.save + ' in ' + values.database + '.');
const scenes = store.history(run.id, run.head).map(({ number, minute, hash, input, events, evidence }) => ({ number, minute, hash, input, inputHash: evidence?.input ?? digest(input), journalHash: evidence?.journal ?? digest(events) }));
const document = { format: 'civilAItion/1', run: { engine: run.engine, settlement: run.settlement, label: values.label ?? run.label, seed: run.seed, variant: run.variant, policy: run.policy,
  cap: run.cap, head: run.head - run.first, models: run.models, protocol: run.protocol }, scenes };
if (run.first !== 0) throw new Error('Record a run that starts at scene 0 (a fork carries its parent history; export the parent instead).');
mkdirSync(recordingsDirectory, { recursive: true });
writeFileSync(recordingsDirectory + values.as + '.json', JSON.stringify(document));
console.log('Wrote ' + recordingsDirectory + values.as + '.json (' + scenes.length + ' scenes).');
store.close();
