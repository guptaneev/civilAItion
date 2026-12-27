import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Store, StoreError } from '../store/index.ts';
import type { Run } from '../contracts/index.ts';
import { paths, readJson } from './files.ts';
import { scrub, machineIdentity } from './scrub.ts';
import type { Identity } from './scrub.ts';
import { benchCells, models, played } from './spec.ts';
import type { Cell } from './spec.ts';

// Bench pages, server side: which finished runs may be shown and how a year of one is read. Everything here only reads: a
// run's file is opened read-only, for one request, and closed again, and only a cell the state file calls `complete` is
// ever opened (a run being played now is never touched). A cell id is looked up in the spec's own list, never used as a path.

export const benchDirectory = () => join(process.cwd(), '.data', 'bench');
/** Where the leaderboard files are; `CIVIL_BENCH_SITE` points the pages at another directory (to look at a draft). */
export const benchSiteDirectory = () => process.env.CIVIL_BENCH_SITE || join(process.cwd(), '.data', 'bench-site');

/** What the pages know about a finished run. No path, no run id: the id of a cell is its only name. */
export type CellInfo = { id: string; group: string; scenario: string; seed: number; blocks: string[];
  /** Model names as the spec calls them (haiku, sonnet, opus, fable), one per founding line, in order. */
  agents: string[]; strategies: string[]; years: number; endYear: number };
export type Frame = { cell: string; year: number; requested: number; ended: boolean; endYear: number; places: unknown; people: unknown; zones: unknown };

const nameOf = new Map(Object.entries(models).map(([name, id]) => [id, name]));
const groupOf = (cell: Cell) => cell.id.slice(0, cell.id.length - ('-' + cell.scenario + '-' + cell.seed).length);

type State = { cells?: Record<string, { status?: string }> };
type Progress = { run?: string; year?: number; status?: string };

/** The cells of the spec by id: the only ids that are ever accepted. */
export function knownCells() { return new Map(benchCells().map(cell => [cell.id, cell])); }

/** The finished runs on disk: complete in the state file, with a run file and a progress file that names the run. */
export function finishedCells(directory = benchDirectory()): CellInfo[] {
  const state = readJson<State>(paths(directory).state);
  if (!state?.cells) return [];
  const found: CellInfo[] = [];
  for (const cell of benchCells()) {
    if (state.cells[cell.id]?.status !== 'complete') continue;
    const files = paths(directory).run(cell.id);
    if (!existsSync(files.database)) continue;
    const progress = readJson<Progress>(files.progress);
    if (!progress?.run || progress.status !== 'complete') continue;
    found.push({ id: cell.id, group: groupOf(cell), scenario: cell.scenario, seed: cell.seed, blocks: cell.blocks,
      agents: cell.agents.map(agent => nameOf.get(agent.model) ?? 'unknown'), strategies: cell.agents.map(agent => agent.strategy),
      years: cell.years, endYear: typeof progress.year === 'number' ? progress.year : played(cell) });
  }
  return found;
}

/** Two runs of the same founding world: the same scenario and the same seed (a world is one scenario with one seed). */
export const sameWorld = (a: Pick<CellInfo, 'id' | 'scenario' | 'seed'>, b: Pick<CellInfo, 'id' | 'scenario' | 'seed'>) => a.id !== b.id && a.scenario === b.scenario && a.seed === b.seed;
/** The runs a picker may offer next to `of`: finished, of the same world, and not itself. */
export const partnersOf = (of: CellInfo, cells: CellInfo[]) => cells.filter(cell => sameWorld(of, cell));

/** Reads a scrubbed year of one finished run. `read` is the runner's own reads (places and people at a year). */
export type Reader = { places: (run: Run, at?: number, year?: number) => { year: number }; people: (run: Run, at?: number, year?: number) => { people: { name: string }[]; households: { name: string }[] } };

/** Everything that leaves goes through the scrub; residents' own names are kept, whatever the machine's user is called. */
export function clean<T>(value: T, keep: string[] = [], identity: Identity = machineIdentity()): T { return scrub(value, { ...identity, keep: [...identity.keep ?? [], ...keep] }).value; }

export function readFrame(directory: string, id: string, requested: number | null, runnerFor: (store: Store) => Reader, identity?: Identity): Frame {
  const info = finishedCells(directory).find(cell => cell.id === id);
  if (!info) throw new StoreError('missing_cell', 'That run is not finished, or not part of the bench.');
  const progress = readJson<Progress>(paths(directory).run(id).progress)!;
  const store = new Store(paths(directory).run(id).database, { readOnly: true });
  try {
    const run = store.run(progress.run!);
    if (!run) throw new StoreError('missing_run', 'That run has no record.');
    const runner = runnerFor(store), wanted = requested ?? info.endYear;
    // After the end of a shorter run the last scene stays: the page says so rather than showing a frozen map as if it moved.
    const ended = wanted > info.endYear, year = ended ? undefined : wanted;
    const places = runner.places(run, undefined, year), people = runner.people(run, undefined, year);
    const zones = store.scene(run.id, run.head)?.state.settlement?.zones ?? {};
    return { cell: id, year: places.year, requested: wanted, ended, endYear: info.endYear, ...clean({ places, people, zones }, [...people.people.map(person => person.name), ...people.households.map(household => household.name)], identity) };
  } finally { store.close(); }
}
