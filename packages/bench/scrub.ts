import { homedir, hostname, userInfo } from 'node:os';
import { exportSettlement, importSettlement, writeRecording } from '../store/portable.ts';
import type { SettlementRecording } from '../store/portable.ts';
import { Store } from '../store/index.ts';

// Bench: nothing that leaves this machine may say whose it is. The Claude plan's software puts a note with the account's
// email and this computer around every prompt, so a model can repeat it in what a resident says. Everything exported (a
// recording, JSONL, CSV) goes through `scrub`, and `assertClean` refuses to let the rest out.

export type Account = { name?: string; email?: string; organisation?: string };
/** Whose traces to look for. `keep` holds the names of fictional people, which win over every rule but emails and paths. */
export type Identity = { account?: Account; user?: string; home?: string; host?: string; keep?: Iterable<string> };
export const scrubKinds = ['email', 'home', 'account', 'host', 'user'] as const;
export type ScrubKind = typeof scrubKinds[number];
export type ScrubCounts = Record<ScrubKind, number>;
/** Where something was found (a path of keys, never the text itself). */
export type Found = { kind: ScrubKind; at: string; count: number };
export type Scrubbed<T> = { value: T; counts: ScrubCounts; found: Found[]; skipped: string[] };

/** This computer's user, home and host. Only here does the bench read them. */
export const machineIdentity = (): Identity => ({ user: userInfo().username, home: homedir(), host: hostname() });

const replacement: Record<ScrubKind, string> = { email: '[email]', home: '~', account: '[account]', host: '[host]', user: '[user]' };
/** PLUMBING: names of no one in particular, which are also ordinary words: removing them would spoil text and protect nobody. */
const generic = new Set(['root', 'user', 'admin', 'runner', 'node', 'ubuntu', 'guest', 'localhost', 'local', 'mac', 'home']);
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The term on its own, in any case; a JSON escape (\n) before it inside quoted JSON does not hide it. */
const alone = (term: string) => new RegExp('(?:(?<![\\p{L}\\p{N}])|(?<=\\\\[nrt]))' + escaped(term.normalize('NFC')).replace(/\s+/g, '\\s+') + '(?![\\p{L}\\p{N}])', 'giu');

type Rule = { kind: ScrubKind; pattern: RegExp };
function rulesFor(identity: Identity): { rules: Rule[]; skipped: string[] } {
  const keep = new Set([...identity.keep ?? []].map(name => name.toLowerCase())), skipped: string[] = [];
  const rules: Rule[] = [
    { kind: 'email', pattern: /[\p{L}\p{N}._%+-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/giu },
    // Anyone's home directory, on any system, and macOS's per-user temporary folders.
    { kind: 'home', pattern: /(?:(?:[A-Z]:)?[\\/]+Users|\/home)[\\/]+[^\\/\s"'<>:,;)\]]+|(?:\/private)?\/var\/folders\/[^/\s"']+\/[^/\s"']+/giu },
  ];
  const term = (kind: ScrubKind, text: string | undefined) => {
    const value = text?.trim();
    if (!value) return;
    // Too short, an ordinary word or a resident's own name: said (by kind), not silently ignored.
    if (value.length < 3 || generic.has(value.toLowerCase()) || keep.has(value.toLowerCase())) { if (!skipped.includes(kind)) skipped.push(kind); return; }
    rules.push({ kind, pattern: alone(value) });
  };
  if (identity.home && identity.home.length > 1 && !/^[\\/]root$/.test(identity.home)) rules.splice(1, 0, { kind: 'home', pattern: new RegExp(escaped(identity.home) + '(?![\\p{L}\\p{N}])', 'giu') });
  if (identity.account?.email) rules.unshift({ kind: 'email', pattern: alone(identity.account.email) });
  // Longest first: an organisation is often the email or the name with a word after it.
  for (const text of [identity.account?.organisation, identity.account?.name].filter(text => text).sort((a, b) => b!.length - a!.length)) term('account', text);
  // A host is often the user's name with the computer's, so it goes before the user.
  term('host', identity.host);
  const short = identity.host?.split('.')[0];
  if (short !== identity.host) term('host', short);
  term('user', identity.user);
  return { rules, skipped };
}

/**
 * Removes every trace of the identity from a JSON value (or a text: a JSONL or CSV file works as one string), keys
 * included. Returns a cleaned copy, how many of each kind were removed, and where. `skipped` names the kinds whose term
 * was not searched for because it is an ordinary word, too short, or a resident's name.
 */
export function scrub<T>(value: T, identity: Identity = machineIdentity()): Scrubbed<T> {
  const { rules, skipped } = rulesFor(identity), counts = Object.fromEntries(scrubKinds.map(kind => [kind, 0])) as ScrubCounts, found: Found[] = [];
  const clean = (text: string, at: string) => {
    for (const { kind, pattern } of rules) {
      let count = 0;
      text = text.replace(pattern, () => { count++; return replacement[kind]; });
      if (count) { counts[kind] += count; found.push({ kind, at, count }); }
    }
    return text;
  };
  const walk = (item: unknown, at: string): unknown => {
    if (typeof item === 'string') return clean(item, at);
    if (item === null || typeof item !== 'object') return item;
    if (Array.isArray(item)) return item.map((child, index) => walk(child, at + '.' + index));
    const prototype = Object.getPrototypeOf(item);
    // A Map or a Buffer would come back empty and look clean.
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Only JSON values can be scrubbed (at ' + (clean(at, at) || 'the top') + ').');
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(item)) {
      const name = clean(key, at + '.(a key)');
      let free = name;
      for (let copy = 2; Object.hasOwn(out, free); copy++) free = name + '#' + copy;
      Object.defineProperty(out, free, { value: walk(child, at ? at + '.' + free : free), enumerable: true, writable: true, configurable: true });
    }
    return out;
  };
  return { value: walk(value, '') as T, counts, found, skipped };
}

/** Throws if any trace is left. The message says what kind and where, never the text. */
export function assertClean(value: unknown, identity: Identity = machineIdentity(), what = 'This export') {
  const { found } = scrub(value, identity);
  if (found.length) throw new Error(what + ' still names its maker: ' + found.slice(0, 5).map(item => item.kind + ' at ' + (item.at || 'the top')).join(', ') + (found.length > 5 ? ' and ' + (found.length - 5) + ' more' : '') + '.');
}

export type ExportReport = { out: string; counts: ScrubCounts; found: Found[]; skipped: string[]; worldTextScrubbed: boolean; verified: boolean; problem: string | null };
/** What the recording's hashes cover: the setup, the seed and every scene. The label, the summary and the rest are free. */
const hashed = (found: Found) => /^\.?(scenes|run\.(settlement|seed))(\.|$)/.test(found.at);

/**
 * Writes one run as a portable recording with every trace of its maker removed (`.json`, or `.json.gz` compressed), then
 * replays it in memory against its hashes. If something had to be removed from what residents or the world said, the
 * hashes no longer match: the copy is still written, for reading, and the report says it does not verify. Hashes are never
 * recomputed, as that would pass an altered run off as the recorded one.
 */
export function exportRun(file: string, runId: string, out: string, identity: Identity = machineIdentity()): ExportReport {
  const store = new Store(file, { readOnly: true });
  let document: SettlementRecording, names: string[];
  try {
    document = exportSettlement(store, runId);
    const world = store.scene(runId, store.run(runId)!.head)!.state;
    names = [...Object.entries(world.people ?? {}), ...Object.entries(world.households ?? {})].flatMap(([id, item]) => [id, item.name]);
  } finally { store.close(); }
  const who = { ...identity, keep: [...identity.keep ?? [], ...names] }, { value, counts, found, skipped } = scrub(document, who);
  assertClean(value, who, 'The recording');
  const worldTextScrubbed = found.some(hashed);
  let problem: string | null = null;
  const check = new Store(':memory:');
  try { importSettlement(check, value); } catch (error) { problem = error instanceof Error ? error.message : String(error); } finally { check.close(); }
  // Nothing in the hashed part was touched, so a failure is not the scrub's doing: the recording itself is bad.
  if (problem && !worldTextScrubbed) throw new Error('The recording does not replay, so it was not written: ' + problem);
  writeRecording(out, value);
  return { out, counts, found, skipped, worldTextScrubbed, verified: problem === null, problem: problem && scrub(problem, who).value };
}
