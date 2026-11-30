import type { Scene, World } from '../../packages/contracts/index.ts';
import type { ActionTerms, KindEntry, Person, Place, SettlementRule } from '../../packages/contracts/settlement.ts';
import { adultAge, eraYears } from '../../packages/contracts/settlement.ts';
import { detectBeats } from '../../packages/sim/settlement-beats.ts';
import { householdShortfalls } from '../../packages/sim/settlement-needs.ts';
import { loadProfile } from '../../packages/sim/settlement-profiles.ts';

// Stream G: the society gates of docs/plan-v3.md section 8.3. They measure what the residents built, decided and
// diverged on, not plumbing. Every hard gate FAILS a hollow run (one kind of place, one verb, echoed prompt text, ghost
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

/** The plan's thresholds (section 8.3). Test-side measurement settings, never read by the engine. */
export const gateThresholds = {
  diversityYear: 50, renderFamilies: 4, kinds: 6, maxKindShare: .35, maxVerbShare: .35,
  productionEra: 1, nonFoodOutputs: 3,
  stallYears: 2,
  changedShare: .5, generationRatio: .7, minAdultYears: 10,
  divergence: .4,
  actionMixDistance: .3, minInitiativesPerResident: 3, citedShare: .8, temperamentDiffers: .5,
  echoShare: .05, echoWords: 3,
  beatKinds: 6, beatSeeds: 3,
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

// ---------------------------------------------------------------- prompt echo

const stopwords = new Set(('a an the of to in on at for and or but with by from as is are be it its this that these those your you yours our we i my me their them they he she his her '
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
  const out: string[] = [...extra];
  const ref = world.settlement?.profile;
  try { out.push(...strings(loadProfile(ref?.id ?? 'default', ref?.version ?? '1'))); } catch { /* an unknown profile adds nothing */ }
  for (const person of Object.values(world.people ?? {})) out.push(...person.memory.feedback.map(item => unquote(item.text)));
  for (const scene of scenes) for (const event of scene.events ?? []) if (event.title?.startsWith('Feedback to')) out.push(unquote(event.detail ?? ''));
  for (const thread of Object.values(world.threads ?? {})) out.push(...thread.recent.filter(message => message.kind === 'engine').map(message => unquote(message.text)));
  for (const register of [world.codexKinds, world.codexResources, world.codexTechniques] as Record<string, { name: string; description?: string; createdBy: string }>[]) for (const entry of Object.values(register ?? {})) {
    if (entry.description) out.push(entry.description);
    if (entry.createdBy === 'founding') out.push(entry.name);
  }
  return out;
}
export function echoes(text: string, corpus: Set<string>) { return [...phrases(text)].filter(gram => corpus.has(gram)); }

// ---------------------------------------------------------------- the per-run gates

function diversity(run: GateRun) {
  const world = stateAt(run, gateThresholds.diversityYear);
  if (!world) return null;
  const places = Object.values(world.places ?? {}).filter(place => standing(place) && residentBuilt(place));
  const kinds = places.map(place => placeKind(world, place));
  const verbs = initiativesOf(run).filter(item => item.year < gateThresholds.diversityYear).map(item => item.terms.verb);
  return { places: places.length, families: new Set(places.map(place => familyOf(world, place))).size, kinds: new Set(kinds).size,
    topKindShare: round(topShare(kinds)), topVerbShare: round(topShare(verbs)), initiatives: verbs.length };
}
const diversityPass = (value: NonNullable<ReturnType<typeof diversity>>) => value.families >= gateThresholds.renderFamilies && value.kinds >= gateThresholds.kinds
  && value.topKindShare <= gateThresholds.maxKindShare && value.topVerbShare <= gateThresholds.maxVerbShare && value.initiatives > 0;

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

function institutions(run: GateRun) {
  if (yearOf(run.world) < eraYears) return null;
  const world = run.world, rules = Object.values(world.settlementRules ?? {}) as RuleV4[];
  const counting = rules.filter(rule => !rule.engineDefault && (rule.compile?.status ? rule.compile.status === 'accepted' : !!rule.compiled && rule.parties.every(id => rule.compiled!.acceptedBy.includes(id))))
    .filter(rule => (rule.applied ?? []).some(item => item.effect.startsWith('stock_move') || item.effect.startsWith('seat_') || (item.effect === 'access' && !isStore(world, item.place ? world.places?.[item.place] : undefined))));
  return { logged: rules.some(rule => rule.applied !== undefined), rules: counting.map(rule => rule.id) };
}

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

function promptEcho(run: GateRun) {
  const corpus = new Set(promptCorpus(run.world, run.scenes ?? [], run.corpus ?? []).flatMap(text => [...phrases(text)]));
  const items = initiativesOf(run);
  const echoed = items.map(item => ({ item, hits: echoes(item.terms.object + ' ' + (item.terms.wording ?? ''), corpus) })).filter(entry => entry.hits.length);
  const phrasesSeen = tally(echoed.flatMap(entry => entry.hits));
  return { initiatives: items.length, echoed: echoed.length, share: items.length ? round(echoed.length / items.length) : null,
    top: [...phrasesSeen].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([phrase, count]) => phrase + ' ×' + count) };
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
function perRun<T>(runs: GateRun[], target: string, measure: (run: GateRun) => T | null, ok: (value: T) => boolean, explain?: (value: T) => string | undefined): Gate {
  const values = runs.map(run => ({ label: run.label, value: measure(run) }));
  const measured = values.filter((entry): entry is { label: string; value: T } => entry.value !== null);
  if (!measured.length) return gate(target, values, null, 'not measured: no run reached the era this gate needs');
  const failing = measured.filter(entry => !ok(entry.value));
  const notes = failing.map(entry => explain?.(entry.value)).filter(Boolean);
  return gate(target, values, failing.length === 0, failing.length ? failing.map(entry => entry.label).join(', ') + ' failed' + (notes.length ? ': ' + [...new Set(notes)].join('; ') : '') : measured.length < values.length ? 'some runs did not reach the era' : undefined);
}

/** `shortfalls` defaults to Stream A's householdShortfalls (tests inject a fixed one). */
export const societyGateNames = ['diversity', 'residentProduction', 'noSilentStalls', 'agencyChanges', 'agencyGenerations', 'institutionsMatter', 'divergence', 'founderSwap', 'economySane',
  'distinctMixes', 'citesOwnValues', 'temperamentMatters', 'noPromptEcho', 'beats'] as const;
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
  return {
    diversity: perRun(runs, '≥' + t.renderFamilies + ' render families and ≥' + t.kinds + ' physically distinct kinds by year ' + t.diversityYear + '; no kind >' + t.maxKindShare * 100 + '% of standing places; no verb >' + t.maxVerbShare * 100 + '% of initiatives',
      diversity, diversityPass, value => value.families + ' families, ' + value.kinds + ' kinds, top kind ' + Math.round(value.topKindShare * 100) + '%, top verb ' + Math.round(value.topVerbShare * 100) + '%'),
    residentProduction: perRun(runs, '≥' + t.nonFoodOutputs + ' non-food outputs from resident-built places in era ' + (t.productionEra + 1) + ' (regrowth excluded)',
      production, value => value.outputs.length >= t.nonFoodOutputs, value => value.recorded ? value.outputs.length + ' outputs' : 'no production record (Place.produced)'),
    noSilentStalls: perRun(runs, 'no place planned >' + t.stallYears + ' years without a stall line', run => silentStalls(run.world), value => value.length === 0, value => value.length + ' silent stalls'),
    agencyChanges: perRun(runs, '≥' + t.changedShare * 100 + '% of resident calls change state', run => agency(run).changedShare, value => value >= t.changedShare),
    agencyGenerations: perRun(runs, 'initiatives per living adult per generation ≥' + t.generationRatio * 100 + '% of generation 1',
      run => { const value = agency(run); return value.measured ? value : null; }, value => Object.values(value.ratios).every(ratio => ratio >= t.generationRatio), value => JSON.stringify(value.ratios)),
    institutionsMatter: perRun(runs, '≥1 accepted compiled rule or institution (other than store access) changed stocks, seats or access', institutions, value => value.rules.length > 0,
      value => value.logged ? 'no rule applied an effect' : 'no rule application log (SettlementRule.applied)'),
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
    noPromptEcho: perRun(runs, '≤' + t.echoShare * 100 + '% of initiatives reuse a ≥' + t.echoWords + '-word phrase the model was shown', run => { const value = promptEcho(run); return value.initiatives ? value : null; },
      value => (value.share ?? 0) <= t.echoShare, value => value.echoed + ' of ' + value.initiatives + ' echo: ' + value.top.join(', ')),
    beats: seeds >= t.beatSeeds ? gate('across ' + seeds + ' seeds, ≥' + t.beatKinds + ' distinct beat types and ≥1 political beat', { kinds: [...beatKinds].sort(), political }, beatKinds.size >= t.beatKinds && political, undefined, 'soft')
      : gate('across 3 to 5 seeds, ≥' + t.beatKinds + ' distinct beat types and ≥1 political beat', { kinds: [...beatKinds].sort(), political }, null, 'not measured: fewer than ' + t.beatSeeds + ' seeds', 'soft'),
  };
}
/** Society gates (those with a severity) that failed: any one means a non-zero exit. */
export const failedGates = (gates: Record<string, { pass: boolean | null; severity?: GateSeverity }>) => Object.entries(gates).filter(([, item]) => item.severity && item.pass === false).map(([name]) => name);
