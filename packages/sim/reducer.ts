import type { World, WorldEvent } from '../contracts/index.ts';

export const registers = ['actors', 'lots', 'messages', 'projects', 'agreements', 'receipts', 'decisions', 'precedents', 'collaborations',
  'people', 'households', 'places', 'threads', 'settlementRules', 'settlementProjects', 'settlementEvents', 'rulingTemplates',
  // settlement rules '4': the world codex (Stream A). Worlds without these keys hash exactly as before.
  'codexResources', 'codexKinds', 'codexTechniques', 'codexRevisions'] as const;
export function reduce(world: World, event: WorldEvent): World {
  const { chronicleDelta, ...change } = event.change;
  const next: World = { ...world, ...change, actors: { ...world.actors, ...change.actors } };
  if (chronicleDelta && world.chronicle) {
    const { correspondence, infrastructure, practices, ...fields } = chronicleDelta;
    const prior = world.chronicle;
    next.chronicle = {
      ...prior, ...fields,
      correspondence: correspondence ? [...prior.correspondence, ...correspondence] : prior.correspondence,
      infrastructure: infrastructure ? { ...prior.infrastructure, ...infrastructure } : prior.infrastructure,
      practices: practices ? { ...prior.practices, ...practices } : prior.practices,
    };
  }
  for (const key of registers) if (event.change[key]) Object.assign(next, { [key]: { ...world[key], ...event.change[key] } });
  return next;
}
