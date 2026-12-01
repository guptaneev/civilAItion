import type { Run } from '../../packages/contracts/index.ts';
import type { ErasResponse, PeopleResponse } from '../../packages/contracts/settlement.ts';
import { initialize, read, settlementEras, settlementPeople, settlementPlaceViews } from './api.ts';
import type { PlacesView, Session } from './api.ts';
import { peakPopulation } from './milestones.ts';

// Data for the public pages (gallery and run page). Read routes only; the key and session handling stay in api.ts.

let session: Promise<Session> | null = null;
/** One session per page load, shared by the gallery, the run page and the studio. */
export function ensureSession() {
  session ??= initialize().catch(failure => { session = null; throw failure; });
  return session;
}
export async function listRuns() {
  await ensureSession();
  return (await read<{ saves: Run[] }>('/saves')).saves.filter(run => run.engine === 'settlement-v1');
}

/** Optional hand-written stories (`public/gallery.json`): `{ "stories": { "<run id or label>": "one line" }, "order": [ids] }`. */
export type Curation = { stories: Record<string, string>; titles: Record<string, string>; order: string[]; eras?: Record<string, Record<string, { title: string; summary: string }>> };
let curation: Promise<Curation> | null = null;
export function loadCuration(): Promise<Curation> {
  curation ??= fetch('/gallery.json').then(response => response.ok ? response.json() : {}).catch(() => ({}))
    .then((value: Partial<Curation>) => ({ stories: value.stories ?? {}, titles: value.titles ?? {}, order: value.order ?? [], eras: value.eras ?? {} }));
  return curation;
}

const terrainNames: Record<string, string> = { 'river-bend': 'River Bend' };
/** A run's display title: the curated title, else its label without a study prefix. */
export function runTitle(run: Pick<Run, 'id' | 'label'>, curated?: Curation) {
  const title = curated?.titles[run.id] ?? curated?.titles[run.label] ?? run.label.replace(/^study:\s*/i, '').replace(/^baseline\s+/i, '');
  return title.replace(/^./, initial => initial.toUpperCase());
}
export const placeName = (run: Pick<Run, 'settlement'>) => terrainNames[run.settlement?.terrain ?? ''] ?? (run.settlement?.terrain ? run.settlement.terrain.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase()) : 'The settlement');

export type RunFacts = { year: number; season: number; horizon: number; founders: number; households: number; living: number; peak: number; peakYear: number;
  generations: number; standing: number; ruins: number; kinds: { name: string; family: string; standing: number; invented: boolean }[]; births: number; deaths: number };
export function runFacts(run: Pick<Run, 'settlement'>, places: PlacesView, people: PeopleResponse): RunFacts {
  const year = places.year;
  const { peak, year: peakYear } = peakPopulation(people.people, year);
  const kinds = new Map<string, RunFacts['kinds'][number]>();
  for (const place of places.places) {
    if (place.neverStood || !place.kind) continue;
    const entry = kinds.get(place.kind.id) ?? { name: place.kind.name, family: place.kind.family, standing: 0, invented: !!place.kind.invented };
    if (place.status !== 'abandoned') entry.standing++;
    kinds.set(place.kind.id, entry);
  }
  return {
    year, season: places.season, horizon: run.settlement?.years ?? year,
    founders: run.settlement?.founders?.length ?? 0,
    households: people.households.filter(household => household.living > 0).length,
    living: people.people.filter(person => person.alive).length, peak, peakYear,
    generations: Math.max(1, ...people.people.map(person => person.generation)),
    standing: places.places.filter(place => !place.neverStood && place.status !== 'abandoned' && place.status !== 'planned').length,
    ruins: places.places.filter(place => !place.neverStood && place.status === 'abandoned').length,
    kinds: [...kinds.values()].sort((a, b) => b.standing - a.standing),
    births: people.people.filter(person => person.generation > 1).length,
    deaths: people.people.filter(person => person.died !== null).length,
  };
}
/** One line about the run, assembled from its records (used when no curated story is given). */
export function storyLine(facts: RunFacts) {
  const grew = facts.peak > facts.founders * 2 ? 'grew to ' + facts.peak + ' people' : 'held ' + facts.peak + ' people at most';
  const generations = facts.generations > 1 ? ' across ' + facts.generations + ' generations' : '';
  const built = facts.standing + ' buildings of ' + Math.max(1, facts.kinds.length) + (facts.kinds.length === 1 ? ' kind stand' : ' kinds stand');
  const ruined = facts.ruins ? ', ' + facts.ruins + ' fell to ruin' : '';
  return (facts.founders || 'Its') + ' founding households ' + grew + generations + ' in ' + facts.year + ' years; ' + built + ruined + '.';
}

export type RunSummary = { run: Run; title: string; place: string; story: string; curated: boolean; facts: RunFacts; places: PlacesView; people: PeopleResponse; eras: ErasResponse | null };
const summaries = new Map<string, Promise<RunSummary>>();
/** Everything a gallery card needs, loaded once per run head. */
export function runSummary(run: Run): Promise<RunSummary> {
  const key = run.id + '@' + run.head;
  let summary = summaries.get(key);
  if (!summary) {
    summary = Promise.all([settlementPlaceViews(run.id, { at: run.head }), settlementPeople(run.id, { at: run.head }), settlementEras(run.id, run.head).catch(() => null), loadCuration()])
      .then(([places, people, eras, curated]) => {
        const facts = runFacts(run, places, people);
        // The deployment's hand-written story (public/gallery.json) wins over the one-line summary recorded with the run.
        const story = curated.stories[run.id] || curated.stories[run.label] || (run as Run & { curation?: { summary?: string } }).curation?.summary;
        return { run, title: runTitle(run, curated), place: placeName(run), story: story ?? storyLine(facts), curated: !!story, facts, places, people, eras };
      });
    summary.catch(() => summaries.delete(key));
    summaries.set(key, summary);
  }
  return summary;
}
/** Gallery order: curated order first, then recorded (curated) runs, then by how much happened (people, then years). */
export function galleryOrder(runs: Run[], curated: Curation) {
  const rank = (run: Run) => { const at = curated.order.indexOf(run.id); return at < 0 ? 1e6 : at; };
  return [...runs].sort((a, b) => rank(a) - rank(b) || Number(b.mode === 'recorded') - Number(a.mode === 'recorded') || b.head - a.head);
}
