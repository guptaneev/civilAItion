// FROZEN copy of packages/sim/settlement-terrain.ts as of rules '3' (commit 3e1e2eb). Replays saves recorded with settlement.versions.rules === '3'.
// Do not edit: any change alters the hashes of recorded rules '3' scenes. The live engine is packages/sim/settlement*.ts.
import type { Zone } from './contracts.ts';

// Terrain and zone sets: physical starting ground only. A preset names zones (position, exposure to
// floods, building slots) and where each founding household starts. Nothing here decides what the
// residents build or how they organize.

export type TerrainPreset = { id: string; name: string; description: string; zones: Zone[]; homes: [string, string, string, string] };
const zone = (id: string, name: string, center: [number, number], exposure: number, slots: number, description: string): Zone =>
  ({ id, name, center, exposure, slots, description, claimedBy: [] });

export const terrains: Record<string, TerrainPreset> = {
  'river-bend': {
    id: 'river-bend', name: 'River bend', description: 'A bend in a river: dry high ground, open clearing, rich but flood-prone meadow, timber grove.',
    homes: ['clearing', 'clearing', 'terrace', 'grove-edge'],
    zones: [
      zone('high-ground', 'High ground', [7, -12], 0, 4, 'Dry ground above the river bend.'),
      zone('clearing', 'Clearing', [0, 0], 1, 6, 'Level open ground at the centre of the bend.'),
      zone('terrace', 'Terrace', [-8, -9], 1, 3, 'A low step of firm ground below the ridge.'),
      zone('grove-edge', 'Grove edge', [16, -3], 1, 3, 'The edge of the timber grove.'),
      zone('river-meadow', 'River meadow', [-11, 7], 3, 4, 'Rich, flat soil that the river reaches in a flood.'),
      zone('riverbank', 'Riverbank', [12, 10], 3, 3, 'The landing and reed beds beside the water.'),
    ],
  },
  'terraced-bank': {
    id: 'terraced-bank', name: 'Terraced bank', description: 'A steep bank cut into narrow terraces above a fast river; little flat land, good stone.',
    homes: ['lower-terrace', 'middle-terrace', 'middle-terrace', 'upper-terrace'],
    zones: [
      zone('upper-terrace', 'Upper terrace', [-4, -14], 0, 3, 'A narrow dry shelf under the cliff, with loose stone.'),
      zone('middle-terrace', 'Middle terrace', [2, -6], 1, 4, 'Two broad steps of thin soil with a spring at one end.'),
      zone('lower-terrace', 'Lower terrace', [6, 2], 1, 4, 'The widest terrace, deep soil, sheltered from wind.'),
      zone('quarry-face', 'Quarry face', [-14, -8], 0, 2, 'Bare rock that splits into good building stone.'),
      zone('river-flat', 'River flat', [10, 11], 3, 3, 'A strip of silt the river covers in spring.'),
      zone('ford', 'Ford', [-6, 12], 2, 2, 'A shallow crossing where traders could pass.'),
    ],
  },
  'open-plain': {
    id: 'open-plain', name: 'Open plain', description: 'Wide grassland by a slow stream; plenty of room, little timber, exposed to storms.',
    homes: ['north-rise', 'stream-side', 'stream-side', 'south-grass'],
    zones: [
      zone('north-rise', 'North rise', [0, -13], 0, 5, 'A gentle rise with a long view.'),
      zone('stream-side', 'Stream side', [-3, 2], 2, 6, 'Soft ground by the slow stream.'),
      zone('south-grass', 'South grass', [4, 12], 1, 6, 'Tall grass and deep soil.'),
      zone('copse', 'Copse', [14, -2], 1, 2, 'The only stand of trees for a day’s walk.'),
      zone('wetland', 'Wetland', [-14, 6], 3, 3, 'Reeds, clay and mosquitoes.'),
    ],
  },
};
export const defaultTerrain = 'river-bend';
export function terrainOf(id: string | undefined) {
  const preset = terrains[id ?? defaultTerrain];
  if (!preset) throw new Error('Unknown terrain ' + id + '.');
  return preset;
}
