import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Store, StoreError } from '../store/index.ts';
import { benchDirectory, benchSiteDirectory, clean, finishedCells, partnersOf, readFrame, sameWorld } from './compare.ts';
import type { Reader } from './compare.ts';
import type { Identity } from './scrub.ts';

// The bench pages' routes. Read-only and local: `buildServer` registers them only when asked (CIVIL_BENCH=1) and never in
// the public mode. The cell is checked against the spec's list before anything else; no request value reaches a path.

export type BenchRoutes = { directory?: string; site?: string; runnerFor: (store: Store) => Reader; identity?: Identity };

const year = z.string().regex(/^\d{1,3}$/);
const cellId = z.string().regex(/^[a-z0-9-]{1,90}$/);

export function registerBenchRoutes(app: FastifyInstance, api: string, options: BenchRoutes) {
  const directory = options.directory ?? benchDirectory(), site = options.site ?? benchSiteDirectory();
  const prefix = api + '/bench';
  const known = (id: string) => { const info = finishedCells(directory).find(cell => cell.id === id); if (!info) throw new StoreError('missing_cell', 'That run is not finished, or not part of the bench.'); return info; };
  app.get(prefix + '/status', async () => ({ enabled: true }));
  app.get(prefix + '/cells', async () => ({ cells: finishedCells(directory) }));
  // The two runs of a pair, checked together: a pair of different worlds is refused here as well as in the picker.
  app.get(prefix + '/pair', async request => {
    const { a, b } = z.object({ a: cellId, b: cellId }).parse(request.query);
    const first = known(a), second = known(b);
    if (!sameWorld(first, second)) throw new StoreError('not_same_world', 'These two runs did not start from the same world.');
    return { a: first, b: second, partners: partnersOf(first, finishedCells(directory)) };
  });
  app.get(prefix + '/cells/:cell/frame', async request => {
    const { cell } = z.object({ cell: cellId }).parse(request.params);
    const { year: wanted } = z.object({ year: year.optional() }).parse(request.query);
    return readFrame(directory, cell, wanted === undefined ? null : Number(wanted), options.runnerFor, options.identity);
  });
  // The leaderboard file the other tools wrote, passed through the scrub; absent until it is built.
  app.get(prefix + '/leaderboard', async () => {
    const file = join(site, 'leaderboard.json');
    if (!existsSync(file)) throw new StoreError('missing_leaderboard', 'The leaderboard has not been built yet.');
    return clean(JSON.parse(readFileSync(file, 'utf8')) as unknown, [], options.identity);
  });
}
