// The static gallery (`npm run build:static`, what vercel.json runs): every read the public viewer makes for the curated
// recordings, precomputed as JSON files next to a viewer built with VITE_STATIC=1 (apps/viewer/static-data.ts reads them).
//
//   node apps/server/static-site.ts [outDir]     (default apps/viewer/dist; run after the Vite build, which empties it)
//   node apps/server/static-site.ts [outDir] --pack     works the data out again and keeps it packed (static-pack.ts); a
//                                       build unpacks that instead, as long as nothing it was made from has changed
//
// It starts the server in-process in public mode (no server key, no visitor key, no model call) on a throwaway
// database, imports packages/scenarios/recordings/*.json.gz, and writes under <outDir>/data/:
//
//   saves.json                          GET /saves (the curated runs only)
//   laws.json                           GET /settlement/laws (the run page's developer details)
//   runs/<id>/head.json                 places, people, eras, moments/index, beats and codex at the head scene, plus
//                                       `years`: the scene each earlier year resolves to (GET ...?year=Y)
//   runs/<id>/years/<Y>.json            places and people for ?year=Y (every year before the head year)
//   runs/<id>/codex/<Y>.json            codex for ?year=Y
//   runs/<id>/moments.json              GET /moments?record=R for every record a moment touches, plus the synthetic
//                                       moments of codex kinds, rules and beats (each moment stored once, by id)
//   runs/<id>/places/<place>.json       GET /places/<place>?at=<scene> for every year's scene and the head, deduplicated
//   runs/<id>/threads/<thread>.json     GET /threads/<thread> (at the head) for every thread a place detail names
//
// Record ids keep their characters except ':' which becomes '~' in file names (ids never contain '~').
// Bulk reads (moments, place details, threads) use the same functions as the routes, in one pass over the scenes;
// a sample of each is checked against the HTTP route so the files cannot drift from what the server would answer.
import { deepStrictEqual } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { Run, World, WorldEvent } from '../../packages/contracts/index.ts';
import { placeHistory, placesAt, threadTranscript } from '../../packages/sim/settlement-history.ts';
import { buildMoment, momentEvents, momentTouches } from '../../packages/sim/settlement-read.ts';
import type { MomentView } from '../../packages/sim/settlement-read.ts';
import { beatsAt, syntheticMoment } from '../../packages/sim/settlement-beats-read.ts';
import { describeMoment } from './settlement.ts';
import { unpack, walk, writePack } from './static-pack.ts';

/** A key-shaped string (an OpenAI secret key); the build fails if one is anywhere in the output. */
export const keyShape = /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/;
/** A record id as the routes accept it (apps/server/index.ts recordParams). */
const recordId = /^[a-zA-Z0-9_:-]{1,90}$/;
export const fileName = (record: string) => record.replaceAll(':', '~');

const origin = 'http://static.build';
export async function buildStaticData(outDir: string, options: { recordings?: string; log?: (line: string) => void } = {}) {
  const log = options.log ?? (line => console.log(line));
  // No key may be in reach of the build: public mode refuses a server key anyway, and nothing here calls a model.
  for (const name of Object.keys(process.env)) if (/^OPENAI_/i.test(name)) delete process.env[name];
  const { buildServer } = await import('./index.ts');
  const { recordingsDirectory } = await import('./simulation.ts');
  const scratch = mkdtempSync(join(tmpdir(), 'civil-static-'));
  const data = join(outDir, 'data');
  rmSync(data, { recursive: true, force: true });
  const started = Date.now();
  log('Importing the curated recordings (replaying every scene; this takes a few minutes)…');
  const server = buildServer({ database: join(scratch, 'static.sqlite'), public: { origin, recordings: options.recordings ?? recordingsDirectory } });
  try {
    const get = async <T>(url: string): Promise<T> => {
      const response = await server.app.inject({ method: 'GET', url: '/api/v1' + url, headers: { host: new URL(origin).host } });
      if (response.statusCode !== 200) throw new Error('GET ' + url + ' answered ' + response.statusCode + ': ' + response.body.slice(0, 200));
      return JSON.parse(response.body) as T;
    };
    const write = (path: string, value: unknown) => {
      const file = join(data, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(value));
    };
    const saves = (await get<{ saves: Run[] }>('/saves')).saves.filter(run => run.mode === 'recorded' && run.engine === 'settlement-v1');
    if (!saves.length) throw new Error('No curated recording imported: nothing to publish.');
    log('Imported ' + saves.map(run => run.id).join(', ') + ' in ' + Math.round((Date.now() - started) / 1000) + 's.');
    write('saves.json', { saves });
    write('laws.json', await get('/settlement/laws'));

    for (const run of saves) {
      const runStarted = Date.now();
      const base = '/saves/' + encodeURIComponent(run.id);
      const at = '?at=' + run.head;
      const head = {
        places: await get<{ year: number; revision: number; places: { id: string }[] }>(base + '/places' + at),
        people: await get(base + '/people' + at), eras: await get(base + '/eras' + at), index: await get(base + '/moments/index' + at),
        beats: await get(base + '/beats' + at), codex: await get(base + '/codex' + at), years: {} as Record<number, number>,
      };
      // Every year before the head year, as the run page asks for it (?year=Y); the head year is the head scene.
      const yearScenes = new Map<number, string[]>([[run.head, head.places.places.map(place => place.id)]]);
      for (let year = 0; year < head.places.year; year++) {
        const places = await get<{ revision: number; places: { id: string }[] }>(base + '/places?year=' + year);
        const people = await get(base + '/people?year=' + year);
        head.years[year] = places.revision;
        yearScenes.set(places.revision, places.places.map(place => place.id));
        write('runs/' + run.id + '/years/' + year + '.json', { places, people });
        write('runs/' + run.id + '/codex/' + year + '.json', await get(base + '/codex?year=' + year));
      }
      write('runs/' + run.id + '/head.json', head);

      // One pass over the scenes: every moment (as GET /moments?record= builds it) and every place's detail at the scenes
      // the run page shows. Consecutive states share structure, so each is used before the next is read.
      const store = server.store;
      const events: WorldEvent[] = store.events(run.id, run.head);
      const picked = momentEvents(events);
      const byScene = new Map<number, WorldEvent[]>();
      for (const event of picked) byScene.set(event.scene, [...(byScene.get(event.scene) ?? []), event]);
      const moments: Record<string, MomentView> = {};
      const idOf = new Map<WorldEvent, string>();
      const details = new Map<string, { details: string[]; at: Record<number, number> }>();
      let before: World | null = null, headState: World | null = null;
      for (const scene of store.scenes(run.id, run.first, run.head, { changes: false })) {
        for (const event of byScene.get(scene.number) ?? []) {
          const moment = describeMoment(scene.state, buildMoment(event, events, scene.number - 1 < run.first ? null : before, scene.state));
          if (moments[moment.id]) throw new Error('Two moments share the id ' + moment.id + ' in ' + run.id + '.');
          moments[moment.id] = moment;
          idOf.set(event, moment.id);
        }
        const ids = yearScenes.get(scene.number);
        for (const id of ids ?? []) {
          const detail = placeHistory(scene.state, id);
          if (!detail) continue;
          const entry = details.get(id) ?? { details: [], at: {} };
          const text = JSON.stringify(detail);
          let found = entry.details.indexOf(text);
          if (found < 0) found = entry.details.push(text) - 1;
          entry.at[scene.number] = found;
          details.set(id, entry);
        }
        before = scene.state;
        if (scene.number === run.head) headState = scene.state;
      }
      if (!headState) throw new Error('The head scene of ' + run.id + ' was not read.');
      const records: Record<string, string[]> = {};
      for (const event of picked) {
        const touched = new Set([event.moment!.record, event.subject, event.person, ...(event.links ?? []), ...(event.moment!.people ?? []).map(person => person.id)]
          .filter((value): value is string => typeof value === 'string' && recordId.test(value)));
        for (const record of touched) if (momentTouches(event, record)) (records[record] ??= []).push(idOf.get(event)!);
      }
      if (idOf.size !== picked.length) throw new Error('Not every moment of ' + run.id + ' was built.');
      const synthetic: Record<string, MomentView> = {};
      const beats = beatsAt(headState, events);
      for (const record of [...Object.keys(headState.codexKinds ?? {}), ...Object.keys(headState.settlementRules ?? {}), ...beats.map(beat => beat.id)]) {
        // The route accepts only these characters (a beat id with a comma answers 400), so such records get no file either.
        if (records[record] || !recordId.test(record)) continue;
        const made = syntheticMoment(headState, record, run.head, events);
        if (made) synthetic[record] = made;
      }
      write('runs/' + run.id + '/moments.json', { revision: run.head, moments, records, synthetic });

      const threads = new Set<string>();
      for (const [id, entry] of details) {
        const parsed = entry.details.map(text => JSON.parse(text) as { threads?: { id: string }[] });
        for (const detail of parsed) for (const thread of detail.threads ?? []) threads.add(thread.id);
        write('runs/' + run.id + '/places/' + fileName(id) + '.json', { details: parsed, at: entry.at });
      }
      let threadCount = 0;
      for (const id of threads) {
        const detail = threadTranscript(headState, id, events);
        if (!detail) continue;
        write('runs/' + run.id + '/threads/' + fileName(id) + '.json', { revision: run.head, ...detail });
        threadCount++;
      }

      // The bulk files answer exactly as the routes do: a sample of each, compared with the server's own answer.
      const sample = <T>(list: T[], count: number) => list.filter((_, n) => n % Math.max(1, Math.floor(list.length / count)) === 0).slice(0, count);
      const check = (label: string, actual: unknown, expected: unknown) => {
        try { deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected); }
        catch { throw new Error('The static ' + label + ' differs from the server\'s answer.'); }
      };
      for (const record of [...sample(Object.keys(records), 8), ...sample(Object.keys(synthetic), 4)]) {
        const expected = await get<{ moments: MomentView[] }>(base + '/moments?record=' + encodeURIComponent(record));
        const list = records[record] ? records[record].map(id => moments[id]) : [synthetic[record]];
        check('moments for ' + record + ' in ' + run.id, { revision: run.head, year: null, record, moments: list }, expected);
      }
      for (const [id, entry] of sample([...details.entries()], 6)) {
        for (const scene of sample(Object.keys(entry.at).map(Number), 3)) {
          const expected = await get(base + '/places/' + encodeURIComponent(id) + '?at=' + scene);
          check('place ' + id + ' at ' + scene + ' in ' + run.id, { revision: scene, ...JSON.parse(entry.details[entry.at[scene]]) }, expected);
        }
      }
      for (const id of sample([...threads], 4)) {
        check('thread ' + id + ' in ' + run.id, { revision: run.head, ...threadTranscript(headState, id, events) }, await get(base + '/threads/' + encodeURIComponent(id)));
      }
      log(run.id + ': ' + head.places.year + ' years, ' + Object.keys(moments).length + ' moments (' + Object.keys(records).length + ' records, ' +
        Object.keys(synthetic).length + ' synthetic), ' + details.size + ' places, ' + threadCount + ' threads, ' + Math.round((Date.now() - runStarted) / 1000) + 's.');
    }
  } finally {
    await server.app.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  log('Static data written to ' + relative(process.cwd(), data) + ' in ' + Math.round((Date.now() - started) / 1000) + 's.');
  return finish(outDir, log);
}
/** Every build ends here, unpacked or worked out: its size, and no key-shaped string anywhere in it. */
function finish(outDir: string, log: (line: string) => void = line => console.log(line)) {
  const report = sizeReport(outDir);
  const leaked = findKeyShapes(outDir);
  if (leaked.length) throw new Error('Key-shaped strings in the static build: ' + leaked.join(', '));
  log('Output: ' + report.files + ' files, ' + mb(report.bytes) + ' (' + mb(report.gzip) + ' gzipped); data ' + mb(report.dataBytes) + ' (' + mb(report.dataGzip) + ' gzipped). No key-shaped strings.');
  return report;
}

const mb = (bytes: number) => (bytes / 1e6).toFixed(1) + ' MB';
/** Files, bytes and gzipped bytes of a build directory (and of its data/ folder). */
export function sizeReport(outDir: string) {
  let bytes = 0, gzip = 0, dataBytes = 0, dataGzip = 0;
  const files = walk(outDir);
  for (const file of files) {
    const body = readFileSync(file);
    const packed = gzipSync(body).length;
    bytes += body.length; gzip += packed;
    if (relative(outDir, file).startsWith('data')) { dataBytes += body.length; dataGzip += packed; }
  }
  return { files: files.length, bytes, gzip, dataBytes, dataGzip };
}
/** Files under `outDir` that contain a key-shaped string (relative paths). */
export function findKeyShapes(outDir: string) {
  return walk(outDir).filter(file => keyShape.test(readFileSync(file, 'latin1'))).map(file => relative(outDir, file));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = resolve(process.argv.slice(2).find(value => !value.startsWith('--')) ?? fileURLToPath(new URL('../viewer/dist/', import.meta.url)));
  try { statSync(join(outDir, 'index.html')); }
  catch { console.error('No viewer build in ' + outDir + ': run VITE_STATIC=1 vite build --config apps/viewer/vite.config.ts first (npm run build:static does both).'); process.exit(1); }
  const again = process.argv.includes('--pack');
  try {
    if (!again && unpack(join(outDir, 'data'))) { console.log('Static data unpacked: the recordings and the code that reads them are as they were when it was packed.'); finish(outDir); }
    else {
      if (!again) console.log('The packed data is missing or older than its inputs, so it is worked out again. `npm run pack:static` makes builds fast again.');
      await buildStaticData(outDir);
      if (again) { const pack = writePack(join(outDir, 'data')); console.log('Packed ' + pack.files + ' files, ' + mb(pack.bytes) + '.'); }
    }
  }
  catch (failure) { console.error(failure instanceof Error ? failure.message : String(failure)); process.exit(1); }
}
