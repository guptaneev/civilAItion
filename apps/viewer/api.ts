import type { ChronicleSetup, Mode, Run, Usage, Variant, WorldPolicy } from '../../packages/contracts/index.ts';
import { settlementEngine } from '../../packages/contracts/settlement.ts';
import { setPublicKeyMode } from './ownKey.ts';
import { needsFullApp, staticRead } from './static-data.ts';
import type { ErasResponse, ForkChange, ForkOptions, FoundersResponse, MomentIndexResponse, MomentsResponse, PeopleResponse, PlaceDetail, PlacesResponse, ScenariosResponse, SettlementSetup, ThreadDetail } from '../../packages/contracts/settlement.ts';

const base = '/api/v1';
/**
 * The static gallery (a build with VITE_STATIC=1, e.g. on Vercel): reads come from precomputed files under /data/
 * (static-data.ts) and nothing calls a server; generating, forking, keys and the studio need the full app.
 */
// `import.meta.env` exists only under Vite; plain Node (the unit tests) imports this file too.
export const staticSite = import.meta.env?.VITE_STATIC === '1';
/** Where the full app's instructions live, for the static gallery's "run it locally" panels. */
export const fullAppLink = 'https://github.com/guptaneev/civilAItion#run-it-locally-or-in-public';
let token: string | undefined;
/** Public (hosted) mode: visitors bring their own key, held by the server in memory for this tab's session only. */
let publicMode = false;
export const isPublic = () => publicMode;
// Public mode: the session token lives in this tab's sessionStorage (it survives a reload, not the tab), never the key.
const sessionSlot = 'civil:visitor-session';
function tabStorage(): Storage | null { try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; } }
const sessionHeader = (): Record<string, string> => token ? { 'X-Civil-Session': token } : {};
export async function read<T>(path: string): Promise<T> {
  if (staticSite) return staticRead<T>(path);
  const response = await fetch(base + path, { headers: sessionHeader() });
  return result<T>(response);
}
export type Session = { token: string; demo: string | null; fixtures: boolean; public?: boolean; societyVersion?: ChronicleSetup['society'];
  spend?: { spent: number; spendCap: number; maxSpendCap: number } };
export async function initialize() {
  if (staticSite) { publicMode = true; setPublicKeyMode(true); return read<Session>('/session'); }
  if (!token) { try { token = tabStorage()?.getItem(sessionSlot) ?? undefined; } catch { /* No stored session. */ } }
  const session = await read<Session>('/session');
  token = session.token;
  publicMode = !!session.public;
  setPublicKeyMode(publicMode);
  if (publicMode) {
    try { tabStorage()?.setItem(sessionSlot, session.token); } catch { /* The session ends with the page. */ }
    // Leaving the page (closing the tab, navigating away, reloading) clears this visitor's key on the server.
    if (typeof window !== 'undefined' && !listening) {
      listening = true;
      window.addEventListener('pagehide', () => { void send('/provider/disconnect', {}, true).catch(() => {}); });
    }
  }
  return session;
}
let listening = false;
async function result<T>(response: Response): Promise<T> {
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'The server could not finish the command.');
  return json as T;
}
export async function send<T>(path: string, body: object = {}, keepalive = false) {
  if (staticSite) throw new Error(needsFullApp);
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...sessionHeader() }, keepalive,
    body: JSON.stringify({ commandId: crypto.randomUUID(), ...body }),
  });
  return (await result<{ result: T }>(response)).result;
}
export function stream(path: string) {
  if (staticSite) throw new Error(needsFullApp);
  return new EventSource(base + path);
}

// ---------------------------------------------------------------- settlement-v1 (docs/settlement-v1-api.md)

// The route payload types are shared with the server (packages/contracts/settlement.ts).
export type { ErasResponse, ForkChange, ForkOptions, FoundersResponse, Maintenance, MomentIndexResponse, MomentMarker, MomentsResponse, PeopleResponse, Scenario, ScenariosResponse, PlaceDetail, PlacesResponse, PlaceSummary, PlaceThread, ThreadDetail, ThreadEntry, ThreadRevision } from '../../packages/contracts/settlement.ts';
export type SettlementRunInput = { label: string; seed: string; mode: Exclude<Mode, 'recorded'>; variant: Variant; policy: WorldPolicy; cap: number; settlement: SettlementSetup };
export type When = { at?: number; year?: number };

const id = encodeURIComponent;
const when = ({ at, year }: When = {}) => at !== undefined ? '?at=' + at : year !== undefined ? '?year=' + year : '';
export async function settlementFounders() { return (await read<FoundersResponse>('/settlement/founders')).founders; }
export function settlementPlaces(save: string, at?: When) { return read<PlacesResponse>('/saves/' + id(save) + '/places' + when(at)); }
export function settlementPlace(save: string, place: string, at?: number) { return read<PlaceDetail>('/saves/' + id(save) + '/places/' + id(place) + when({ at })); }
export function settlementThread(save: string, thread: string, at?: number) { return read<ThreadDetail>('/saves/' + id(save) + '/threads/' + id(thread) + when({ at })); }
export async function createSettlementRun(input: SettlementRunInput) {
  // W8: a described terrain is written by the world first (one call), then recorded in the setup so replay never calls.
  const setup = input.settlement;
  const settlement = setup.terrainPrompt && !setup.terrainSpec
    ? { ...setup, terrainSpec: await send<NonNullable<typeof setup.terrainSpec>>('/settlement/terrain', { prompt: setup.terrainPrompt, ...(setup.profile ? { profile: setup.profile } : {}) }) } : setup;
  return send<Run>('/saves', { ...input, settlement, engine: settlementEngine });
}

// Phase 5 and 6 routes (docs/settlement-v1-api.md).
export type ForkRequest = { at: number; label: string; mode: 'scripted' | 'live'; change: ForkChange };
export function settlementPeople(save: string, at?: When) { return read<PeopleResponse>('/saves/' + id(save) + '/people' + when(at)); }
export function settlementEras(save: string, at?: number) { return read<ErasResponse>('/saves/' + id(save) + '/eras' + when({ at })); }
export function settlementMoments(save: string, filter: { year?: number; record?: string } = {}) {
  const query = filter.record !== undefined ? '?record=' + id(filter.record) : filter.year !== undefined ? '?year=' + filter.year : '';
  return read<MomentsResponse>('/saves/' + id(save) + '/moments' + query);
}
/** Every moment up to the scene, as lightweight slider markers. */
export function settlementMomentIndex(save: string, at?: number) { return read<MomentIndexResponse>('/saves/' + id(save) + '/moments/index' + when({ at })); }
export function settlementForkOptions(save: string, at: number) { return read<ForkOptions>('/saves/' + id(save) + '/fork-options?at=' + at); }
/** POST /saves/:id/forks/settlement: a fork from a scene with one change. */
export function forkSettlement(save: string, request: ForkRequest) { return send<Run>('/saves/' + id(save) + '/forks/settlement', request); }
export async function settlementScenarios() { return (await read<ScenariosResponse>('/settlement/scenarios')).scenarios; }
/** POST /saves/:id/spend-cap with the new cap in microdollars; returns the run's usage. */
export function raiseSpendCap(save: string, spendCap: number) { return send<Usage>('/saves/' + id(save) + '/spend-cap', { spendCap }); }

// ---------------------------------------------------------------- settlement-v4 stream D routes (apps/server/settlement.ts registerSettlementReads)

export type { BeatsResponse, CodexResponse, FeedResponse, LawsResponse, PlacesView, SettlementOptions } from '../../apps/server/settlement.ts';
export type { PlaceView, KindRef, StallRef, TranscriptEntry } from '../../packages/sim/settlement-history.ts';
export type { CodexKindView, LawRow, MomentView } from '../../packages/sim/settlement-read.ts';
export type { BeatView } from '../../packages/sim/settlement-beats-read.ts';
import type { BeatsResponse, CodexResponse, FeedResponse, LawsResponse, PlacesView, SettlementOptions } from '../../apps/server/settlement.ts';
import type { MomentView } from '../../packages/sim/settlement-read.ts';
/** Places with each one's codex kind and stall state. */
export function settlementPlaceViews(save: string, at?: When) { return read<PlacesView>('/saves/' + id(save) + '/places' + when(at)); }
export function settlementCodex(save: string, at?: When) { return read<CodexResponse>('/saves/' + id(save) + '/codex' + when(at)); }
export function settlementBeats(save: string, at?: number) { return read<BeatsResponse>('/saves/' + id(save) + '/beats' + when({ at })); }
export function settlementFeed(save: string, after: number) { return read<FeedResponse>('/saves/' + id(save) + '/feed?after=' + after); }
export function settlementLaws() { return read<LawsResponse>('/settlement/laws'); }
export function settlementOptions() { return read<SettlementOptions>('/settlement/options'); }
/** Moments for one record; a codex kind, beat or rule with no journal moment gets one built from its record. */
export async function settlementRecordMoments(save: string, record: string) {
  return (await read<{ moments: MomentView[] }>('/saves/' + id(save) + '/moments?record=' + id(record))).moments;
}
