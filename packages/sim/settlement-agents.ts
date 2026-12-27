import type { World } from '../contracts/index.ts';
import { seatIds } from '../contracts/settlement.ts';
import type { ResidentTurn, SeatAgent, SettlementSetup } from '../contracts/settlement.ts';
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
  // PLUMBING G10: reads who first held each founding seat; whose mind a person has decides nothing in the world.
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

/** What stands in for a reason when people do not speak: other parties of a thread see an initiative's reason. */
export const unspoken = 'Unspoken.';
/**
 * Bench ablation (`talk: false`): a resident's answer with everything said to others taken out: messages, social
 * messages, replies that only say something, the text of other replies and of a partner request, the words of a handover
 * and the wording of a reason. What binds or acts stays: accepting, declining, countering with terms, pledges,
 * initiatives, labour, names, a named heir and who one asks to partner; so do private notes and which record a reason cites.
 * Applied before the answer is recorded, so a replay sees the silent answer.
 */
export function withoutTalk(turn: ResidentTurn): ResidentTurn {
  // PLUMBING G10: naming an heir is seat bookkeeping and stays; a handover that names none holds only words.
  return { ...turn, messages: [], social: null,
    replies: turn.replies.filter(reply => reply.kind !== 'say').map(reply => ({ ...reply, text: '' })),
    ...(turn.why ? { why: { ...turn.why, text: unspoken } } : {}),
    ...(turn.partner ? { partner: { ...turn.partner, text: '' } } : {}),
    handover: turn.handover?.heir ? { heir: turn.handover.heir, message: '', promises: [] } : null };
}
