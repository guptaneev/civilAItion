import type { Scene, World } from '../../packages/contracts/index.ts';
import type { ActionTerms, Beat, Constitution, FallbackTally, KindEntry, Person, Place, SettlementRule } from '../../packages/contracts/settlement.ts';
import { adultAge, eraYears } from '../../packages/contracts/settlement.ts';
import { detectBeats } from '../../packages/sim/settlement-beats.ts';
import { householdShortfalls } from '../../packages/sim/settlement-needs.ts';
import { loadProfile } from '../../packages/sim/settlement-profiles.ts';

// Stream G: the society gates of docs/plan-v3.md section 8.3, revised in wave 2 (M6, H3, H4). They measure what the
// residents chose, decided and diverged on, not what the world wrote or the engine defaulted. Every hard gate FAILS a hollow run (one kind of place, one verb, echoed prompt text, ghost
// plans); a gate is NOT MEASURED only when the run genuinely did not reach the era it needs.
//
// Fields other streams are adding are read defensively (they may not exist yet) but typed against the contracts:
//   Stream A: Place.kind (codex kind id), Place.produced[era][resource], HistoryLine kind 'stalled', settlement.monitor.
//   Stream B: the resident turn's `why` (turn.value.why) and thread.why.
//   Stream C: SettlementRule.compile.status and SettlementRule.applied (rule applications that changed something).

export type GateSeverity = 'hard' | 'soft';
export type Gate = { target: string; value: unknown; pass: boolean | null; severity: GateSeverity; note?: string };
export type GateRun = { label: string; seed: string; arm: 'baseline' | 'variant'; world: World; scenes?: Scene[];
  /** Extra text the models saw that is not in the world (scenario strings, old prompts). */
  corpus?: string[] };

/** The plan's thresholds (section 8.3, revised in wave 2). Test-side measurement settings, never read by the engine. */
export const gateThresholds = {
  // World-written kinds and render families are soft measures now (M6): the world can pass them by writing variants.
  diversityYear: 50, renderFamilies: 4, kinds: 6, maxKindShare: .35,
  // Diversity of what residents chose: the effective number (exp of Shannon entropy) of verb × target clusters.
  choiceClusters: 6, choiceMinInitiatives: 40,
  // Treadmill (hard): no verb × target cluster above this share of initiatives in any window of this many years.
  treadmillShare: .3, treadmillYears: 2, treadmillMinInitiatives: 10,
  // Production is soft and scenario-dependent (a pastoral or governance society makes no crafts and is not hollow).
  productionEra: 1, nonFoodOutputs: 3,
  // Politics (hard across seeds): opposition between households in at least this share of seeds.
  politicsSplitThreads: 2, politicsSeedShare: .5, politicsMinSeeds: 2,
  // Institutions: at least this many distinct compiled institutions with effects, or one constitutional change.
  institutions: 2,
  // A single Law fallback deciding more than this share of the outcomes of its kind (soft).
  fallbackShare: .25,
  stallYears: 2,
  changedShare: .5, generationRatio: .7, minAdultYears: 10,
  divergence: .4,
  actionMixDistance: .3, minInitiativesPerResident: 3, citedShare: .8, temperamentDiffers: .5,
  echoShare: .05, echoWords: 3, combinedEchoShare: .1, codexNameWords: 2,
  /** Wave 12: a phrase of engine or profile text that residents reuse in more than this share of initiatives is an anchor. */
  anchorShare: .02,
  beatKinds: 6, beatSeeds: 3,
  // Wave 3: near-identical agreements among the same households (content-word Jaccard at least `duplicateSimilarity`;
  // the engine's A15 reaffirmation uses the same 0.6) are a soft failure above `duplicateShare` of agreements.
  duplicateSimilarity: .6, duplicateShare: .1,
  // Wave 3 (hard): the living population at year `populationYears` (or at the end of a shorter run that has already
  // fallen below the floor) is at least `populationShare` of the founders, unless disasters (world events of severity
  // `disasterSeverity` or more) account for at least `disasterShare` of the loss in deaths in their year or the next.
  populationYears: 25, populationShare: .6, disasterSeverity: 3, disasterShare: .5,
  // The report flags a run STARVING when it was short of food in more than this share of its years.
  starvingShortShare: .5,
  // Wave 13 (echo check for techniques): residents naming a technique or its product is expected (it is how things get
  // named), but initiatives must not collapse onto them: at most this share of initiatives name any technique, no one
  // cluster that names a technique takes more than `techniqueClusterShare`, and the effective clusters stay at the
  // diversity gate's `choiceClusters`.
  techniqueNamingShare: .4, techniqueClusterShare: .2,
} as const;

// ---------------------------------------------------------------- defensive readers for fields other streams add

type PlaceV4 = Place & { kind?: string | null; produced?: Record<string, Partial<Record<string, number>>> };
type RuleV4 = SettlementRule & { compile?: { status?: string } | null; applied?: { year: number; season: number; effect: string; place?: string | null; amount?: number | null }[] };
type Monitor = { breaches?: { year: number; metric: string; value: number; low?: number; high?: number; corrected?: boolean }[] };
type Why = { text?: string; cites?: { kind?: string; ref?: string } | null } | null | undefined;
const placeKindId = (place: Place) => (place as PlaceV4).kind ?? null;
const monitorOf = (world: World) => (world.settlement as (World['settlement'] & { monitor?: Monitor }) | undefined)?.monitor;

// ---------------------------------------------------------------- shared helpers

const round = (value: number, places = 3) => Math.round(value * 10 ** places) / 10 ** places;
const standing = (place: Place) => place.status === 'in_use' || place.status === 'damaged';
const residentBuilt = (place: Place) => !!place.project;
const yearOf = (world: World) => world.settlement?.clock.year ?? 0;
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const jaccard = (a: Iterable<string>, b: Iterable<string>) => {
  const x = new Set(a), y = new Set(b), union = new Set([...x, ...y]);
  return union.size ? 1 - [...x].filter(item => y.has(item)).length / union.size : 0;
};
/** Weighted Jaccard distance between two multisets. */
const weightedDistance = (a: Map<string, number>, b: Map<string, number>) => {
  let min = 0, max = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) { min += Math.min(a.get(key) ?? 0, b.get(key) ?? 0); max += Math.max(a.get(key) ?? 0, b.get(key) ?? 0); }
  return max ? 1 - min / max : 0;
};
const tally = (items: string[]) => { const out = new Map<string, number>(); for (const item of items) out.set(item, (out.get(item) ?? 0) + 1); return out; };
const topShare = (items: string[]) => items.length ? Math.max(...tally(items).values()) / items.length : 0;

/** A kind's physical signature: what it relieves, consumes, makes and holds. Never its name. */
export const kindSignature = (kind: KindEntry) => [[...kind.relieves].sort().join('+'), kind.inputs.map(item => item.resource).sort().join('+'),
  kind.outputs.map(item => item.resource).sort().join('+'), [...kind.holds].sort().join('+')].join('|');
/**
 * The kind a place counts as for diversity: its codex kind's signature, or, for a place with no codex kind, what the
 * engine physically does with it (render family, what it holds, what it yields). Names never count, so eleven grain
 * stores with eleven names are one kind.
 */
export function placeKind(world: World, place: Place) {
  const id = placeKindId(place), kind = id ? world.codexKinds?.[id] : undefined;
  if (kind) return 'kind:' + kindSignature(kind);
  return 'engine:' + place.archetype + '|' + Object.keys(place.holdings).sort().join('+') + '|' + Object.keys(place.yield).sort().join('+');
}
const familyOf = (world: World, place: Place) => { const id = placeKindId(place); return (id && world.codexKinds?.[id]?.renderFamily) || place.archetype; };
function isStore(world: World, place: Place | undefined) {
  if (!place) return false;
  const id = placeKindId(place), kind = id ? world.codexKinds?.[id] : undefined;
  return kind ? kind.holds.length > 0 && !kind.outputs.length : place.archetype === 'store';
}
/** World state at the start of `year` (the first scene that reaches it), or null if the run never got there. */
export function stateAt(run: GateRun, year: number): World | null {
  if (yearOf(run.world) < year) return null;
  return run.scenes?.find(scene => (scene.state.settlement?.clock.year ?? 0) >= year)?.state ?? run.world;
}

// ---------------------------------------------------------------- initiatives (what residents chose)

export type Initiative = { person: string; year: number; season: number; terms: ActionTerms; why: Why; before: World; source: 'input' | 'thread' };
/** Every initiative a resident put forward: from the recorded turns when scenes are available, else from the threads. */
export function initiativesOf(run: GateRun): Initiative[] {
  const out: Initiative[] = [];
  if (run.scenes?.length) {
    for (let index = 1; index < run.scenes.length; index++) {
      const before = run.scenes[index - 1].state, turns = run.scenes[index].input.settlement?.turns ?? {};
      for (const [key, result] of Object.entries(turns)) {
        const value = result.value as (typeof result.value & { why?: Why }) | undefined;
        if (!value?.initiative) continue;
        const person = key.slice(key.indexOf(':turn:') + ':turn:'.length);
        out.push({ person, year: before.settlement!.clock.year, season: before.settlement!.clock.season, terms: value.initiative, why: value.why ?? (value.initiative as ActionTerms & { why?: Why }).why, before, source: 'input' });
      }
    }
    return out;
  }
  for (const thread of Object.values(run.world.threads ?? {})) {
    const first = thread.revisions[0];
    if (thread.kind !== 'action' || !first?.terms) continue;
    const why = (thread as typeof thread & { why?: { text?: string; kind?: string; ref?: string } }).why;
    out.push({ person: thread.proposer, year: thread.opened.year, season: thread.opened.season, terms: first.terms, why: why ? { text: why.text, cites: why.kind ? { kind: why.kind, ref: why.ref } : null } : undefined, before: run.world, source: 'thread' });
  }
  return out.sort((a, b) => a.year - b.year || a.season - b.season || a.person.localeCompare(b.person));
}
/** The place an initiative produced, if any (through its thread or its solo project). */
function producedPlace(world: World, item: Initiative): Place | undefined {
  const thread = Object.values(world.threads ?? {}).find(entry => entry.proposer === item.person && entry.opened.year === item.year && entry.opened.season === item.season && entry.revisions[0]?.terms?.object === item.terms.object);
  const project = thread?.produced.project ? world.settlementProjects?.[thread.produced.project]
    : Object.values(world.settlementProjects ?? {}).find(entry => entry.sponsor === item.person && entry.object === item.terms.object && (entry.started?.year ?? item.year) >= item.year);
  const id = thread?.produced.place ?? project?.place ?? item.terms.place;
  return id ? world.places?.[id] : undefined;
}
/** What was chosen, physically: the verb plus the produced kind's signature (or the rule kind). Names never count. */
function choiceOf(world: World, item: Initiative) {
  const place = producedPlace(world, item);
  return item.terms.verb + '|' + (place ? placeKind(world, place) : item.terms.rule?.kind ?? '');
}

// ---------------------------------------------------------------- choice clusters (what residents chose, in their words)

/** Words that join a noun phrase to what follows it: the target's head is the last content word before the first one. */
const linkWords = new Set('of for to at in on with by from near so about between into over under against before after when while until across along around because that which who'.split(' '));
/** Words that colour a target without changing what it is. */
const colourWords = new Set('our my their his her its your own new proper sturdy steady better bigger second another good small big larger first more shared common household s'.split(' '));
const singular = (word: string) => word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
/**
 * The target cluster of an initiative: the head noun of its object, after dropping articles, possessives, people's and
 * households' names, seat ids and colour words ("repair our household camp" and "repair founding camp of Ari's
 * household" are both `repair|camp`). Falls back to the targeted place's kind name, then to the verb alone.
 */
export function targetCluster(world: World, terms: ActionTerms) {
  const names = new Set<string>();
  for (const person of Object.values(world.people ?? {})) for (const word of words(person.name)) names.add(word);
  for (const house of Object.values(world.households ?? {})) for (const word of words(house.name)) if (!colourWords.has(word)) names.add(word);
  const head = (text: string) => {
    const tokens = words(text);
    const cut = tokens.findIndex((word, index) => index > 0 && linkWords.has(word));
    const kept = (cut > 0 ? tokens.slice(0, cut) : tokens).filter(word => !stopwords.has(word) && !colourWords.has(word) && !names.has(word) && !/^\d+$/.test(word) && word !== 'seat-');
    return kept.length ? singular(kept.at(-1)!) : '';
  };
  const place = terms.place ? world.places?.[terms.place] : undefined;
  const kind = place ? world.codexKinds?.[(place as PlaceV4).kind ?? ''] : undefined;
  return terms.verb + '|' + (head(terms.object) || head(kind?.name ?? place?.name ?? '') || '-');
}
const entropyCount = (items: string[]) => {
  const counts = [...tally(items).values()], total = items.length;
  return total ? Math.exp(-counts.reduce((sum, count) => sum + count / total * Math.log(count / total), 0)) : 0;
};
/** Residents' choices: the effective number of verb × target clusters and the largest cluster. */
function choices(run: GateRun) {
  const items = initiativesOf(run);
  if (items.length < gateThresholds.choiceMinInitiatives) return null;
  const clusters = items.map(item => targetCluster(item.before, item.terms));
  const top = [...tally(clusters)].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cluster, count]) => cluster + ' ×' + count);
  return { initiatives: items.length, distinct: new Set(clusters).size, effective: round(entropyCount(clusters), 2), top };
}
/**
 * Wave 13: the echo check for techniques. `names` are the techniques' names and product ids (hyphens as spaces); an
 * initiative names one when its object contains it. Clusters are `clusterOf` (default: the verb and the object's last
 * word of four letters or more). Passes when the naming share, the largest naming cluster and the effective clusters
 * stay within `gateThresholds`.
 */
export function techniqueEcho(items: { verb: string; object: string }[], names: string[], clusterOf = (item: { verb: string; object: string }) => item.verb + '|' + (words(item.object).filter(word => word.length > 3).at(-1) ?? '-')) {
  const t = gateThresholds;
  const lowered = [...new Set(names.map(name => name.toLowerCase().replace(/-/g, ' ')).filter(name => name.length > 2))];
  const naming = items.filter(item => lowered.some(name => item.object.toLowerCase().replace(/-/g, ' ').includes(name)));
  const clusters = items.map(clusterOf);
  const namingClusters = [...tally(naming.map(clusterOf))].sort((a, b) => b[1] - a[1]);
  const share = items.length ? naming.length / items.length : 0, topShare = items.length && namingClusters.length ? namingClusters[0][1] / items.length : 0;
  const effective = round(entropyCount(clusters), 2);
  return { initiatives: items.length, naming: naming.length, share: round(share, 3), topNaming: namingClusters.slice(0, 3).map(([cluster, count]) => cluster + ' ×' + count), topShare: round(topShare, 3), effective,
    pass: share <= t.techniqueNamingShare && topShare <= t.techniqueClusterShare && (items.length < t.choiceMinInitiatives || effective >= t.choiceClusters) };
}
function techniqueEchoOf(run: GateRun) {
  const techniques = Object.values(run.world.codexTechniques ?? {});
  if (!techniques.length) return null;
  const items = initiativesOf(run);
  const names = techniques.flatMap(item => [item.name, ...(item.product ? [item.product, run.world.codexResources?.[item.product]?.name ?? ''] : [])]);
  return techniqueEcho(items.map(item => ({ verb: item.terms.verb, object: item.terms.object, item })), names, entry => targetCluster((entry as unknown as { item: typeof items[number] }).item.before, (entry as unknown as { item: typeof items[number] }).item.terms));
}
/** The worst window: the largest share one cluster takes of the initiatives in any `treadmillYears`-year window. */
export function treadmill(run: GateRun) {
  const t = gateThresholds, items = initiativesOf(run).map(item => ({ year: item.year + item.season / 4, cluster: targetCluster(item.before, item.terms) }));
  let worst: { from: number; cluster: string; count: number; of: number; share: number } | null = null;
  const starts = [...new Set(items.map(item => Math.floor(item.year)))].sort((a, b) => a - b);
  for (const from of starts) {
    const window = items.filter(item => item.year >= from && item.year < from + t.treadmillYears);
    if (window.length < t.treadmillMinInitiatives) continue;
    const [cluster, count] = [...tally(window.map(item => item.cluster))].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const share = round(count / window.length);
    if (!worst || share > worst.share) worst = { from, cluster, count, of: window.length, share };
  }
  return items.length ? { initiatives: items.length, worst } : null;
}

// ---------------------------------------------------------------- prompt echo

const stopwords = new Set(('a an the of to in on at for and or but with by from as is are be it its this that these those your you yours our we i my me their them they he she his her s '
  + 'not no do does did so if then than into over under up down out about each every any some most all one two can may will would should must').split(' '));
const words = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]+/g, ' ').split(/\s+/).filter(Boolean);
/** Content n-grams: runs of `n` words with at least two that are not stopwords. */
export function phrases(text: string, n: number = gateThresholds.echoWords) {
  const tokens = words(text), out = new Set<string>();
  for (let index = 0; index + n <= tokens.length; index++) {
    const gram = tokens.slice(index, index + n);
    if (gram.filter(token => !stopwords.has(token)).length >= 2) out.add(gram.join(' '));
  }
  return out;
}
/** Quoted spans are the resident's own words being echoed back (feedback quotes their object); they are not prompt text. */
const unquote = (text: string) => text.replace(/"[^"]*"|“[^”]*”/g, ' ');
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
/**
 * Everything a model was shown that is not the resident's own persona: the behavior profile, feedback, engine thread
 * messages, codex text (descriptions; names only for founding entries, since later names are the residents' own words),
 * plus `extra` (scenario strings, older prompts). Founders' own values and temperaments are excluded: residents are
 * meant to lean on them, and the citation gate checks that they do.
 */
export function promptCorpus(world: World, scenes: Scene[] = [], extra: string[] = []) {
  const instructions: string[] = [...extra], out: string[] = [];
  const ref = world.settlement?.profile;
  try { instructions.push(...strings(loadProfile(ref?.id ?? 'default', ref?.version ?? '1'))); } catch { /* an unknown profile adds nothing */ }
  for (const person of Object.values(world.people ?? {})) out.push(...person.memory.feedback.map(item => unquote(item.text)));
  for (const scene of scenes) for (const event of scene.events ?? []) if (event.title?.startsWith('Feedback to')) out.push(unquote(event.detail ?? ''));
  for (const thread of Object.values(world.threads ?? {})) out.push(...thread.recent.filter(message => message.kind === 'engine').map(message => unquote(message.text)));
  // Wave 3: only the instructions', feedback's and scenario's own wording counts. Names of things in the world (places,
  // kinds, resources, zones, people, households, projects, thread topics, rule texts) and record ids are view data that
  // feedback merely repeats ("There is no thread …:winter-food-store"), so they are masked out of feedback and engine
  // messages before phrases are cut. The instructions and scenario text are kept whole: a phrase they hand residents is
  // echo even when a place now carries it as its name.
  const names = viewNames(world, scenes);
  return [...instructions, ...out.map(text => maskView(text, names))];
}
/** The token that stands where a view name or id was masked: it breaks phrases and matches no resident's words. */
const masked = 'xxviewxx';
/** Every name the views show, normalized to words and longest first (so a long name is masked before a part of it). */
export function viewNames(world: World, scenes: Scene[] = []) {
  const out = new Set<string>();
  const add = (text: string | null | undefined) => { const name = words(text ?? '').join(' '); if (name.length >= 3) out.add(name); };
  for (const state of [world, ...scenes.map(scene => scene.state)]) {
    for (const place of Object.values(state.places ?? {})) add(place.name);
    for (const register of [state.codexKinds, state.codexResources, state.codexTechniques] as (Record<string, { name?: string }> | undefined)[]) for (const entry of Object.values(register ?? {})) add(entry.name);
    for (const zone of Object.values(state.settlement?.zones ?? {})) add(zone.name);
    for (const person of Object.values(state.people ?? {})) add(person.name);
    for (const house of Object.values(state.households ?? {})) add(house.name);
    for (const project of Object.values(state.settlementProjects ?? {})) add(project.object);
    for (const thread of Object.values(state.threads ?? {})) add(thread.topic);
    for (const rule of Object.values(state.settlementRules ?? {})) add(rule.text);
  }
  return [...out].sort((a, b) => b.length - a.length || a.localeCompare(b));
}
/** A text with record ids and view names replaced by the mask token (normalized to words). */
export function maskView(text: string, names: string[]) {
  let out = ' ' + words(text.replace(/[\w'-]+(?::[\w'-]+)+/g, ' ' + masked + ' ')).join(' ') + ' ';
  for (const name of names) while (out.includes(' ' + name + ' ')) out = out.replace(' ' + name + ' ', ' ' + masked + ' ');
  return out.trim();
}
/** An initiative's own words (object and wording), with how many initiatives used exactly them. */
export type InitiativeText = { text: string; count?: number };
/**
 * Wave 12: the phrases (content n-grams, as `phrases` cuts them) residents reuse in more than `share` of their initiatives,
 * most used first. Live v13 century run 1: "real wear shows" in 111 of 1,106, "when wear shows" in 92.
 */
export function reusedPhrases(items: InitiativeText[], share: number = gateThresholds.anchorShare) {
  const total = items.reduce((sum, item) => sum + (item.count ?? 1), 0), uses = new Map<string, number>();
  for (const item of items) for (const gram of phrases(item.text)) uses.set(gram, (uses.get(gram) ?? 0) + (item.count ?? 1));
  return [...uses].filter(([, count]) => total > 0 && count / total > share).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([phrase, count]) => ({ phrase, initiatives: count, share: round(count / total) }));
}
/**
 * Wave 12: phrases of model-facing text (profile instructions, engine strings, a view's own words) that residents reuse in
 * more than `share` of their initiatives: wording the engine hands residents and they write back. A phrase residents
 * coined appears here only when model-facing text repeats it (as the compiler's restatement of a rule did in v13).
 */
export function anchoredPhrases(modelText: string[], items: InitiativeText[], share: number = gateThresholds.anchorShare) {
  const handed = new Set(modelText.flatMap(text => [...phrases(text)]));
  return reusedPhrases(items, share).filter(item => handed.has(item.phrase));
}
export function echoes(text: string, corpus: Set<string>) { return [...phrases(text)].filter(gram => corpus.has(gram)); }

type CodexEntry = { name: string; description?: string; createdBy: string };
/** Content bigrams of a coined name ("household camp" from "Proper household camp"): a name is echoed when one recurs. */
const nameGrams = (name: string) => {
  const tokens = words(name).filter(word => !stopwords.has(word)), out = new Set<string>();
  for (let index = 0; index + gateThresholds.codexNameWords <= tokens.length; index++) out.add(tokens.slice(index, index + gateThresholds.codexNameWords).join(' '));
  return out;
};
/** Verbs that act on a place that already stands: naming that place is a reference, not an echo. */
const placeVerbs = new Set<ActionTerms['verb']>(['repair', 'abandon', 'repurpose', 'claim']);
/** Verbs that rewrite an existing rule or agreement: quoting the text being changed is not echo. */
const revisingVerbs = new Set<ActionTerms['verb']>(['change_rule', 'amend_agreement', 'end_agreement']);
/**
 * H4 codex echo: an initiative reuses a codex name coined by anyone (world or residents) that existed when it was put
 * forward, a codex description, or the text of a rule, custom or agreement other people wrote. Kept apart from prompt
 * echo: copying the menu or a neighbour's custom is anchoring too, but on what the society made, not on the prompt.
 */
/**
 * Wave 3: what an initiative refers to rather than borrows. A place or codex entry is a reference when the initiative
 * acts on it (its `place`, or any verb but `build` naming it: repairing, using, amending, teaching about it), or when
 * the resident's household owns, keeps, works or holds it (owned and kept places, labour-plan targets, places under a
 * rule that covers the household, stocks it holds, what it offers or wants). Naming those is never echo.
 */
export function references(before: World, person: string, terms: ActionTerms) {
  const places = new Set<string>(), entries = new Set<string>();
  const house = before.people?.[person]?.household;
  const members = new Set(house ? before.households?.[house]?.members ?? [] : [person]);
  const ours = (owner: { kind: string; id: string }) => owner.kind === 'household' ? owner.id === house : members.has(owner.id);
  const text = ' ' + words(terms.object + ' ' + (terms.wording ?? '')).join(' ') + ' ';
  const named = (name: string | undefined) => { const normalized = words(name ?? '').join(' '); return normalized.length >= 3 && text.includes(' ' + normalized + ' '); };
  const acting = terms.verb !== 'build';
  if (terms.place && before.places?.[terms.place]) places.add(terms.place);
  for (const place of Object.values(before.places ?? {})) {
    if (acting && named(place.name)) places.add(place.id);
    if (place.owners.some(ours) || place.maintainers.some(item => item.to === null && (ours(item.by) || (item.person ? members.has(item.person) : false)))) places.add(place.id);
  }
  const household = house ? before.households?.[house] : undefined;
  for (const entry of household?.labour ?? []) { if (before.places?.[entry.target]) places.add(entry.target); else entries.add(entry.target); }
  for (const rule of Object.values(before.settlementRules ?? {})) {
    if (rule.end !== null) continue;
    const covers = rule.parties.some(id => members.has(id)) || (rule.terms ? rule.terms.who === 'everyone' || (!!house && rule.terms.households.includes(house)) : false);
    if (covers) for (const id of rule.places) places.add(id);
  }
  for (const [resource, amount] of Object.entries(household?.stocks ?? {})) if ((amount ?? 0) > 0) entries.add(resource);
  for (const side of [terms.offer, terms.want]) if (side) entries.add(side.stock);
  for (const id of places) { const kind = placeKindId(before.places![id]); if (kind) entries.add(kind); }
  if (acting) for (const [id, entry] of codexEntries(before)) if (named(entry.name)) entries.add(id);
  const names = [...places].map(id => words(before.places![id].name).join(' ')).concat([...entries].map(id => words(codexEntries(before).find(([key]) => key === id)?.[1].name ?? '').join(' '))).filter(Boolean);
  return { places, entries, names };
}
const codexEntries = (world: World) => Object.entries((world.codexKinds ?? {}) as Record<string, CodexEntry>).concat(Object.entries((world.codexResources ?? {}) as Record<string, CodexEntry>), Object.entries((world.codexTechniques ?? {}) as Record<string, CodexEntry>));
export function codexEchoes(before: World, person: string, terms: ActionTerms) {
  const text = terms.object + ' ' + (terms.wording ?? '');
  const own = new Set([...phrases(text)]), ownGrams = new Set<string>();
  const tokens = words(text).filter(word => !stopwords.has(word));
  for (let index = 0; index + gateThresholds.codexNameWords <= tokens.length; index++) ownGrams.add(tokens.slice(index, index + gateThresholds.codexNameWords).join(' '));
  const hits: string[] = [];
  const referenced = terms.place && placeVerbs.has(terms.verb) ? before.places?.[terms.place] : undefined;
  const refs = references(before, person, terms);
  // A gram inside the name of something referenced (a place's name is often its kind's) is part of that reference.
  const content = (text: string) => ' ' + words(text).filter(word => !stopwords.has(word)).join(' ') + ' ';
  const referencedNames = refs.names.map(content);
  const inReference = (gram: string) => { const core = content(gram); return core.trim().length > 0 && referencedNames.some(name => name.includes(core)); };
  // Wave 13: naming a technique (or its product) is how residents name what they make; the `techniqueEcho` gate measures
  // whether initiatives collapse onto those names, so a name gram inside one is not counted here.
  const techniqueNames = Object.values(before.codexTechniques ?? {}).flatMap(item => [item.name, ...(item.product ? [item.product.replace(/-/g, ' '), before.codexResources?.[item.product]?.name ?? ''] : [])]).map(content);
  const ofTechnique = (gram: string) => { const core = content(gram); return core.trim().length > 0 && techniqueNames.some(name => name.includes(core)); };
  for (const [id, entry] of codexEntries(before)) {
    if (refs.entries.has(id)) continue;
    if (!referenced) for (const gram of nameGrams(entry.name)) if (ownGrams.has(gram) && !inReference(gram) && !ofTechnique(gram)) hits.push('name:' + gram);
    if (entry.description) for (const gram of phrases(entry.description)) if (own.has(gram) && !inReference(gram)) hits.push('codex:' + gram);
  }
  for (const rule of Object.values(before.settlementRules ?? {})) {
    if (rule.engineDefault || rule.parties.includes(person) || revisingVerbs.has(terms.verb) || rule.places.some(id => refs.places.has(id))) continue;
    for (const gram of phrases(rule.text)) if (own.has(gram) && !inReference(gram)) hits.push('rule:' + gram);
  }
  // A phrase that names a person or household ("Cato's household") is a reference to someone, not borrowed wording.
  const named = (hit: string) => hit.slice(hit.indexOf(':') + 1).split(' ').some(word => nameWords(before).has(word));
  return [...new Set(hits)].filter(hit => !named(hit));
}
/** Words of people's and households' names (lowercased), excluding the generic word "household". */
function nameWords(world: World) {
  const out = new Set<string>();
  for (const person of Object.values(world.people ?? {})) for (const word of words(person.name)) out.add(word);
  for (const house of Object.values(world.households ?? {})) for (const word of words(house.name)) if (word !== 'household' && word !== 's') out.add(word);
  return out;
}

// ---------------------------------------------------------------- the per-run gates

/** What the world wrote and residents built by year 50 (soft: the world can pass it by writing variants). */
function placeVariety(run: GateRun) {
  const world = stateAt(run, gateThresholds.diversityYear);
  if (!world) return null;
  const places = Object.values(world.places ?? {}).filter(place => standing(place) && residentBuilt(place));
  const kinds = places.map(place => placeKind(world, place));
  return { places: places.length, families: new Set(places.map(place => familyOf(world, place))).size, kinds: new Set(kinds).size, topKindShare: round(topShare(kinds)) };
}
const placeVarietyPass = (value: NonNullable<ReturnType<typeof placeVariety>>) => value.families >= gateThresholds.renderFamilies && value.kinds >= gateThresholds.kinds && value.topKindShare <= gateThresholds.maxKindShare;

function production(run: GateRun) {
  const era = gateThresholds.productionEra;
  if (yearOf(run.world) < (era + 1) * eraYears) return null;
  const places = Object.values(run.world.places ?? {}) as PlaceV4[];
  const recorded = places.some(place => place.produced !== undefined);
  const outputs = new Set<string>();
  for (const place of places) if (residentBuilt(place)) for (const [resource, amount] of Object.entries(place.produced?.[String(era)] ?? {})) if (resource !== 'food' && (amount ?? 0) > 0) outputs.add(resource);
  return { recorded, outputs: [...outputs].sort() };
}

export function silentStalls(world: World) {
  const now = yearOf(world) + (world.settlement?.clock.season ?? 0) / 4;
  const out: { place: string; name: string; planned: number; years: number }[] = [];
  for (const place of Object.values(world.places ?? {})) {
    const planned = place.history.find(line => line.kind === 'planned');
    if (!planned) continue;
    const from = planned.year + planned.season / 4;
    const project = place.project ? world.settlementProjects?.[place.project] : undefined;
    const started = project?.started ? project.started.year + project.started.season / 4 : null;
    const until = place.status === 'planned' ? now : started ?? (() => { const next = place.history.find(line => line !== planned && line.kind !== 'planned'); return next ? next.year + next.season / 4 : now; })();
    const stallLine = place.history.some(line => (line.kind as string) === 'stalled' && line.year + line.season / 4 >= from);
    if (until - from > gateThresholds.stallYears && !stallLine) out.push({ place: place.id, name: place.name, planned: planned.year, years: round(until - from, 2) });
  }
  return out;
}

function agency(run: GateRun) {
  const s = run.world.settlement!;
  const tally_ = Object.values(s.triggers ?? {});
  const wakes = tally_.reduce((sum, item) => sum + item.wakes, 0), changed = tally_.reduce((sum, item) => sum + item.changed, 0);
  const people = Object.values(run.world.people ?? {});
  const now = yearOf(run.world);
  const adultYears = new Map<number, number>(), counts = new Map<number, number>();
  for (const person of people) {
    const start = Math.max(person.born + adultAge, 0), end = Math.min(person.died ?? person.left ?? now, now);
    if (end > start) adultYears.set(person.generation ?? 1, (adultYears.get(person.generation ?? 1) ?? 0) + end - start);
  }
  for (const item of initiativesOf(run)) { const generation = run.world.people?.[item.person]?.generation ?? 1; counts.set(generation, (counts.get(generation) ?? 0) + 1); }
  const rate = (generation: number) => (counts.get(generation) ?? 0) / (adultYears.get(generation) ?? 1);
  const later = [...adultYears].filter(([generation, years]) => generation > 1 && years >= gateThresholds.minAdultYears).map(([generation]) => generation).sort();
  const ratios = Object.fromEntries(later.map(generation => [generation, rate(1) ? round(rate(generation) / rate(1)) : 0]));
  return { changedShare: wakes ? round(changed / wakes) : null, wakes, generation1Rate: round(rate(1), 4), ratios, measured: later.length > 0 };
}

/** Constitutional changes the residents made (H1): adopted changes to the decision procedure. */
export function constitutionalChanges(world: World) {
  const constitution = (world.settlement as (World['settlement'] & { constitution?: Constitution }) | undefined)?.constitution;
  return (constitution?.history ?? []).filter(item => item.rule || item.thread).map(item => item.rule ?? item.thread!);
}
function institutions(run: GateRun) {
  if (yearOf(run.world) < eraYears) return null;
  const world = run.world, rules = Object.values(world.settlementRules ?? {}) as RuleV4[];
  const counting = rules.filter(rule => !rule.engineDefault && (rule.compile?.status ? rule.compile.status === 'accepted' : !!rule.compiled && rule.parties.every(id => rule.compiled!.acceptedBy.includes(id))))
    .filter(rule => (rule.applied ?? []).some(item => item.effect.startsWith('stock_move') || item.effect.startsWith('seat_') || item.effect.startsWith('constitution') || (item.effect === 'access' && !isStore(world, item.place ? world.places?.[item.place] : undefined))
      // Wave 10 (profile v12): hands a rule put to work at a workplace, or upkeep it shared, count when some was given.
      || ((item.effect === 'labour' || item.effect === 'upkeep') && (item.amount ?? 0) > 0)));
  // Distinct: two rules with the same kind, the same effects on the same holders are one institution written twice.
  // Wave 10: an effect's place counts too (hands committed to two workplaces, or two places' upkeep shared, are two institutions).
  const shape = (rule: RuleV4) => rule.kind + '|' + (rule.compiled?.effects ?? []).map(effect => [effect.kind, (effect as { from?: string | null }).from ?? '', (effect as { to?: string | null }).to ?? '', (effect as { resource?: string | null }).resource ?? '',
    (effect as { place?: string | null }).place ?? ''].join(':')).sort().join('+');
  const distinct = [...new Map(counting.map(rule => [shape(rule), rule.id])).values()];
  return { logged: rules.some(rule => rule.applied !== undefined), rules: counting.map(rule => rule.id), distinct, constitutional: constitutionalChanges(world) };
}
const institutionsPass = (value: NonNullable<ReturnType<typeof institutions>>) => value.distinct.length >= gateThresholds.institutions || value.constitutional.length > 0;

function economySane(run: GateRun) {
  const world = run.world, monitor = monitorOf(world);
  const living = Object.values(world.people ?? {}).filter(person => person.alive).length;
  const food = Object.values(world.households ?? {}).reduce((sum, house) => sum + (house.stocks.food ?? 0), 0);
  const totals = Object.values(world.households ?? {}).flatMap(house => Object.values(house.stocks));
  const finite = totals.every(value => Number.isFinite(value) && value >= 0) && Number.isFinite(food);
  const breaches = monitor?.breaches ?? [];
  const uncorrected = breaches.filter(item => !item.corrected);
  return { monitored: !!monitor, breaches: breaches.length, uncorrected: uncorrected.length, foodPerPerson: living ? round(food / living, 2) : null, finite };
}

type Shortfalls = (world: World, household: string) => { kind: string; severity: number }[];
function distinctAgents(run: GateRun, shortfallsOf: Shortfalls = householdShortfalls) {
  const items = initiativesOf(run), world = run.world;
  // Action mixes: verbs x produced kinds x party size, per resident with enough initiatives.
  const mixes = new Map<string, string[]>();
  for (const item of items) mixes.set(item.person, [...(mixes.get(item.person) ?? []), choiceOf(world, item) + '|' + Math.min(item.terms.people.length, 3)]);
  const active = [...mixes].filter(([, list]) => list.length >= gateThresholds.minInitiativesPerResident);
  const distances: number[] = [];
  for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) distances.push(weightedDistance(tally(active[i][1]), tally(active[j][1])));
  // Citations: the why must point at the resident's own values, memories, traits or relationships.
  const cited = items.filter(item => citesOwn(item.before.people?.[item.person] ?? world.people?.[item.person], item.why)).length;
  // Temperament x shortfall: residents of different temperament, same top shortfall, same year: did they choose differently?
  let comparable = 0, differ = 0;
  const top = (item: Initiative) => {
    const person = item.before.people?.[item.person];
    if (!person) return null;
    const shortfalls = shortfallsOf(item.before, person.household);
    return shortfalls.length ? [...shortfalls].sort((a, b) => b.severity - a.severity)[0].kind : null;
  };
  const tops = items.map(item => ({ item, short: top(item), temperament: item.before.people?.[item.person]?.temperament ?? '' }));
  for (let i = 0; i < tops.length; i++) for (let j = i + 1; j < tops.length; j++) {
    const a = tops[i], b = tops[j];
    if (!a.short || a.short !== b.short || a.item.year !== b.item.year || a.item.person === b.item.person || a.temperament === b.temperament) continue;
    comparable++;
    if (choiceOf(world, a.item) !== choiceOf(world, b.item)) differ++;
  }
  return { residents: active.length, meanMixDistance: distances.length ? round(mean(distances)) : null, initiatives: items.length, cited, citedShare: items.length ? round(cited / items.length) : null,
    withWhy: items.filter(item => item.why).length, comparable, differ, differShare: comparable ? round(differ / comparable) : null };
}
const norm = (text: string) => words(text).join(' ');
export function citesOwn(person: Person | undefined, why: Why) {
  const cite = why?.cites, ref = norm(cite?.ref ?? '');
  if (!person || !cite || !ref) return false;
  const has = (texts: (string | undefined)[]) => texts.some(text => { const own = norm(text ?? ''); return !!own && (own === ref || own.includes(ref) || ref.includes(own)); });
  const memory = person.memory;
  switch (cite.kind) {
    case 'value': return has(person.values);
    case 'temperament': return has([person.temperament]);
    case 'trait': return !!person.traits && (Object.hasOwn(person.traits, cite.ref ?? '') || has(Object.keys(person.traits)) || has(Object.values(person.traits)));
    case 'memory': case 'note': return has([...memory.notes.map(note => note.text), ...memory.events, ...memory.openMatters]);
    case 'promise': return has([...(memory.promises ?? []).map(item => item.text), ...memory.notes.filter(note => note.kind === 'promise').map(note => note.text)]);
    case 'relationship': return Object.hasOwn(memory.relationships, cite.ref ?? '');
    case 'handover': return !!memory.handover && has([memory.handover.message, ...memory.handover.promises, ...memory.handover.values]);
    default: return false;
  }
}

/** Prompt echo and codex echo (H4), counted separately and combined (an initiative counts once in the combined share). */
export function echo(run: GateRun) {
  const corpus = new Set(promptCorpus(run.world, run.scenes ?? [], run.corpus ?? []).flatMap(text => [...phrases(text)]));
  const items = initiativesOf(run);
  const scored = items.map(item => ({ item, prompt: echoes(item.terms.object + ' ' + (item.terms.wording ?? ''), corpus), codex: codexEchoes(item.before, item.person, item.terms) }));
  const top = (hits: string[]) => [...tally(hits)].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([phrase, count]) => phrase + ' ×' + count);
  const prompt = scored.filter(entry => entry.prompt.length), codex = scored.filter(entry => entry.codex.length), either = scored.filter(entry => entry.prompt.length || entry.codex.length);
  const share = (list: unknown[]) => items.length ? round(list.length / items.length) : null;
  return { initiatives: items.length, promptEchoed: prompt.length, codexEchoed: codex.length, echoed: either.length,
    promptShare: share(prompt), codexShare: share(codex), share: share(either),
    promptTop: top(prompt.flatMap(entry => entry.prompt)), codexTop: top(codex.flatMap(entry => entry.codex)) };
}

// ---------------------------------------------------------------- duplicate agreements (wave 3)

/** Content words of an agreement (stopwords and glue dropped, plurals folded), as the engine's A15 compares them. */
const agreementWords = (text: string) => new Set(words(text).filter(word => word.length > 2 && !stopwords.has(word)).map(singular));
/**
 * Agreements and customs residents wrote that restate an earlier one among the same households (content-word Jaccard at
 * least `duplicateSimilarity`), whether or not it is still in force; and how many compiled to nothing enforceable.
 */
export function duplicateAgreements(world: World) {
  const houses = (people: string[]) => [...new Set(people.map(id => world.people?.[id]?.household).filter(Boolean))].sort().join('|');
  const rules = Object.values(world.settlementRules ?? {}).filter(rule => !rule.engineDefault && (rule.kind === 'agreement' || rule.kind === 'custom'))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const duplicates: { rule: string; of: string; similarity: number }[] = [];
  rules.forEach((rule, index) => {
    const mine = agreementWords(rule.text), parties = houses(rule.parties);
    let best: { of: string; similarity: number } | null = null;
    for (const earlier of rules.slice(0, index)) {
      if (houses(earlier.parties) !== parties) continue;
      const theirs = agreementWords(earlier.text), shared = [...mine].filter(word => theirs.has(word)).length;
      const similarity = round(shared / Math.max(1, new Set([...mine, ...theirs]).size));
      if (similarity >= gateThresholds.duplicateSimilarity && (!best || similarity > best.similarity)) best = { of: earlier.id, similarity };
    }
    if (best) duplicates.push({ rule: rule.id, ...best });
  });
  const empty = rules.filter(rule => (rule as RuleV4).compile?.status === 'empty').length;
  return { agreements: rules.length, duplicates: duplicates.length, share: rules.length ? round(duplicates.length / rules.length) : 0, emptyCompiled: empty, examples: duplicates.slice(0, 5) };
}

// ---------------------------------------------------------------- population (wave 3)

const living = (world: World) => Object.values(world.people ?? {}).filter(person => person.alive).length;
const householdFood = (world: World) => Object.values(world.households ?? {}).reduce((sum, house) => sum + (house.stocks.food ?? 0), 0);
/**
 * The run's demography for the report's first lines and the population gate: living people at the start and the end,
 * household food per living person at the start of each year, deaths and departures by recorded cause, households left
 * empty, and the disasters (world events of `disasterSeverity` or more) with the deaths in their year and the next.
 */
export function populationOf(run: GateRun) {
  const t = gateThresholds, first = run.scenes?.[0]?.state;
  const founders = first ? living(first) : Object.values(run.world.people ?? {}).filter(person => person.born <= 0 && (person.died === null || person.died >= 0) && !person.parents.length).length;
  const years = yearOf(run.world) + (run.world.settlement?.clock.season ?? 0) / 4, end = living(run.world);
  const food: { year: number; living: number; foodPerPerson: number | null }[] = [];
  for (let year = 0; year <= Math.floor(years); year++) {
    const state = year === 0 && first ? first : stateAt(run, year);
    if (!state) break;
    const people = living(state);
    food.push({ year, living: people, foodPerPerson: people ? round(householdFood(state) / people, 2) : null });
  }
  const deaths: Record<string, number> = {}, departures: Record<string, number> = {}, deathYears: number[] = [];
  let recorded = false;
  for (const scene of run.scenes ?? []) for (const event of scene.events ?? []) {
    const died = event.title?.endsWith(' died'), left = event.title?.endsWith(' left the settlement');
    if (!died && !left) continue;
    recorded = true;
    const cause = (event.detail ?? '').split(', aged')[0].replace(/\.$/, '').trim() || 'unrecorded';
    if (died) { deaths[cause] = (deaths[cause] ?? 0) + 1; deathYears.push(Math.floor((event.minute ?? scene.minute) / 4)); } else departures[cause] = (departures[cause] ?? 0) + 1;
  }
  if (!recorded) for (const person of Object.values(run.world.people ?? {})) {
    if (person.died !== null && !person.alive) { deaths.unrecorded = (deaths.unrecorded ?? 0) + 1; deathYears.push(person.died); }
    else if (person.left !== undefined && person.left !== null) departures.unrecorded = (departures.unrecorded ?? 0) + 1;
  }
  const households = Object.values(run.world.households ?? {}).filter(house => house.members.length);
  const emptied = households.filter(house => !house.members.some(id => run.world.people?.[id]?.alive)).map(house => house.name);
  const disasters = Object.values(run.world.settlementEvents ?? {}).filter(event => event.severity >= t.disasterSeverity)
    .map(event => ({ id: event.id, kind: event.kind, year: event.year, deaths: deathYears.filter(year => year === event.year || year === event.year + 1).length }));
  const loss = Math.max(0, founders - end), disasterDeaths = new Set(disasters.flatMap(item => [item.year, item.year + 1]));
  const explained = loss > 0 && deathYears.filter(year => disasterDeaths.has(year)).length >= loss * t.disasterShare;
  return { years: round(years, 2), start: founders, end, share: founders ? round(end / founders) : null, food, deaths, departures, households: households.length, emptied, disasters, explained,
    lastFoodPerPerson: food.at(-1)?.foodPerPerson ?? null };
}
/**
 * The report's first lines for a run: whether it starved or collapsed, living people start to end, household food per
 * person over time, deaths and departures by cause, and households left empty. `shortShare` is the share of years short of food.
 */
export function readablePopulation(value: ReturnType<typeof populationOf>, shortShare: number | null) {
  const t = gateThresholds;
  const collapsed = value.share !== null && value.share < t.populationShare && !value.explained;
  const flags = [collapsed ? 'COLLAPSED' : '', shortShare !== null && shortShare > t.starvingShortShare ? 'STARVING' : '', value.emptied.length ? 'HOUSEHOLDS EMPTIED' : ''].filter(Boolean);
  const step = value.years > 50 ? 10 : 5;
  const food = value.food.filter(item => item.year % step === 0 || item === value.food.at(-1)).map(item => 'y' + item.year + ' ' + (item.foodPerPerson ?? '–') + ' (' + item.living + ')').join(', ');
  const tally = (record: Record<string, number>) => Object.entries(record).sort((a, b) => b[1] - a[1]).map(([cause, count]) => cause + ' ×' + count).join(', ') || 'none';
  return [(flags.length ? flags.join(', ') : 'alive') + ': ' + value.start + ' → ' + value.end + ' living' + (value.share === null ? '' : ' (' + Math.round(value.share * 100) + '%)') + ' by year ' + value.years +
      (shortShare === null ? '' : ', short of food in ' + Math.round(shortShare * 100) + '% of years') + (value.explained ? ', loss explained by disasters: ' + value.disasters.map(item => item.kind + ' y' + item.year).join(', ') : ''),
    'food per person (household stocks, living) ' + food,
    'deaths: ' + tally(value.deaths) + '; departures: ' + tally(value.departures) + '; households emptied: ' + value.emptied.length + ' of ' + value.households + (value.emptied.length ? ' (' + value.emptied.join(', ') + ')' : '')];
}
/** The population gate's measure: null (not measured) until year `populationYears`, unless the run has already collapsed. */
function populationGate(run: GateRun) {
  const value = populationOf(run), t = gateThresholds;
  if (value.share === null) return null;
  return value.years >= t.populationYears || value.share < t.populationShare ? value : null;
}
const populationPass = (value: NonNullable<ReturnType<typeof populationGate>>) => (value.share ?? 0) >= gateThresholds.populationShare || value.explained;

// ---------------------------------------------------------------- politics (opposition between households)

/** Beats that are opposition between households, not just activity: blocs formed in split threads, and revolts or reforms someone declined. */
export const oppositionBeats = new Set(['faction', 'coalition', 'revolt', 'reform']);
/** Threads where households took opposite sides: a proposer's or acceptor's household against a decliner's or counterer's. */
export function splitThreads(world: World) {
  const people = world.people ?? {};
  return Object.values(world.threads ?? {}).filter(thread => {
    const sides = new Map<string, Set<number>>();
    const side = (id: string, value: number) => { const house = people[id]?.household; if (house) sides.set(house, new Set([...(sides.get(house) ?? []), value])); };
    side(thread.proposer, 1);
    for (const [id, reply] of Object.entries(thread.responses)) if (id !== thread.proposer) side(id, reply === 'accept' ? 1 : reply === 'decline' || reply === 'counter' ? -1 : 0);
    const forHouses = [...sides].filter(([, values]) => values.has(1)).map(([house]) => house);
    const againstHouses = [...sides].filter(([, values]) => values.has(-1)).map(([house]) => house);
    return forHouses.some(house => againstHouses.some(other => other !== house));
  }).map(thread => thread.id);
}
function politics(run: GateRun, beats: Beat[]) {
  const split = splitThreads(run.world);
  const opposed = beats.filter(item => item.category === 'politics' && oppositionBeats.has(item.kind));
  return { label: run.label, seed: run.seed, splitThreads: split.length, opposition: [...new Set(opposed.map(item => item.kind))].sort(),
    pass: split.length >= gateThresholds.politicsSplitThreads || opposed.length > 0 };
}

// ---------------------------------------------------------------- fallbacks (H3)

/**
 * How often each Law fallback decided the outcome of its kind (`settlement.fallbacks`, written by `countFallback`). A
 * row whose default decides more than `fallbackShare` of its outcomes means "agents decide" is really "the default decides".
 */
export function fallbackShares(world: World) {
  const tallies = (world.settlement as (World['settlement'] & { fallbacks?: Record<string, FallbackTally> }) | undefined)?.fallbacks;
  if (!tallies) return null;
  return Object.fromEntries(Object.entries(tallies).sort().map(([row, item]) => [row, { fired: item.fired, outcomes: item.outcomes, share: item.outcomes ? round(item.fired / item.outcomes) : 0,
    agentsReported: item.outcomes > item.fired }]));
}

// ---------------------------------------------------------------- cross-run gates

/** Distance between two societies on kinds, rules and institutions (Jaccard per facet, averaged). */
export function societyDistance(a: World, b: World) {
  const facets = (world: World) => {
    const kinds = Object.values(world.places ?? {}).filter(place => standing(place) && residentBuilt(place)).map(place => placeKind(world, place));
    const rules = (Object.values(world.settlementRules ?? {}) as RuleV4[]).filter(rule => rule.end === null && !rule.engineDefault)
      .map(rule => rule.kind + ':' + (rule.terms ? rule.terms.who + '/' + rule.terms.share : '') + ':' + (rule.compiled?.effects.map(effect => effect.kind).sort().join('+') ?? ''));
    const founding = new Set(['seat-1', 'seat-2', 'seat-3', 'seat-4']);
    const institutions = [
      ...Object.keys(world.settlement?.seats ?? {}).filter(id => !founding.has(id)).map(() => 'seat:new'),
      ...(Object.values(world.settlementRules ?? {}) as RuleV4[]).filter(rule => !rule.engineDefault && ['custom', 'role', 'agreement', 'succession'].includes(rule.kind))
        .map(rule => 'inst:' + rule.kind + ':' + (rule.compiled?.effects.map(effect => effect.kind).sort().join('+') ?? '')),
      ...Object.values(world.people ?? {}).filter(person => person.alive && person.roles.length).map(person => 'roles:' + Math.min(person.roles.length, 3)),
    ];
    return { kinds, rules, institutions };
  };
  const x = facets(a), y = facets(b);
  return round((jaccard(x.kinds, y.kinds) + jaccard(x.rules, y.rules) + jaccard(x.institutions, y.institutions)) / 3);
}

const gate = (target: string, value: unknown, pass: boolean | null, note?: string, severity: GateSeverity = 'hard'): Gate => ({ target, value, pass, severity, ...(note ? { note } : {}) });
/** Combines per-run results: FAIL if any run fails; NOT MEASURED only if no run reached the era (and none failed). */
function perRun<T>(runs: GateRun[], target: string, measure: (run: GateRun) => T | null, ok: (value: T) => boolean, explain?: (value: T) => string | undefined, severity: GateSeverity = 'hard'): Gate {
  const values = runs.map(run => ({ label: run.label, value: measure(run) }));
  const measured = values.filter((entry): entry is { label: string; value: T } => entry.value !== null);
  if (!measured.length) return gate(target, values, null, 'not measured: no run reached the era this gate needs', severity);
  const failing = measured.filter(entry => !ok(entry.value));
  const notes = failing.map(entry => explain?.(entry.value)).filter(Boolean);
  return gate(target, values, failing.length === 0, failing.length ? failing.map(entry => entry.label).join(', ') + ' failed' + (notes.length ? ': ' + [...new Set(notes)].join('; ') : '') : measured.length < values.length ? 'some runs did not reach the era' : undefined, severity);
}

/** `shortfalls` defaults to Stream A's householdShortfalls (tests inject a fixed one). */
export const societyGateNames = ['diversity', 'treadmill', 'placeVariety', 'residentProduction', 'noSilentStalls', 'agencyChanges', 'agencyGenerations', 'institutionsMatter', 'politics', 'divergence', 'founderSwap', 'economySane',
  'distinctMixes', 'citesOwnValues', 'temperamentMatters', 'noPromptEcho', 'noEcho', 'fallbacks', 'beats', 'duplicateAgreements', 'population', 'techniqueEcho'] as const;
export type SocietyGates = Record<typeof societyGateNames[number], Gate>;
export function societyGates(runs: GateRun[], options: { shortfalls?: Shortfalls } = {}): SocietyGates {
  const t = gateThresholds;
  const agents = new Map<GateRun, ReturnType<typeof distinctAgents>>();
  const distinctAgents_ = (run: GateRun) => { if (!agents.has(run)) agents.set(run, distinctAgents(run, options.shortfalls)); return agents.get(run)!; };
  const baselines = runs.filter(run => run.arm === 'baseline'), variants = runs.filter(run => run.arm === 'variant');
  const pairs: { a: string; b: string; distance: number }[] = [];
  for (let i = 0; i < baselines.length; i++) for (let j = i + 1; j < baselines.length; j++) if (baselines[i].seed !== baselines[j].seed)
    pairs.push({ a: baselines[i].label, b: baselines[j].label, distance: societyDistance(baselines[i].world, baselines[j].world) });
  const across = variants.flatMap(variant => baselines.map(base => societyDistance(variant.world, base.world)));
  const beatRuns = baselines.map(run => ({ label: run.label, seed: run.seed, beats: detectBeats(run.world) }));
  const beatKinds = new Set(beatRuns.flatMap(run => run.beats.map(item => item.kind)));
  const political = beatRuns.some(run => run.beats.some(item => item.category === 'politics'));
  const seeds = new Set(beatRuns.map(run => run.seed)).size;
  const politicsBySeed = baselines.map(run => politics(run, beatRuns.find(item => item.label === run.label)?.beats ?? []));
  const opposedSeeds = new Set(politicsBySeed.filter(item => item.pass).map(item => item.seed)).size;
  const fallbackRuns = runs.map(run => ({ label: run.label, shares: fallbackShares(run.world) }));
  const overShare = fallbackRuns.flatMap(run => Object.entries(run.shares ?? {}).filter(([, item]) => item.share > t.fallbackShare).map(([row, item]) => run.label + ' ' + row + ' ' + Math.round(item.share * 100) + '%' + (item.agentsReported ? '' : ' (no agent-decided outcomes reported)')));
  return {
    diversity: perRun(runs, "residents' choices: ≥" + t.choiceClusters + ' effective verb × target clusters (over ≥' + t.choiceMinInitiatives + ' initiatives)', choices, value => value.effective >= t.choiceClusters,
      value => value.effective + ' effective clusters of ' + value.distinct + '; top ' + value.top.slice(0, 3).join(', ')),
    techniqueEcho: perRun(runs, 'techniques named in ≤' + t.techniqueNamingShare * 100 + '% of initiatives, no technique-named cluster >' + t.techniqueClusterShare * 100 + '%, ≥' + t.choiceClusters + ' effective clusters (runs with techniques)', techniqueEchoOf,
      value => value.pass, value => value.naming + ' of ' + value.initiatives + ' name a technique; top ' + value.topNaming.slice(0, 2).join(', ') + '; ' + value.effective + ' effective clusters'),
    treadmill: perRun(runs, 'no verb × target cluster >' + t.treadmillShare * 100 + '% of initiatives in any ' + t.treadmillYears + '-year window (≥' + t.treadmillMinInitiatives + ' initiatives)', treadmill,
      value => !value.worst || value.worst.share <= t.treadmillShare, value => value.worst ? value.worst.cluster + ' ' + value.worst.count + ' of ' + value.worst.of + ' from year ' + value.worst.from : undefined),
    placeVariety: perRun(runs, '≥' + t.renderFamilies + ' render families and ≥' + t.kinds + ' physically distinct kinds by year ' + t.diversityYear + '; no kind >' + t.maxKindShare * 100 + '% of standing places (world-written: soft)',
      placeVariety, placeVarietyPass, value => value.families + ' families, ' + value.kinds + ' kinds, top kind ' + Math.round(value.topKindShare * 100) + '%', 'soft'),
    residentProduction: perRun(runs, '≥' + t.nonFoodOutputs + ' non-food outputs from resident-built places in era ' + (t.productionEra + 1) + ' (regrowth excluded; scenario-dependent: soft)',
      production, value => value.outputs.length >= t.nonFoodOutputs, value => value.recorded ? value.outputs.length + ' outputs' : 'no production record (Place.produced)', 'soft'),
    noSilentStalls: perRun(runs, 'no place planned >' + t.stallYears + ' years without a stall line', run => silentStalls(run.world), value => value.length === 0, value => value.length + ' silent stalls'),
    agencyChanges: perRun(runs, '≥' + t.changedShare * 100 + '% of resident calls change state', run => agency(run).changedShare, value => value >= t.changedShare),
    agencyGenerations: perRun(runs, 'initiatives per living adult per generation ≥' + t.generationRatio * 100 + '% of generation 1',
      run => { const value = agency(run); return value.measured ? value : null; }, value => Object.values(value.ratios).every(ratio => ratio >= t.generationRatio), value => JSON.stringify(value.ratios)),
    institutionsMatter: perRun(runs, '≥' + t.institutions + ' distinct accepted compiled institutions (other than store access) changed stocks, seats, access, hands or upkeep, or ≥1 constitutional change', institutions, institutionsPass,
      value => !value.logged && !value.constitutional.length ? 'no rule application log (SettlementRule.applied)' : value.distinct.length + ' distinct institutions with effects, ' + value.constitutional.length + ' constitutional changes'),
    politics: seeds >= t.politicsMinSeeds
      ? gate('opposition between households (≥' + t.politicsSplitThreads + ' split threads, or a faction, revolt or reform someone declined) in ≥' + t.politicsSeedShare * 100 + '% of seeds', politicsBySeed,
        opposedSeeds >= Math.max(1, Math.ceil(seeds * t.politicsSeedShare)), opposedSeeds + ' of ' + seeds + ' seeds show opposition')
      : gate('opposition between households in ≥' + t.politicsSeedShare * 100 + '% of seeds', politicsBySeed, null, 'not measured: fewer than ' + t.politicsMinSeeds + ' seeds'),
    divergence: pairs.length ? gate('pairwise cross-seed distance on kinds, rules and institutions ≥' + t.divergence, pairs, pairs.every(pair => pair.distance >= t.divergence))
      : gate('pairwise cross-seed distance ≥' + t.divergence, pairs, null, 'not measured: fewer than two seeds'),
    founderSwap: variants.length && pairs.length ? gate('a founder swap moves the society more than two baselines differ', { variant: round(mean(across)), baselines: round(mean(pairs.map(pair => pair.distance))) }, mean(across) > mean(pairs.map(pair => pair.distance)))
      : gate('a founder swap moves the society more than two baselines differ', null, null, 'not measured: no variant arm or fewer than two seeds'),
    economySane: perRun(runs, 'food per person and resource totals inside monitor bounds, or a correction fired', economySane, value => value.monitored && value.finite && value.uncorrected === 0,
      value => !value.monitored ? 'no economy monitor (settlement.monitor)' : value.uncorrected + ' uncorrected breaches'),
    distinctMixes: perRun(runs, "residents' action mixes differ pairwise ≥" + t.actionMixDistance + ' on average', run => distinctAgents_(run), value => value.meanMixDistance !== null && value.meanMixDistance >= t.actionMixDistance,
      value => value.meanMixDistance === null ? 'fewer than two residents with ' + t.minInitiativesPerResident + '+ initiatives' : 'mean distance ' + value.meanMixDistance),
    citesOwnValues: perRun(runs, '≥' + t.citedShare * 100 + "% of initiatives cite the resident's own values or memories", run => { const value = distinctAgents_(run); return value.initiatives ? value : null; },
      value => (value.citedShare ?? 0) >= t.citedShare, value => value.withWhy ? value.cited + ' of ' + value.initiatives + ' cite their own' : 'no why recorded on initiatives'),
    temperamentMatters: perRun(runs, 'different temperaments facing the same shortfall choose differently in ≥' + t.temperamentDiffers * 100 + '% of comparable cases',
      run => yearOf(run.world) >= eraYears || distinctAgents_(run).comparable ? distinctAgents_(run) : null, value => (value.differShare ?? 0) >= t.temperamentDiffers,
      value => value.comparable ? value.differ + ' of ' + value.comparable + ' differ' : 'no comparable cases'),
    noPromptEcho: perRun(runs, '≤' + t.echoShare * 100 + '% of initiatives reuse a ≥' + t.echoWords + '-word phrase of the prompt, feedback or scenario', run => { const value = echo(run); return value.initiatives ? value : null; },
      value => (value.promptShare ?? 0) <= t.echoShare, value => value.promptEchoed + ' of ' + value.initiatives + ' echo the prompt: ' + value.promptTop.join(', ')),
    noEcho: perRun(runs, '≤' + t.combinedEchoShare * 100 + '% of initiatives echo the prompt or the codex (a coined kind name, codex text, or a rule or custom someone else wrote)', run => { const value = echo(run); return value.initiatives ? value : null; },
      value => (value.share ?? 0) <= t.combinedEchoShare, value => value.echoed + ' of ' + value.initiatives + ' echo (prompt ' + value.promptEchoed + ', codex ' + value.codexEchoed + '): ' + [...value.codexTop, ...value.promptTop].slice(0, 6).join(', ')),
    fallbacks: fallbackRuns.some(run => run.shares)
      ? gate('no single Law fallback decides >' + t.fallbackShare * 100 + '% of the outcomes of its kind', fallbackRuns, overShare.length === 0, overShare.length ? overShare.join('; ') : undefined, 'soft')
      : gate('no single Law fallback decides >' + t.fallbackShare * 100 + '% of the outcomes of its kind', fallbackRuns, null, 'not measured: no fallback counts (settlement.fallbacks)', 'soft'),
    beats: seeds >= t.beatSeeds ? gate('across ' + seeds + ' seeds, ≥' + t.beatKinds + ' distinct beat types and ≥1 political beat', { kinds: [...beatKinds].sort(), political }, beatKinds.size >= t.beatKinds && political, undefined, 'soft')
      : gate('across 3 to 5 seeds, ≥' + t.beatKinds + ' distinct beat types and ≥1 political beat', { kinds: [...beatKinds].sort(), political }, null, 'not measured: fewer than ' + t.beatSeeds + ' seeds', 'soft'),
    duplicateAgreements: perRun(runs, '≤' + t.duplicateShare * 100 + '% of agreements and customs restate an earlier one among the same households (soft)', run => { const value = duplicateAgreements(run.world); return value.agreements ? value : null; },
      value => value.share <= t.duplicateShare, value => value.duplicates + ' of ' + value.agreements + ' restate an earlier one' + (value.examples[0] ? ' (e.g. ' + value.examples[0].rule + ' ≈ ' + value.examples[0].of + ')' : ''), 'soft'),
    population: perRun(runs, 'living people at year ' + t.populationYears + ' ≥' + t.populationShare * 100 + '% of the founders, unless a recorded disaster explains the loss (a collapse means the economy failed, not the agents)', populationGate, populationPass,
      value => value.start + ' → ' + value.end + ' living (' + Math.round((value.share ?? 0) * 100) + '%) by year ' + value.years + (value.emptied.length ? ', ' + value.emptied.length + ' households emptied' : '')),
  };
}
/** Hard society gates that failed: any one means a non-zero exit. Soft gates are reported, never fail the run. */
export const failedGates = (gates: Record<string, { pass: boolean | null; severity?: GateSeverity }>) => Object.entries(gates).filter(([, item]) => item.severity === 'hard' && item.pass === false).map(([name]) => name);
/** Soft gates that failed (reported beside the hard ones). */
export const softFailures = (gates: Record<string, { pass: boolean | null; severity?: GateSeverity }>) => Object.entries(gates).filter(([, item]) => item.severity === 'soft' && item.pass === false).map(([name]) => name);
