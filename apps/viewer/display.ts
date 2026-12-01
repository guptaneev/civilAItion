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

// ---------------------------------------------------------------- prose for visitors

const recordKinds: Record<string, string> = { project: 'a project', place: 'a place', thread: 'a discussion', rule: 'a rule', event: 'an event', 'world-turn': 'a world turn', camp: 'a camp', person: 'a person', moment: 'a moment' };
/** A seat id ("seat-2") as a visitor reads it ("seat 2"). */
export const seatLabel = (seat: string) => seat.replace(/^seat-(\d+)$/i, 'Seat $1');
/**
 * Model- or engine-written text tidied for a visitor: bracketed citation lists are dropped, record ids become plain words
 * ("project:17:1" → "a project", "seat-2" → "seat 2"), and a sentence with a stray word in another script is left out of
 * otherwise English text. Display only: the recorded text is unchanged.
 */
export function prose(text: string | null | undefined): string {
  if (!text) return '';
  const id = String.raw`(?:[a-z][a-z-]*:[\w:.-]+|seat-\d+)`;
  let out = text.replace(new RegExp(String.raw`\s*\[\s*` + id + String.raw`(?:\s*,\s*` + id + String.raw`)*\s*\]`, 'gi'), '');
  out = out.replace(/\b(project|place|thread|rule|event|world-turn|camp|person|moment):[\w:.-]*\w/gi, (_m, kind: string) => recordKinds[kind.toLowerCase()] ?? 'a record');
  out = out.replace(/\b(a|an) (project|place|discussion|rule|event|world turn|camp|person|moment|record) \1 \2\b/gi, '$1 $2').replace(/\b(project|place) (a|an) \1\b/gi, '$2 $1');
  out = out.replace(/\bseat-(\d+)\b/gi, 'seat $1');
  const foreign = /[Ͱ-ϿЀ-ӿ֐-ۿ぀-ヿ一-鿿가-힯]/;
  if (foreign.test(out) && /[a-z]{3,}/i.test(out)) {
    const sentences = out.match(/[^.!?]+[.!?]*\s*/g) ?? [out];
    const kept = sentences.filter(sentence => !foreign.test(sentence));
    if (kept.length) out = kept.join('');
  }
  return out.replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}
