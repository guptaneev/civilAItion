// The static gallery's data layer (a build with VITE_STATIC=1, deployed as plain files, e.g. on Vercel): the read
// routes the gallery and run pages use, answered from the JSON files `npm run build:static` precomputes under /data/
// (apps/server/static-site.ts describes the layout). Nothing here talks to a server; anything that would need one
// (starting a run, forking, keys, live runs, the studio) fails with `needsFullApp`.

export const needsFullApp = 'Generating your own settlement needs the full app: run it locally with your own OpenAI key.';
const root = '/data/';
const files = new Map<string, Promise<unknown>>();
function file<T>(path: string): Promise<T> {
  let found = files.get(path);
  if (!found) {
    found = fetch(root + path).then(async response => {
      if (!response.ok) throw new Error(response.status === 404 ? 'This record is not part of the published gallery.' : 'The gallery data could not load.');
      return response.json();
    });
    found.catch(() => files.delete(path));
    files.set(path, found);
  }
  return found as Promise<T>;
}
const fileName = (record: string) => encodeURIComponent(record.replaceAll(':', '~'));

type Head = { places: { revision: number; year: number }; people: unknown; eras: unknown; index: unknown; beats: unknown; codex: unknown; years: Record<string, number> };
type MomentsFile = { revision: number; moments: Record<string, unknown>; records: Record<string, string[]>; synthetic: Record<string, unknown> };
type PlaceFile = { details: object[]; at: Record<string, number> };

/** The year a scene query resolves to: null for the head scene, else an earlier year with its own file. */
async function scene(run: string, query: URLSearchParams): Promise<{ head: Head; year: number | null }> {
  const head = await file<Head>('runs/' + run + '/head.json');
  const at = query.get('at'), year = query.get('year');
  if (year !== null) {
    const value = Number(year);
    // As the server answers: the last scene at or before the year, which is the head from the head year on.
    return { head, year: value >= head.places.year ? null : value };
  }
  if (at === null || Number(at) === head.places.revision) return { head, year: null };
  const match = Object.entries(head.years).find(([, revision]) => revision === Number(at));
  if (!match) throw new Error('That scene is not part of the published gallery.');
  return { head, year: Number(match[0]) };
}

/** GET `path` (as api.ts would send it to /api/v1) from the static files. */
export async function staticRead<T>(path: string): Promise<T> {
  const [route, search = ''] = path.split('?');
  const query = new URLSearchParams(search);
  const parts = route.split('/').filter(Boolean).map(part => decodeURIComponent(part));
  if (route === '/session') return { token: 'static', demo: null, fixtures: false, public: true, static: true, societyVersion: 'v3' } as T;
  if (route === '/saves') return file<T>('saves.json');
  if (route === '/settlement/laws') return file<T>('laws.json');
  if (parts[0] === 'saves' && parts[1] && /^[a-z0-9-]{1,90}$/.test(parts[1])) {
    const run = parts[1], rest = parts.slice(2).join('/');
    if (rest === 'places' || rest === 'people') {
      const { head, year } = await scene(run, query);
      if (year === null) return head[rest] as T;
      return (await file<Record<'places' | 'people', T>>('runs/' + run + '/years/' + year + '.json'))[rest];
    }
    if (rest === 'codex') {
      const { head, year } = await scene(run, query);
      return (year === null ? head.codex : await file('runs/' + run + '/codex/' + year + '.json')) as T;
    }
    if (rest === 'eras' || rest === 'beats' || rest === 'moments/index') {
      const { head, year } = await scene(run, query);
      if (year !== null) throw new Error('That scene is not part of the published gallery.');
      return head[rest === 'moments/index' ? 'index' : rest] as T;
    }
    if (rest === 'moments' && query.get('record')) {
      const record = query.get('record')!;
      if (!/^[a-zA-Z0-9_:-]{1,90}$/.test(record)) throw new Error('The input did not match the command contract.');
      const bundle = await file<MomentsFile>('runs/' + run + '/moments.json');
      const moments = bundle.records[record]?.map(id => bundle.moments[id]) ?? (bundle.synthetic[record] ? [bundle.synthetic[record]] : []);
      return { revision: bundle.revision, year: null, record, moments } as T;
    }
    if (parts[2] === 'places' && parts[3] && parts.length === 4) {
      const { head } = await scene(run, new URLSearchParams());
      const at = query.get('at') === null ? head.places.revision : Number(query.get('at'));
      const place = await file<PlaceFile>('runs/' + run + '/places/' + fileName(parts[3]) + '.json');
      const index = place.at[at];
      if (index === undefined) throw new Error('This place does not exist at that scene.');
      return { revision: at, ...place.details[index] } as T;
    }
    if (parts[2] === 'threads' && parts[3] && parts.length === 4) return file<T>('runs/' + run + '/threads/' + fileName(parts[3]) + '.json');
  }
  throw new Error(needsFullApp);
}
