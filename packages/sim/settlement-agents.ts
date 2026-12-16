import type { World } from '../contracts/index.ts';
import { seatIds } from '../contracts/settlement.ts';
import type { SeatAgent, SettlementSetup } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';

// Bench: whose mind a person has. A model and prompt belong to a founding line, never to an office: a seat that passes to
// another family keeps the new holder's own agent. Pure functions of recorded state, so nothing here needs recording.

/**
 * The founding line (0 to 3, in founder order) a person belongs to. People present at the founding belong to the founder
 * they came with. A child belongs to one parent's line, drawn by the run seed, so neither the older nor the first-named
 * parent's model is favoured. A newcomer is drawn by the seed across the four lines.
 */
export function lineOf(world: World, person: string, seen: ReadonlySet<string> = new Set()): number {
  const record = world.people?.[person];
  const founding = record?.origin ? (seatIds as readonly string[]).findIndex(seat => {
    const founder = world.settlement?.seats[seat]?.history[0];
    return founder?.reason === 'founder' && !!founder.holder && world.people?.[founder.holder]?.origin === record.origin;
  }) : -1;
  if (founding >= 0) return founding;
  const parents = (record?.parents ?? []).filter(id => world.people?.[id] && !seen.has(id));
  if (parents.length) return lineOf(world, parents[seedNumber(world.seed + ':line:' + person) % parents.length], new Set([...seen, person]));
  return seedNumber(world.seed + ':line:' + person) % seatIds.length;
}
/** The agent that plays a person, or null when the setup names none. */
export const agentOf = (world: World, setup: SettlementSetup, person: string): SeatAgent | null => setup.agents?.[lineOf(world, person)] ?? null;
