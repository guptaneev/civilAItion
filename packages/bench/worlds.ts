import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildServer } from '../../apps/server/index.ts';
import { requestLimits } from '../contracts/index.ts';
import type { World } from '../contracts/index.ts';
import { settlementSetupSchema } from '../contracts/settlement.ts';
import type { SettlementSetup } from '../contracts/settlement.ts';
import { digest } from '../scenarios/index.ts';
import { scenarioById } from '../scenarios/settlement-scenarios.ts';
import { initialSettlement } from '../sim/settlement.ts';
import { benchProfile, haikuReferee, runSeed, scenarioOrder, seeds } from './spec.ts';
import type { Cell, Founding, Route } from './spec.ts';
import { spentIn, writeJson } from './files.ts';

// Frozen founding worlds. The world model writes a run's land, camp, stocks and techniques, so the same seed does not give
// the same start twice. The bench founds each scenario and seed once, saves it here, and every cell starts from the file.

export const worldsDirectory = fileURLToPath(new URL('../scenarios/worlds/', import.meta.url));
export type FrozenWorld = {
  scenario: string; seed: number; runSeed: string; terrain: string; terrainSpec: NonNullable<SettlementSetup['terrainSpec']>; profile: NonNullable<SettlementSetup['profile']>;
  referee: { model: string; route: Route }; date: string;
  /** Of the year-0 state: whole, and with the founders' values and temperament left out (for cells that change only those). */
  digest: string; maskedDigest: string;
};

/**
 * The digest of a run's starting state: people, households, places, codex, economy, seats, zones and rules. Left out is
 * what a cell may set for itself (years, hazard, and the allowances that follow from them).
 */
export function worldDigest(world: World, maskFounders = false): string {
  const s = world.settlement!;
  const people = maskFounders ? Object.fromEntries(Object.entries(world.people ?? {}).map(([id, person]) => [id, person.seat ? { ...person, values: null, temperament: null } : person])) : world.people;
  return digest({ seed: world.seed, engine: world.engine, people, households: world.households, places: world.places, rules: world.settlementRules, resources: world.codexResources, kinds: world.codexKinds,
    techniques: world.codexTechniques, revisions: world.codexRevisions, zones: s.zones, seats: s.seats, economy: s.economy, profile: s.profile, versions: s.versions });
}
/** Why a starting state is not the frozen world's, or null. Only a cell that patches founders may use the masked digest. */
export function mismatch(frozen: FrozenWorld, world: World, cell: Pick<Cell, 'founders'>): string | null {
  const actual = worldDigest(world, !!cell.founders), expected = cell.founders ? frozen.maskedDigest : frozen.digest;
  return actual === expected ? null : 'Scene 0 does not match the frozen world ' + worldName(frozen) + ' (expected ' + expected.slice(0, 12) + ', got ' + actual.slice(0, 12) + ').';
}
export const worldName = (place: { scenario: string; seed: number }) => place.scenario + '-' + place.seed;
export const worldFile = (place: { scenario: string; seed: number }, directory = worldsDirectory) => join(directory, worldName(place) + '.json');

export function loadWorld(place: { scenario: string; seed: number }, directory = worldsDirectory): FrozenWorld {
  const file = worldFile(place, directory);
  if (!existsSync(file)) throw new Error('No frozen world ' + worldName(place) + '. Run `node packages/bench/cli.ts worlds` first.');
  const world = JSON.parse(readFileSync(file, 'utf8')) as FrozenWorld;
  if (world.scenario !== place.scenario || world.seed !== place.seed || world.runSeed !== runSeed(place.seed) || !world.terrainSpec || !world.profile || !world.digest || !world.maskedDigest) throw new Error('The frozen world file ' + file + ' is not a world for ' + worldName(place) + '.');
  return world;
}
/** Freezes a founded setup: the state is built exactly as a run would build it. */
export function freeze(place: { scenario: string; seed: number }, setup: SettlementSetup, referee: FrozenWorld['referee'], date: string): FrozenWorld {
  if (!setup.terrainSpec || !setup.terrain) throw new Error('A world without a founding from the world model cannot be frozen.');
  const profile = setup.profile ?? benchProfile;
  // What a file can hold: parsed by the setup's own schema, as a run's setup is.
  const { terrainSpec } = settlementSetupSchema.parse(JSON.parse(JSON.stringify(setup)));
  const state = initialSettlement(runSeed(place.seed), { ...setup, terrainSpec, profile });
  return { scenario: place.scenario, seed: place.seed, runSeed: runSeed(place.seed), terrain: setup.terrain, terrainSpec: terrainSpec!, profile, referee, date, digest: worldDigest(state), maskedDigest: worldDigest(state, true) };
}

export type FoundOptions = { directory?: string; force?: boolean; server: Omit<NonNullable<Parameters<typeof buildServer>[0]>, 'database'>; log?: (line: string) => void; tries?: number;
  places?: { scenario: string; seed: number }[]; now?: () => number; waitMs?: number;
  /** Told the API microdollars the founding cost, however it ended, so they count against the bench's dollars. */
  spent?: (cost: number) => void };
/** Founds every missing world. A founding that fell back to the preset's own numbers is an error and is asked again, never saved. */
export async function foundWorlds(options: FoundOptions) {
  const directory = options.directory ?? worldsDirectory, log = options.log ?? (() => {});
  const places = options.places ?? seeds.flatMap(seed => scenarioOrder.map(scenario => ({ scenario, seed })));
  const missing = places.filter(place => options.force || !existsSync(worldFile(place, directory)));
  for (const place of places) if (!missing.includes(place)) log(worldName(place) + ': kept (already frozen)');
  const failed: string[] = [];
  if (!missing.length) return { founded: [] as string[], failed };
  mkdirSync(directory, { recursive: true });
  const built = buildServer({ port: 0, ...options.server, database: ':memory:' });
  const founded: string[] = [];
  try {
    // Each API call holds its worst case until it is answered; the default $5 allowance is for a visitor's first run.
    built.store.nextBudget(requestLimits.maxInstallation, requestLimits.maxSpend);
    await built.provider.connect(null, false, randomUUID());
    if ((await built.provider.test(randomUUID())).state !== 'ready') throw new Error('The referee is not ready: ' + built.provider.status().detail);
    for (const place of missing) {
      const setup: SettlementSetup = { ...scenarioById(place.scenario)!.setup, profile: benchProfile, models: { world: haikuReferee.model }, refereeRoute: haikuReferee.route };
      let problems: string[] = [];
      for (let attempt = 0; attempt < (options.tries ?? 4); attempt++) {
        if (attempt) await new Promise(done => setTimeout(done, (options.waitMs ?? 5_000) * attempt));
        const result = await built.simulation.settlement.found(setup);
        problems = result.problems.length ? result.problems : result.setup.terrainSpec ? [] : ['The founding returned no terrain.'];
        if (problems.length) { log(worldName(place) + ': founding failed, asking again: ' + problems.join('; ')); continue; }
        writeJson(worldFile(place, directory), freeze(place, result.setup, haikuReferee, new Date((options.now ?? Date.now)()).toISOString()));
        founded.push(worldName(place)); log(worldName(place) + ': frozen');
        break;
      }
      if (problems.length) failed.push(worldName(place) + ': ' + problems.join('; '));
    }
  } finally { options.spent?.(spentIn(built.store.db).cost); await built.app.close(); }
  return { founded, failed };
}
export const foundingOf = (world: FrozenWorld): Founding => ({ terrain: world.terrain, terrainSpec: world.terrainSpec, profile: world.profile });
