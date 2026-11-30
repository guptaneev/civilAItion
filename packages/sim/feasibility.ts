import { residents } from '../contracts/index.ts';
import type { CollaborationTerms, Resident, World } from '../contracts/index.ts';
import { findRoute } from './navigation.ts';
import { storageLimit } from './resources.ts';

/** Check the plan against the current snapshot. Forecasts have no authority to move stock or grant consent. */
export function reviewJointPlan(world: World, terms: CollaborationTerms) {
  const position = Object.fromEntries(residents.map(id => [id, world.actors[id].route?.to ?? world.actors[id].site])) as Record<Resident, string>;
  const supply = Object.fromEntries(Object.values(world.lots).map(lot => [lot.id, lot.quantity]));
  const occupied: Record<string, number> = {};
  for (const lot of Object.values(world.lots)) occupied[lot.site] = (occupied[lot.site] ?? 0) + lot.quantity;
  const warnings: string[] = [];
  const startingPositions = { ...position };
  for (const [index, { actor, action }] of terms.steps.entries()) {
    const site = position[actor], prefix = 'Step ' + (index + 1) + ' (' + actor + '): ';
    if (action.kind === 'handoff') continue;
    if (action.kind === 'move' || action.kind === 'visit') {
      if (site !== action.target && !findRoute(world, site, action.target)) warnings.push(prefix + 'no current route to ' + action.target + '.');
      position[actor] = action.target;
      continue;
    }
    if (action.kind === 'observe') {
      const target = world.sites[action.target]?.id ?? world.projects[action.target]?.site;
      if (target && target !== site) warnings.push(prefix + 'needs to reach ' + target + ' before observing. Consider an explicit move or a handoff.');
      continue;
    }
    const lot = world.lots[action.source];
    if (lot) {
      if (lot.site !== site) warnings.push(prefix + 'needs to reach ' + lot.site + ' to collect from ' + lot.id + '.');
      if (supply[lot.id] < action.quantity) warnings.push(prefix + 'the cited lot currently lacks the planned quantity.');
      supply[lot.id] -= action.quantity;
      occupied[lot.site] -= action.quantity;
    }
    const recipient = residents.find(id => id === action.destination);
    if (recipient && position[recipient] !== site) warnings.push(prefix + 'giver and recipient need to be at the same site.');
    if (world.sites[action.destination]) {
      const receiving = action.destination;
      if (receiving !== site) warnings.push(prefix + 'needs to reach ' + receiving + ' before depositing.');
      occupied[receiving] = (occupied[receiving] ?? 0) + action.quantity;
      if (occupied[receiving] > storageLimit(world, receiving)) warnings.push(prefix + 'the site would exceed its current storage capacity.');
    }
  }
  if (terms.repeat) {
    for (const actor of new Set(terms.steps.map(step => step.actor))) {
      const first = terms.steps.find(step => step.actor === actor)?.action;
      if (position[actor] !== startingPositions[actor] && !['move', 'visit', 'handoff'].includes(first?.kind ?? '')) {
        warnings.push('Next cycle: check whether ' + actor + ' returns to the location needed for their first step.');
      }
    }
  }
  return warnings.slice(0, 8);
}
