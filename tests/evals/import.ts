import { readFileSync, statSync } from 'node:fs';
import { Store } from '../../packages/store/index.ts';
import { importRecording } from '../../packages/store/portable.ts';

const filename = process.argv[2];
if (!filename || statSync(filename).size > 16 * 1024 * 1024) throw new Error('Supply a civilAItion export of up to 16 MiB.');
const document: unknown = JSON.parse(readFileSync(filename, 'utf8'));
const store = new Store(process.env.CIVIL_DB ?? '.data/settlements.sqlite');
try {
  const run = importRecording(store, document);
  console.log('Imported and replay-verified ' + run.label + ' at scene ' + run.head + ' (' + run.id + ').');
} finally { store.close(); }
