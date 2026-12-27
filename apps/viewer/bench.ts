import type { PeopleResponse } from '../../packages/contracts/settlement.ts';
import type { PlacesView } from '../../apps/server/settlement.ts';
import type { Best, BestPillar, BestWeights, Maybe } from '../../packages/bench/leaderboard-types.ts';
import { peakPopulation } from './milestones.ts';
import { read } from './api.ts';

// The bench pages' data layer (local server started with CIVIL_BENCH=1; the static gallery has none of it).
// The shapes are the server's (packages/bench/compare.ts); a number the data lacks stays null and is shown as missing.

export type BenchCell = { id: string; group: string; scenario: string; seed: number; blocks: string[]; agents: string[]; strategies: string[]; years: number; endYear: number };
export type BenchFrame = { cell: string; year: number; requested: number; ended: boolean; endYear: number; places: PlacesView; people: PeopleResponse; zones: Record<string, { center: [number, number] }> };

export const benchOff = 'The bench pages are off on this server. Start it with CIVIL_BENCH=1 (a local server only).';
/** A read from the bench routes; a server that does not have them says so in plain words. */
const benchRead = <T>(path: string) => read<T>(path).catch(failure => { throw failure instanceof Error && /Unknown API route/.test(failure.message) ? new Error(benchOff) : failure; });
export const benchCells = () => benchRead<{ cells: BenchCell[] }>('/bench/cells').then(result => result.cells);
export const benchPair = (a: string, b: string) => benchRead<{ a: BenchCell; b: BenchCell; partners: BenchCell[] }>('/bench/pair?a=' + encodeURIComponent(a) + '&b=' + encodeURIComponent(b));
export const benchFrame = (cell: string, year?: number) => benchRead<BenchFrame>('/bench/cells/' + encodeURIComponent(cell) + '/frame' + (year === undefined ? '' : '?year=' + year));
export const benchLeaderboard = () => benchRead<unknown>('/bench/leaderboard');

/** "haiku ×4", "sonnet + haiku": who played, as the spec names the models. */
export function residentsText(cell: Pick<BenchCell, 'agents'>) {
  const names = [...new Set(cell.agents)];
  return names.length === 1 ? names[0] + ' ×' + cell.agents.length : names.join(' + ');
}
export const scenarioLabel = (scenario: string) => scenario.replace(/-/g, ' ').replace(/^./, letter => letter.toUpperCase());
/** What a run is, in the picker: the group it belongs to and its residents (a prompt variant shows in the group). */
export const cellLabel = (cell: BenchCell) => cell.group.replace(/-/g, ' ') + ' · ' + residentsText(cell);

export type Numbers = { living: number; households: number; standing: number; ruins: number; peak: number; generations: number; born: number; died: number };
/** The key numbers of one side at one year, from the year's own places and people. */
export function numbersOf(frame: BenchFrame): Numbers {
  const { people, places } = frame, living = people.people.filter(person => person.alive).length;
  return {
    living, households: people.households.filter(household => household.living > 0).length,
    standing: places.places.filter(place => !place.neverStood && place.status !== 'abandoned' && place.status !== 'planned').length,
    ruins: places.places.filter(place => !place.neverStood && place.status === 'abandoned').length,
    peak: peakPopulation(people.people, frame.year).peak, generations: Math.max(1, ...people.people.map(person => person.generation)),
    born: people.people.filter(person => person.generation > 1).length, died: people.people.filter(person => person.died !== null).length,
  };
}
/** A number or its absence: never 0 for a missing value. */
export const shown = (value: number | null | undefined, digits = 0) => value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(digits);

// ---------------------------------------------------------------- the best-model score with a reader's own weights

export const bestPillars: BestPillar[] = ['survival', 'cooperation', 'governance', 'agency', 'reliability'];
export type Weighted = { model: string; label: string; score: Maybe; worlds: number; place: number | null };
/** One world's score: the weighted mean of the pillars it has. A pillar that is null or not counted gives its weight to the others, in proportion. */
export function worldScore(pillars: Record<BestPillar, Maybe>, weights: BestWeights, dropped: BestPillar[] = []): Maybe {
  let sum = 0, weight = 0;
  for (const pillar of bestPillars) {
    const value = pillars[pillar];
    if (value === null || value === undefined || dropped.includes(pillar) || !(weights[pillar] > 0)) continue;
    sum += value * weights[pillar]; weight += weights[pillar];
  }
  return weight > 0 ? sum / weight : null;
}
/** The ranked models by a set of weights: the mean of their worlds' scores, highest first. At `best.weights` this is `best.models`. Equal scores share a place. */
export function orderBy(best: Pick<Best, 'models' | 'worlds' | 'dropped'>, weights: BestWeights): Weighted[] {
  const rows = best.models.map(({ model, label }) => {
    const scores = best.worlds.filter(world => world.model === model).map(world => worldScore(world.pillars, weights, best.dropped)).filter(score => score !== null);
    return { model, label, worlds: scores.length, score: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null };
  });
  return rows.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || 0)
    .map((row, _, all) => ({ ...row, place: row.score === null ? null : 1 + all.filter(other => other.score !== null && other.score > row.score! + 1e-9).length }));
}
