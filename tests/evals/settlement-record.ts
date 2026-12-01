import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Store } from '../../packages/store/index.ts';
import { exportSettlement, importSettlement, readRecording, writeRecording } from '../../packages/store/portable.ts';
import { recordingsDirectory } from '../../apps/server/simulation.ts';

// Exports a finished settlement-v1 run from a local database as a curated recording
// (packages/scenarios/recordings/<name>.json.gz). The public server imports recordings at start as read-only `recorded`
// runs, replaying and checking every scene, so visitors with no key can watch them. Makes no model calls and never
// reads a key: a recording holds the run's setup and its recorded scene inputs, never a ledger row. The written file is
// re-imported into a scratch in-memory store before the command reports success, so a recording that would not replay
// on the public server is caught here.

const { values } = parseArgs({ options: {
  database: { type: 'string', default: '.data/settlements.sqlite' }, save: { type: 'string' }, as: { type: 'string' }, label: { type: 'string' },
  summary: { type: 'string' }, out: { type: 'string' }, plain: { type: 'boolean', default: false }, partial: { type: 'boolean', default: false },
} });
if (!values.save || !values.as || !/^[a-z0-9-]{1,60}$/.test(values.as)) {
  throw new Error('Usage: npm run record:settlement -- --save <run id> --as <name> [--label "Riverbank"] [--summary "..."] [--database path] [--out dir] [--plain] [--partial]');
}
const store = new Store(values.database!, { readOnly: true });
try {
  const document = exportSettlement(store, values.save, { label: values.label, summary: values.summary, requireComplete: !values.partial });
  const directory = values.out ?? recordingsDirectory;
  mkdirSync(directory, { recursive: true });
  const path = join(directory, values.as + (values.plain ? '.json' : '.json.gz'));
  writeRecording(path, document);
  const check = new Store(':memory:');
  try { importSettlement(check, readRecording(path), { mode: 'recorded' }); }
  finally { check.close(); }
  console.log('Wrote ' + path + ' (' + document.scenes.length + ' scenes, ' + (document.curation.years ?? 0) + ' years); it replays exactly.');
} finally { store.close(); }
