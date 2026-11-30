// Offline grain-store scenario: plays settlement-v1 with edited founders and fixture agents,
// then walks back from the store to the threads that explain it. No provider, no spend.
// Usage: npm run scenario:grain-store [-- --json]
import { grainStoreSeed, grainStoreSetup, playScripted } from '../../packages/scenarios/grain-store.ts';
import { compareReplays } from '../../packages/sim/index.ts';
import { placeHistory, threadTranscript } from '../../packages/sim/settlement-history.ts';

const started = Date.now();
const scenes = playScripted(grainStoreSeed, grainStoreSetup);
const world = scenes.at(-1)!.state;
const replay = compareReplays(scenes);
const store = Object.values(world.places!).find(place => place.archetype === 'store')!;
const history = placeHistory(world, store.id)!;
const events = scenes.flatMap(scene => scene.events);
const report = {
  seed: grainStoreSeed, founders: grainStoreSetup.founders.map(founder => founder.name), scenes: scenes.length, year: world.settlement!.clock.year,
  replayValid: replay.valid, milliseconds: Date.now() - started, counters: world.settlement!.counters,
  store: { id: store.id, name: store.name, status: store.status, condition: store.condition, access: history.rule?.text ?? null },
  history: history.history.map(line => 'year ' + line.year + ' ' + ['spring', 'summer', 'autumn', 'winter'][line.season] + ': ' + line.text + (line.threads.length ? ' [' + line.threads.join(', ') + ']' : '')),
  maintenance: history.maintenance.map(item => item.text),
  threads: history.threads.map(item => {
    const transcript = threadTranscript(world, item.id, events)!;
    return { ...item, messages: transcript.messages.map(message => 'y' + message.year + ' ' + transcript.people[message.from] + ' (' + message.kind + '): ' + message.text) };
  }),
};
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`Grain store, seed ${report.seed}, founders ${report.founders.join(', ')}: ${report.scenes} scenes to year ${report.year}, replay ${report.replayValid ? 'verified' : 'FAILED'} (${report.milliseconds} ms)`);
  console.log(`\n${report.store.name} (${report.store.status}, condition ${Math.round(report.store.condition * 100)}%)\nAccess: ${report.store.access}\n`);
  for (const line of report.history) console.log('  ' + line);
  for (const line of report.maintenance) console.log('  ' + line);
  for (const thread of report.threads) {
    console.log(`\nThread ${thread.id} · ${thread.topic} · ${thread.tier}, ${thread.status} after ${thread.rounds} rounds · role ${thread.role} · significance ${thread.significance}`);
    for (const message of thread.messages) console.log('    ' + message);
  }
}
if (!replay.valid) process.exitCode = 1;
