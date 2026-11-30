import type { Category, Message, Resident, World } from '../../packages/contracts/index.ts';
import { chronicleYearMinutes } from '../../packages/contracts/limits.ts';

export type Selection = { type: 'resident'; id: Resident } | { type: 'edge'; from: Resident; to: Resident; layer?: 'delivered' | 'authored' | 'replies' | 'knowledge' | 'agreements' | 'fulfilled' } |
  { type: 'site' | 'project' | 'event' | 'message' | 'agreement' | 'decision' | 'receipt'; id: string };
export const time = (minute: number) => {
  const clock = (360 + minute) % 1440;
  return String(Math.floor(clock / 60)).padStart(2, '0') + ':' + String(clock % 60).padStart(2, '0');
};
export const day = (minute: number) => 'Day ' + (1 + Math.floor((360 + minute) / 1440));
export const year = (minute: number) => 'Year ' + Math.floor(minute / chronicleYearMinutes);
export const label = (text: string) => text.replaceAll('_', ' ').replace(/^./, initial => initial.toUpperCase());
export const number = new Intl.NumberFormat('en-US');
export const dollars = (micro: number) => '$' + (micro / 1_000_000).toFixed(micro && micro < 10_000 ? 4 : 2);
export const sceneNumber = (scene: number) => String(scene).padStart(2, '0');
export const categoryLabels: Record<Category, string> = { message: 'Message', work: 'Work', agreement: 'Agreement', world: 'World', decision: 'Decision', ruling: 'Ruling', failure: 'Failure' };
export const getMessages = (world: World) => Object.values(world.messages);
export const delivered = (message: Message) => Object.values(message.delivery).length > 0;
export const stock = (world: World, material: string) => Object.values(world.lots).filter(lot => lot.material === material).reduce((sum, lot) => sum + lot.quantity, 0);
export const modeLabel = { recorded: 'Recorded demo', scripted: 'Scripted run', live: 'Live run' } as const;
