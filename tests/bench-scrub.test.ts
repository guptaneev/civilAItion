import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertClean, exportRun, machineIdentity, scrub } from '../packages/bench/scrub.ts';
import type { Identity } from '../packages/bench/scrub.ts';
import { readRecording } from '../packages/store/portable.ts';
import { Store } from '../packages/store/index.ts';
import { offlineSetup, playOffline, saveOffline } from './fixtures/bench-offline.ts';

// Nothing exported may say whose it is, and the people of the story must come through untouched. Every identity is made up.
const who: Identity = { account: { name: 'Zadie Quill', email: 'zadie.quill@example.com', organisation: "Quill & Sons (Research)" }, user: 'zquill', home: '/Users/zquill', host: 'Zadies-Laptop.local' };

test('every kind of trace is removed, wherever it sits, and counted', () => {
  const value = { note: 'Write to zadie.quill@example.com or other@mail.example.org.', deep: [{ path: '/Users/zquill/Projects/x.ts', other: '/home/someone/y and C:\\Users\\Someone\\z' }],
    who: 'ZADIE  QUILL of Quill & Sons (Research)', machine: 'zadies-laptop, Zadies-Laptop.local', user: 'run by zquill_2, not zquiller', slug: '-Users-zquill-Projects', '/Users/zquill/key': 1, count: 3, none: null };
  const before = structuredClone(value), { value: clean, counts } = scrub(value, who);
  assert.deepEqual(counts, { email: 2, home: 4, account: 2, host: 2, user: 2 });
  assert.deepEqual(clean, { note: 'Write to [email] or [email].', deep: [{ path: '~/Projects/x.ts', other: '~/y and ~\\z' }], who: '[account] of [account]', machine: '[host], [host]', user: 'run by [user]_2, not zquiller', slug: '-Users-[user]-Projects', '~/key': 1, count: 3, none: null });
  assert.deepEqual(value, before);
  assertClean(clean, who);
  assert.throws(() => assertClean(value, who), error => { assert.match(String(error), /still names its maker: email at note/); assert.doesNotMatch(String(error), /zquill|zadie/i); return true; });
});
test('JSONL and CSV are scrubbed as text, quoted JSON inside them included', () => {
  const line = JSON.stringify({ inner: JSON.stringify({ text: 'hello\nzquill at /Users/zquill/a' }) }), { value, counts } = scrub(line + '\n' + line, who);
  assert.deepEqual([counts.user, counts.home], [2, 2]);
  assert.equal(JSON.parse(JSON.parse(value.split('\n')[0]).inner).text, 'hello\n[user] at ~/a');
  assert.equal(scrub('a,"zadie.quill@example.com",b', who).value, 'a,"[email]",b');
});
test('resident names and ordinary words win over a user or an account of the same name, and that is said', () => {
  const same: Identity = { user: 'bryn', host: 'mac', home: '/Users/bryn', account: { name: 'Ari' }, keep: ['Ari', 'Bryn'] }, { value, skipped } = scrub('Bryn asked Ari at the Mac, in /Users/bryn/x', same);
  assert.equal(value, 'Bryn asked Ari at the Mac, in ~/x');
  assert.deepEqual(skipped, ['account', 'host', 'user']);
});
test('a value that is not JSON is refused instead of passing as clean', () => { assert.throws(() => scrub({ a: new Map([['x', 'zquill']]) }, who), /Only JSON values/); });
test('the default identity is this machine', () => { const here = machineIdentity(); assert.ok(here.user && here.home && here.host); assert.equal(scrub(join(here.home!, 'x')).counts.home, 1); });

test('an exported run is scrubbed, replays when only its label was touched, and says so when world text was', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bench-scrub-'));
  try {
    const file = join(directory, 'run.sqlite'), setup = offlineSetup('random-legal', 2), scenes = playOffline('scrub', setup);
    let store = new Store(file);
    const run = store.create({ label: 'By zquill', mode: 'live', seed: 'scrub', variant: 'riverbank', policy: 'selective', rules: [], cap: 10_000, engine: 'settlement-v1', settlement: setup }, scenes);
    store.close();
    const out = join(directory, 'clean.json.gz'), report = exportRun(file, run.id, out, who);
    assert.deepEqual([report.verified, report.worldTextScrubbed, report.problem], [true, false, null]);
    // The label is in the recording twice: on the run and as the gallery's title.
    assert.equal(report.counts.user, 2);
    const text = JSON.stringify(readRecording(out));
    assert.doesNotMatch(text, /zquill/);
    for (const person of Object.values(scenes[0].state.people!)) assert.ok(text.includes(person.id), person.id);

    // The same run, with a resident who repeats the account's email: the text is removed and the copy no longer verifies.
    const leaky = playOffline('scrub', setup, turn => { turn.why = { text: 'Ask zadie.quill@example.com.', cites: null }; });
    const second = join(directory, 'leaky.sqlite');
    store = new Store(second); const told = saveOffline(store, 'scrub', setup, leaky); store.close();
    const altered = join(directory, 'altered.json'), said = exportRun(second, told.id, altered, who);
    assert.ok(said.counts.email > 0 && said.worldTextScrubbed && !said.verified);
    assert.match(said.problem!, /Replay does not reproduce|Recorded input differs/);
    assertClean(readRecording(altered), who);
    assert.ok(existsSync(altered));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
