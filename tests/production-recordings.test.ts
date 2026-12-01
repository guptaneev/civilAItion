import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { buildServer } from '../apps/server/index.ts';
import { loadSettlementRecordings } from '../apps/server/simulation.ts';
import type { ErasResponse, MomentIndexResponse, MomentsResponse, PeopleResponse, PlaceDetail, PlacesResponse } from '../packages/contracts/settlement.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { defaultProfileRef } from '../packages/sim/settlement-profiles.ts';
import { Store } from '../packages/store/index.ts';
import { exportSettlement, importSettlement, readRecording, secretPattern, writeRecording } from '../packages/store/portable.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';

// Production, part A: curated recordings. A finished run is exported (npm run record:settlement) to a portable file the
// public server imports at start as a read-only `recorded` run: listed in the gallery and playable with year jumps,
// moments, eras with narrations and place histories, with no key and no model call.

const root = new URL('..', import.meta.url).pathname;
const origin = 'https://civil.test', host = 'civil.test';

/** Plays an offline scripted run to its horizon through a fixtures server backed by a database file. */
async function scriptedRun(database: string, years: number, label: string) {
  const built = buildServer({ database, transport: settlementTransport(), fixtures: true });
  try {
    const session = (await built.app.inject({ url: '/api/v1/session', headers: { host: '127.0.0.1:4310' } })).json() as { token: string };
    const created = await built.app.inject({ method: 'POST', url: '/api/v1/saves', headers: { host: '127.0.0.1:4310', origin: 'http://127.0.0.1:4310', 'x-civil-session': session.token, 'content-type': 'application/json' },
      payload: { commandId: randomUUID(), label, seed: 'curated-' + years, mode: 'scripted', variant: 'riverbank', policy: 'selective', cap: 2000, engine: 'settlement-v1',
        settlement: { ...scenarios[0].setup, years, narrator: true, script: 'grain-store' } } });
    assert.equal(created.statusCode, 200, created.body);
    const run = created.json().result as { id: string };
    let generation = 1, expected = 0;
    while (!built.simulation.status(run.id).complete) {
      const result = await built.simulation.step(run.id, randomUUID(), generation++, expected, false);
      assert.equal(result.blocked, false);
      expected = result.revision;
    }
    return run.id;
  } finally { await built.app.close(); }
}

test('an offline scripted century records, imports read-only on a public server, and plays with no key or call', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'civil-curated-'));
  const database = join(directory, 'local.sqlite'), recordings = join(directory, 'recordings');
  try {
    const id = await scriptedRun(database, 100, 'A scripted century');
    // The recording command (read-only on the database; no key, no call), checked by re-import before it reports.
    const recorded = spawnSync(process.execPath, [join(root, 'tests/evals/settlement-record.ts'), '--database', database, '--save', id, '--as', 'century',
      '--label', 'Riverbank century', '--summary', 'A hundred scripted years on the river bend.', '--out', recordings], { cwd: root, encoding: 'utf8', timeout: 240_000, env: { PATH: process.env.PATH } });
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.match(recorded.stdout, /century\.json\.gz \(\d+ scenes, 100 years\); it replays exactly/);
    const file = join(recordings, 'century.json.gz');
    const text = gunzipSync(readFileSync(file)).toString();
    assert.equal(secretPattern.test(text), false);
    const document = JSON.parse(text) as { run: { settlement: { profile?: unknown } }; curation: { title: string; years: number; scenes: number }; scenes: { input: unknown }[] };
    assert.deepEqual(document.curation.title, 'Riverbank century');
    assert.equal(document.curation.years, 100);
    assert.ok(document.scenes.length > 300 && document.scenes.length === document.curation.scenes);
    assert.ok(text.includes('"narration"'), 'era narrations are part of the recording');
    assert.equal(text.includes('"state"'), false, 'states are rebuilt by replay, never shipped');

    let calls = 0;
    const transport: typeof fetch = async () => { calls++; throw new Error('A recorded run must never call the provider.'); };
    const started = Date.now();
    let server = buildServer({ database: join(directory, 'public.sqlite'), transport, public: { origin, recordings } });
    const importSeconds = (Date.now() - started) / 1000;
    try {
      const get = async <T>(url: string) => {
        const response = await server.app.inject({ url: '/api/v1' + url, headers: { host } });
        assert.equal(response.statusCode, 200, url + ': ' + response.body);
        return response.json() as T;
      };
      const listed = (await get<{ saves: { id: string; mode: string; label: string; head: number }[] }>('/saves')).saves;
      const curated = listed.find(save => save.id === 'starter-century')!;
      assert.equal(curated.mode, 'recorded');
      assert.equal(curated.label, 'Riverbank century');
      assert.deepEqual((curated as { curation?: unknown }).curation, { summary: 'A hundred scripted years on the river bend.' }, 'the gallery card line');
      assert.equal((await get<{ complete: boolean }>('/saves/starter-century/status')).complete, true);
      // Year jumps, people, places and a place's history, eras with narrations, moments, the codex: all without a session.
      const year50 = await get<PlacesResponse>('/saves/starter-century/places?year=50');
      assert.ok(year50.year <= 50 && year50.year >= 49);
      assert.ok(year50.places.length > 0);
      const people = await get<PeopleResponse>('/saves/starter-century/people?year=80');
      assert.ok(people.people.length > 0);
      const place = await get<PlaceDetail>('/saves/starter-century/places/' + encodeURIComponent(year50.places[0].id));
      assert.ok(place.history.length > 0);
      const eras = await get<ErasResponse>('/saves/starter-century/eras');
      assert.ok(eras.eras.length >= 4);
      assert.ok(eras.eras.some(era => era.narration), 'narrated eras');
      const markers = await get<MomentIndexResponse>('/saves/starter-century/moments/index');
      assert.ok(markers.markers.length > 0);
      const moments = await get<MomentsResponse>('/saves/starter-century/moments?year=' + markers.markers[0].year);
      assert.ok(moments.moments.length > 0);
      await get('/saves/starter-century/codex?year=60');
      await get('/saves/starter-century/snapshot?at=40');
      // Read-only: no one can advance a recording, with or without a session.
      const session = (await get<{ token: string }>('/session')).token;
      const headers = { host, origin, 'x-civil-session': session, 'content-type': 'application/json' };
      const stepped = await server.app.inject({ method: 'POST', url: '/api/v1/saves/starter-century/scenes/next', headers,
        payload: { commandId: randomUUID(), viewer: randomUUID(), generation: 1, expected: curated.head, visible: true } });
      assert.equal(stepped.statusCode, 409);
      assert.equal(stepped.json().code, 'unsupported_mode');
      const played = await server.app.inject({ method: 'POST', url: '/api/v1/saves/starter-century/playback', headers,
        payload: { commandId: randomUUID(), viewer: randomUUID(), generation: 1, action: 'play', visible: true } });
      assert.equal(played.json().code, 'unsupported_mode');
      assert.equal(calls, 0, 'no model call');
    } finally { await server.app.close(); }

    // A restart keeps the imported recording (no second replay); a re-recorded file replaces it.
    const again = Date.now();
    server = buildServer({ database: join(directory, 'public.sqlite'), transport, public: { origin, recordings } });
    try {
      assert.ok((Date.now() - again) / 1000 < Math.max(1, importSeconds / 2), 'an unchanged recording is not replayed again');
      const short = await scriptedRun(database, 3, 'Three years');
      const store = new Store(database, { readOnly: true });
      try { writeRecording(join(recordings, 'century.json'), exportSettlement(store, short, { label: 'Replaced' })); }
      finally { store.close(); }
      rmSync(file);
      assert.deepEqual(loadSettlementRecordings(server.store, recordings), ['starter-century']);
      assert.equal(server.store.run('starter-century')!.label, 'Replaced');
      // A tampered recording is skipped with a reason, and the server carries on.
      const tampered = readRecording(join(recordings, 'century.json')) as { scenes: { input: { settlement?: { turns: Record<string, { value?: { note?: unknown } }> } } }[] };
      const scene = tampered.scenes.find(item => Object.keys(item.input.settlement?.turns ?? {}).length)!;
      Object.values(scene.input.settlement!.turns)[0].value!.note = { kind: 'hope', text: 'forged', about: null };
      writeFileSync(join(recordings, 'forged.json'), JSON.stringify(tampered));
      const errors: string[] = [];
      const saved = console.error;
      console.error = (...parts: unknown[]) => { errors.push(parts.join(' ')); };
      try { assert.deepEqual(loadSettlementRecordings(server.store, recordings), ['starter-century']); }
      finally { console.error = saved; }
      assert.match(errors.join('\n'), /Skipped recording forged\.json: (Replay does not reproduce|Recorded input differs)/);
      assert.equal(calls, 0);
    } finally { await server.app.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('a live-shaped current-profile run (provider results, narrator calls) records and imports, and a recording never holds a key', async () => {
  const built = buildServer({ database: ':memory:', transport: settlementTransport(), envKey: sentinel, fixtures: true });
  try {
    const session = (await built.app.inject({ url: '/api/v1/session', headers: { host: '127.0.0.1:4310' } })).json() as { token: string };
    const headers = { host: '127.0.0.1:4310', origin: 'http://127.0.0.1:4310', 'x-civil-session': session.token, 'content-type': 'application/json' };
    const post = (route: string, payload: object) => built.app.inject({ method: 'POST', url: '/api/v1' + route, headers, payload: { commandId: randomUUID(), ...payload } });
    assert.equal((await post('/provider/test', {})).json().result.state, 'ready');
    const run = (await post('/saves', { label: 'Live-shaped', seed: 'live-rec', mode: 'live', variant: 'riverbank', policy: 'selective', cap: 2000, engine: 'settlement-v1',
      settlement: { ...scenarios[1].setup, years: 5, narrator: true } })).json().result as { id: string; settlement: { profile?: { version: string } } };
    let generation = 1, expected = 0;
    while (!built.simulation.status(run.id).complete) {
      const result = await built.simulation.step(run.id, randomUUID(), generation++, expected, false);
      assert.equal(result.blocked, false, result.reason);
      expected = result.revision;
    }
    const recording = exportSettlement(built.store, run.id, { requireComplete: true, summary: 'Five live-shaped years.' });
    const text = JSON.stringify(recording);
    assert.equal(text.includes(sentinel), false);
    assert.ok(text.includes('"source":"provider"'), 'provider results are recorded inputs');
    assert.ok((recording.run.settlement as { reasoning?: unknown }).reasoning, 'the live setup (hybrid reasoning) is carried');
    assert.equal(defaultProfileRef.version, '16');
    const fresh = new Store(':memory:');
    try {
      const imported = importSettlement(fresh, JSON.parse(text), { id: 'starter-live', mode: 'recorded' });
      assert.equal(imported.head, built.store.run(run.id)!.head);
      assert.equal(fresh.scene('starter-live', imported.head)!.hash, built.store.scene(run.id, imported.head)!.hash);
    } finally { fresh.close(); }
    // An unfinished run is refused unless --partial; a credential-shaped string is never written.
    const unfinished = (await post('/saves', { label: 'Unfinished', seed: 'u', mode: 'scripted', variant: 'riverbank', policy: 'selective', cap: 2000, engine: 'settlement-v1',
      settlement: { ...scenarios[0].setup, years: 5 } })).json().result as { id: string };
    assert.throws(() => exportSettlement(built.store, unfinished.id, { requireComplete: true }), /not reached its horizon/);
    assert.throws(() => exportSettlement(built.store, unfinished.id, { summary: 'leaked ' + sentinel }), /credential-shaped/);
    const directory = mkdtempSync(join(tmpdir(), 'civil-secret-'));
    try {
      assert.throws(() => writeRecording(join(directory, 'x.json'), { ...recording, curation: { title: sentinel } }), /credential-shaped/);
      assert.equal(existsSync(join(directory, 'x.json')), false);
      assert.deepEqual(readdirSync(directory), []);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  } finally { await built.app.close(); }
});
