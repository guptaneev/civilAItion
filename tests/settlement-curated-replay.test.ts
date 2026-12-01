import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { SettlementSetup } from '../packages/contracts/settlement.ts';
import { Store } from '../packages/store/index.ts';
import { importSettlement, readRecording } from '../packages/store/portable.ts';

// The curated recordings shipped with the app (packages/scenarios/recordings) are v16 and v17 runs. Importing one replays
// every scene and checks each recorded hash, so this fails if a crash guard or a later wave changes what an older run does.

const directory = new URL('../packages/scenarios/recordings/', import.meta.url);

for (const file of readdirSync(directory).filter(name => /\.json(\.gz)?$/.test(name)).sort()) {
  test('the shipped recording ' + file + ' imports and replays exactly', () => {
    const document = readRecording(new URL(file, directory).pathname) as { run: { settlement: SettlementSetup }; curation: { scenes: number } };
    const store = new Store(':memory:');
    try {
      const run = importSettlement(store, document);
      assert.equal(run.head, document.curation.scenes - 1);
      assert.deepEqual(run.settlement!.profile, document.run.settlement.profile);
      assert.ok(Number(run.settlement!.profile!.version) <= 17, 'recorded before wave 16');
    } finally { store.close(); }
  });
}
