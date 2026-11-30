import type { ChronicleSetup, Mode, Run, Variant, WorldPolicy } from '../../packages/contracts/index.ts';
import { settlementEngine } from '../../packages/contracts/settlement.ts';
import type { ActionTerms, FounderProfile, HistoryLine, Owner, PersonId, Place, SettlementRule, SettlementSetup, Thread, ThreadMessage } from '../../packages/contracts/settlement.ts';

const base = '/api/v1';
let token: string;
export async function read<T>(path: string): Promise<T> {
  const response = await fetch(base + path);
  return result<T>(response);
}
export async function initialize() {
  const session = await read<{ token: string; demo: string | null; fixtures: boolean; societyVersion?: ChronicleSetup['society'] }>('/session');
  token = session.token;
  return session;
}
async function result<T>(response: Response): Promise<T> {
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'The local server could not finish the command.');
  return json as T;
}
export async function send<T>(path: string, body: object = {}, keepalive = false) {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Civil-Session': token }, keepalive,
    body: JSON.stringify({ commandId: crypto.randomUUID(), ...body }),
  });
  return (await result<{ result: T }>(response)).result;
}
export function stream(path: string) { return new EventSource(base + path); }

// ---------------------------------------------------------------- settlement-v1 (docs/settlement-v1-api.md)

/** A place as the list route returns it: a subset of `Place`, with `threads` as the linked-thread count. */
export type PlaceSummary = Pick<Place, 'id' | 'name' | 'archetype' | 'zone' | 'position' | 'status' | 'condition' | 'capacity' | 'owners' | 'access'> & { threads: number };
export type PlacesResponse = { revision: number; year: number; season: number; places: PlaceSummary[] };
export type Maintenance = { text: string; by: Owner; agreement: string | null; from: number; to: number | null };
export type PlaceThread = Pick<Thread, 'id' | 'topic' | 'status' | 'tier' | 'rounds' | 'parties'> & { significance: number; role: 'built' | 'rule' | 'claim' | 'other' };
export type PlaceDetail = { revision: number; place: Place; history: HistoryLine[]; maintenance: Maintenance[]; threads: PlaceThread[]; rule: SettlementRule | null };
/** The thread route adds `scene` to each journal message. */
export type ThreadEntry = ThreadMessage & { scene: number };
export type ThreadRevision = { n: number; by: PersonId; terms: ActionTerms | null; text: string; year: number; season: number };
export type ThreadDetail = { revision: number; thread: Thread; messages: ThreadEntry[]; revisions: ThreadRevision[]; produced: Thread['produced']; people: Record<PersonId, string> };
export type SettlementRunInput = { label: string; seed: string; mode: Exclude<Mode, 'recorded'>; variant: Variant; policy: WorldPolicy; cap: number; settlement: SettlementSetup };
export type When = { at?: number; year?: number };

const id = encodeURIComponent;
const when = ({ at, year }: When = {}) => at !== undefined ? '?at=' + at : year !== undefined ? '?year=' + year : '';
export async function settlementFounders() { return (await read<{ founders: FounderProfile[] }>('/settlement/founders')).founders; }
export function settlementPlaces(save: string, at?: When) { return read<PlacesResponse>('/saves/' + id(save) + '/places' + when(at)); }
export function settlementPlace(save: string, place: string, at?: number) { return read<PlaceDetail>('/saves/' + id(save) + '/places/' + id(place) + when({ at })); }
export function settlementThread(save: string, thread: string, at?: number) { return read<ThreadDetail>('/saves/' + id(save) + '/threads/' + id(thread) + when({ at })); }
export function createSettlementRun(input: SettlementRunInput) { return send<Run>('/saves', { ...input, engine: settlementEngine }); }
