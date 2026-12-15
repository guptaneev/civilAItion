import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { World } from '../../packages/contracts/index.ts';
import { requestLimits } from '../../packages/contracts/index.ts';
import type { SettlementSetup } from '../../packages/contracts/settlement.ts';
import { buildServer } from '../../apps/server/index.ts';
import type { Store } from '../../packages/store/index.ts';
import { changeOneFounder, scenarioById } from '../../packages/scenarios/settlement-scenarios.ts';
import { objectClass } from '../../packages/sim/settlement-world.ts';
import { budgetConfig, eraStatus } from '../../packages/sim/settlement-budget.ts';
import type { Spend } from '../../packages/sim/settlement-budget.ts';
import { liveLikeUsage, settlementTransport } from '../fixtures/settlement.ts';
import { chattyAgents, jointAgents, studyAgents } from '../fixtures/settlement-study-agents.ts';
import { duplicateAgreements, failedGates, fallbackShares, populationOf, readablePopulation, societyGates, softFailures } from './settlement-gates.ts';
import { readableWallClock, speedProjections, targetResidentCalls, tokenColumns, tokenUse, wallClock } from './settlement-latency.ts';
import { defaultModels, settlementConcurrency } from '../../apps/server/settlement.ts';
import type { GateRun } from './settlement-gates.ts';
import { onlyPlan, parseModels, planFromEnvironment, usesPlan } from './plan-models.ts';
import type { PlanOptions } from '../../packages/agency/claude-plan.ts';
import type { SettlementModels } from '../../packages/contracts/settlement.ts';

// The settlement-v1 study runner: N seeds for Y years (plus repeats and change-one-founder variants), under an
// explicit total dollar cap it refuses to exceed. Offline by default with a fake transport; it makes live calls
// only with --live and an OPENAI_API_KEY. Reports the phase 3 and phase 4 gate metrics (and the phase 6 variant gate).

export type StudyOptions = {
  seeds: string[]; years: number; maxDollars: number; repeats: number; variantSeat: number | null; scenario: string; hazard?: SettlementSetup['hazard'];
  live: boolean; key?: string; transport?: typeof fetch; database?: string; parallel: boolean; narrator: boolean; log?: (line: string) => void;
  /** Offline only: which fake residents answer (the quiet study agents, the chatty live-like ones at about $0.0044 a call, or the chatty ones that also pledge to joint work on v15 views, W13b). */
  agents?: 'study' | 'chatty' | 'joint';
  /** Dollars per call used to project a century from the measured call rate (the live phase 3 average by default). */
  projectAt?: number;
  /** Server clock (tests). */
  clock?: () => number;
  /** Waits between retries of a run paused by a provider fault (tests shorten it). */
  retryMs?: number;
  /** Replay-verify each run at the end (default true). */
  verify?: boolean;
  /** Wave 10: per-purpose reasoning for live calls. Absent: the server's default for new live runs (wave 11: hybrid residents, low world calls). */
  reasoning?: SettlementSetup['reasoning'];
  /** Wave 10: a model for turns that only reply to routine threads (needs a pinned rate in the provider). */
  replyModel?: string;
  /** Per-purpose models; a Claude model runs on this machine's Claude plan (claude-plan.ts). */
  models?: Partial<SettlementModels>;
  plan?: PlanOptions;
  /** Wave 13: the behavior profile version every run records (absent: the current default). */
  profile?: string;
  /** Wave 13: offline runs are founded by the (fake) world as live runs are (absent: offline runs use the preset's numbers). */
  found?: boolean;
};
/** The live phase 3 average cost per call on gpt-5.4-mini, used to project a century from a measured call rate. */
export const liveCallCost = .0044;
/**
 * Each study writes its own database file by default, so it never collides with a running dev server's database
 * ("database is locked"). Pass --database .data/settlements.sqlite to write into the viewer's database instead
 * (with the dev server stopped), or open the study file with `CIVIL_DB=<file> npm run dev`.
 */
export const studyDatabase = (stamp = new Date().toISOString()) => '.data/studies/study-' + stamp.replace(/[:.]/g, '-') + '.sqlite';
/** The dev server's database: a study may write there only when nothing else holds it. */
export const sharedDatabase = '.data/settlements.sqlite';
/** A run paused by a provider fault is retried this many times (with backoff) before the study gives up on it. */
const providerRetries = 12;
type RunResult = Awaited<ReturnType<typeof studyRun>>;
const $ = (micro: number) => micro / 1_000_000;
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

/** Alternate founder for change-one-founder variants: same household, opposite leanings. */
export const variantFounder = { values: ['what you build is yours alone', 'never owing anyone'], temperament: 'proud, suspicious of shared plans' };

export function planRuns(options: StudyOptions) {
  const base = scenarioById(options.scenario);
  if (!base) throw new Error('Unknown scenario ' + options.scenario + '.');
  const setup: SettlementSetup = { ...base.setup, years: options.years, ...(options.hazard ? { hazard: options.hazard } : {}), ...(options.narrator ? { narrator: true } : {}),
    ...(options.reasoning && Object.keys(options.reasoning).length ? { reasoning: options.reasoning } : {}), ...(options.replyModel || options.models && Object.keys(options.models).length
      ? { models: { ...defaultModels, ...base.setup.models, ...options.models, ...(options.replyModel ? { reply: options.replyModel } : {}) } } : {}),
    ...(options.profile ? { profile: { id: 'default', version: options.profile } } : {}) };
  const runs: { label: string; seed: string; arm: 'baseline' | 'variant'; repeat: number; setup: SettlementSetup }[] = [];
  for (const seed of options.seeds) for (let repeat = 1; repeat <= options.repeats; repeat++) {
    runs.push({ label: 'baseline ' + seed + (options.repeats > 1 ? ' #' + repeat : ''), seed, arm: 'baseline', repeat, setup });
    if (options.variantSeat !== null) runs.push({ label: 'variant ' + seed + (options.repeats > 1 ? ' #' + repeat : ''), seed, arm: 'variant', repeat, setup: changeOneFounder(setup, options.variantSeat, variantFounder) });
  }
  return runs;
}
/** Refuses to start when the cap is missing, too large, or too small to give every run a meaningful hard stop. */
export function checkCap(options: StudyOptions, runs: number) {
  if (!Number.isFinite(options.maxDollars) || options.maxDollars <= 0) throw new Error('Pass an explicit --max-dollars cap for the whole study.');
  if (options.maxDollars > $(requestLimits.maxSpend)) throw new Error('The cap exceeds the installation maximum of $' + $(requestLimits.maxSpend) + '.');
  const perRun = Math.floor(options.maxDollars * 1_000_000 / runs);
  if (perRun < 50_000) throw new Error('A $' + options.maxDollars + ' cap leaves under $0.05 per run for ' + runs + ' runs.');
  if (options.live && !options.key && !onlyPlan(options.models ?? {})) throw new Error('Live runs need OPENAI_API_KEY in the environment.');
  return perRun;
}

async function studyRun(built: ReturnType<typeof buildServer>, plan: ReturnType<typeof planRuns>[number], spendCap: number, options: StudyOptions) {
  const { simulation, store } = built;
  // E23: a live study founds its runs through the world, exactly as POST /saves does.
  const founded = options.live || options.found ? await simulation.settlement.found({ ...plan.setup, spendCap }) : { setup: { ...plan.setup, spendCap }, problems: [] as string[] };
  if (founded.problems.length) console.log('  founding fell back to the preset (E23): ' + founded.problems.join('; '));
  const run = simulation.create({ label: 'Study: ' + plan.label, seed: plan.seed, mode: 'live', variant: 'riverbank', policy: 'selective', rules: [], cap: requestLimits.run,
    engine: 'settlement-v1', settlement: founded.setup });
  const started = Date.now();
  let generation = 1, expected = run.head, paused: string | null = null, pauseCode: string | null = null, retries = 0;
  const resumed: Record<string, number> = {};
  // The study ends only at the horizon or the run's hard dollar stop. A run paused for any other reason (its step lost
  // the lease, or a provider fault) is resumed; the frontier keeps every received result, so no paid call is resent.
  while (!simulation.status(run.id).complete) {
    const result = await simulation.step(run.id, randomUUID(), generation++, expected, false);
    if (result.blocked) {
      const code = store.frontier(run.id)?.pause ?? 'provider';
      const transient = code === 'viewer' || ((code === 'provider' || code === 'request_cap') && retries < providerRetries);
      if (transient) {
        resumed[code] = (resumed[code] ?? 0) + 1;
        if (code !== 'viewer') { retries++; await new Promise(done => setTimeout(done, Math.min(60_000, (options.retryMs ?? 1_000) * 2 ** (retries - 1)))); }
        options.log?.('  ' + plan.label + ': resuming after a ' + code + ' pause (' + (result.reason ?? '') + ')');
        continue;
      }
      paused = result.reason ?? 'paused'; pauseCode = code; break;
    }
    retries = 0;
    expected = result.revision;
    if (expected % 25 === 0) options.log?.('  ' + plan.label + ': scene ' + expected + ', year ' + store.scene(run.id, expected)!.state.settlement!.clock.year + ', $' + round($(store.runSpend(run.lineage)), 3));
  }
  const elapsed = Date.now() - started;
  const verifyStarted = Date.now();
  const verified = options.verify === false ? null : simulation.replay(run.id).valid;
  const verifyMs = Date.now() - verifyStarted;
  const head = store.scene(run.id, store.run(run.id)!.head)!;
  const bindings = store.attemptsForRun(run.id).map(row => String(row.binding));
  const duplicateBindings = bindings.length - new Set(bindings).size;
  const attempts = store.attemptsForRun(run.id).map(row => ({ purpose: String(row.purpose), cost: Number(row.cost ?? row.reserve), pace: Number(row.pace ?? row.cost ?? row.reserve), notional: Number(row.notional ?? 0), bucket: String(row.bucket ?? ''), status: String(row.status),
    binding: String(row.binding), elapsed: row.elapsed === null || row.elapsed === undefined ? null : Number(row.elapsed), ...tokenColumns(row) }));
  const scenes = gateHistory(store, run.id, head.number);
  return { plan, run: store.run(run.id)!, world: head.state, scenes, elapsed, verified, verifyMs, paused, pauseCode, resumed, attempts, duplicateBindings };
}

/**
 * The history the gates read, streamed from the store. The gates read past scenes only for who people were and what
 * they held (people, households, places, codex, projects) and events only for their titles and details; threads they
 * read from the head. Past scenes drop their threads and events their changes as they load, and consecutive states share
 * their unchanged parts, so a century's history fits in a default heap.
 */
export function gateHistory(store: Store, run: string, head: number) {
  return store.history(run, head, scene => scene.number === head ? scene : { ...scene, state: { ...scene.state, threads: {} } }, { changes: false });
}

// ---------------------------------------------------------------- metrics

export function firstDecade(world: World) {
  const actions = new Set<string>();
  for (const thread of Object.values(world.threads ?? {})) if (thread.opened.year < 10) for (const revision of thread.revisions) if (revision.terms) actions.add(revision.terms.verb + ':' + objectClass(revision.terms.object));
  for (const project of Object.values(world.settlementProjects ?? {})) if ((project.started?.year ?? world.settlement!.clock.year) < 10) actions.add(project.verb + ':' + objectClass(project.object));
  return [...actions].sort();
}
export function traceShare(world: World) {
  const places = Object.values(world.places ?? {}).filter(place => ['in_use', 'damaged'].includes(place.status));
  const tracedPlace = places.filter(place => !!place.project && !!world.settlementProjects?.[place.project]?.sponsor);
  const rules = Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null);
  const decided = rules.filter(rule => !rule.engineDefault);
  const traced = decided.filter(rule => rule.thread || rule.parties.length);
  const total = places.length + decided.length;
  return { places: places.length, rules: decided.length, defaults: rules.length - decided.length, share: total ? round((tracedPlace.length + traced.length) / total, 3) : 1 };
}
const jaccard = (a: string[], b: string[]) => { const x = new Set(a), y = new Set(b), union = new Set([...x, ...y]); return union.size ? 1 - [...x].filter(item => y.has(item)).length / union.size : 0; };
export function signature(world: World) {
  const places = Object.values(world.places ?? {}).filter(place => ['in_use', 'damaged'].includes(place.status)).map(place => place.archetype + '@' + place.zone);
  const rules = Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null && !rule.engineDefault).map(rule => rule.kind + ':' + (rule.terms ? rule.terms.who + '/' + rule.terms.share : objectClass(rule.text)));
  const roles = Object.values(world.people ?? {}).filter(person => person.alive).flatMap(person => [...person.roles.map(role => 'role:' + role), ...(person.seat ? ['seat:' + person.seat + ':' + (person.generation ?? 1)] : [])]);
  return { places, rules, roles };
}
export const distance = (a: World, b: World) => { const x = signature(a), y = signature(b); return round((jaccard(x.places, y.places) + jaccard(x.rules, y.rules) + jaccard(x.roles, y.roles)) / 3, 3); };

/** Each era's spend against what it could spend (its envelope, carry-forward, and up to 25% borrowed from the next). */
function envelopes(result: RunResult) {
  const config = budgetConfig(result.run.settlement!.years, result.run.spendCap);
  const spend: Spend = {};
  for (const item of result.attempts) spend[item.bucket] = { spend: (spend[item.bucket]?.spend ?? 0) + item.pace, calls: (spend[item.bucket]?.calls ?? 0) + 1 };
  return Array.from({ length: config.eras }, (_, era) => {
    const status = eraStatus(config, spend, era);
    return { era, available: round($(status.available)), spent: round($(status.spent)), borrowable: round($(status.borrowable)), within: status.spent <= status.available + status.borrowable };
  });
}
export function report(results: RunResult[], options: StudyOptions, perRunCap: number) {
  const runs = results.map(result => {
    const s = result.world.settlement!;
    const years = Math.max(1, s.clock.year + s.clock.season / 4);
    const calls = result.attempts.filter(item => item.status === 'accepted' || item.cost > 0);
    const spend = calls.reduce((sum, item) => sum + item.cost, 0);
    const resident = calls.filter(item => item.purpose === 'resident').reduce((sum, item) => sum + item.cost, 0);
    const byEra = (era: number) => calls.filter(item => item.bucket === 'era-' + era || item.bucket === 'borrowed-' + era);
    const eraSpend: Record<string, number> = {};
    const pools = { era: 0, borrowed: 0, reserve: 0, exempt: 0, headroom: 0 };
    for (const item of calls) {
      const era = /^(?:era|borrowed)-(\d+)$/.exec(item.bucket)?.[1];
      if (era !== undefined) eraSpend[era] = round((eraSpend[era] ?? 0) + $(item.cost));
      const pool = item.bucket.split(/[-:]/)[0] as keyof typeof pools;
      if (pool in pools) pools[pool] = round(pools[pool] + $(item.cost));
    }
    const lastEra = Math.max(0, ...calls.map(item => Number(/^(?:era|borrowed)-(\d+)$/.exec(item.bucket)?.[1] ?? 0)));
    const mean = (items: typeof calls) => items.length ? items.reduce((sum, item) => sum + item.cost, 0) / items.length : 0;
    const generations = s.decisions?.byGeneration ?? {};
    const eras = s.decisions?.byEra ?? {};
    const topGeneration = Math.max(1, ...Object.keys(generations).map(Number));
    const residentCalls = calls.filter(item => item.purpose === 'resident').length;
    const g = s.governor;
    const projectAt = options.projectAt ?? liveCallCost;
    // Wave 3: the run's demography first (a starving society must be obvious), then where its wall clock went.
    const gateRun = { label: result.plan.label, seed: result.plan.seed, arm: result.plan.arm, world: result.world, scenes: result.scenes };
    const population = populationOf(gateRun);
    const latency = wallClock(result.attempts, years, { world: result.world, seasons: result.world.minute, parallel: settlementConcurrency, targetResidentCalls });
    return {
      label: result.plan.label, seed: result.plan.seed, arm: result.plan.arm, run: result.run.id, years: round(years, 2), complete: !result.paused, paused: result.paused, pauseCode: result.pauseCode, resumed: result.resumed,
      calls: calls.length, residentCalls, eraSpend, pools, envelopes: envelopes(result), callsPerYear: round(calls.length / years, 2), residentCallsPerYear: round(residentCalls / years, 2),
      projectedCenturyAtLiveRate: round(calls.length / years * 100 * projectAt, 2), projectedAt: projectAt,
      governor: g ? { seasons: g.seasons, meanAllowance: g.seasons ? round(g.allowanceTotal / g.seasons, 2) : 0, minAllowance: g.allowanceMin, maxAllowance: g.allowanceMax, deferrals: g.deferrals,
        thriftSeasons: g.thriftSeasons, rationedSeasons: g.rationedSeasons, exhaustedSeasons: g.exhaustedSeasons, reviewsSkipped: g.reviewsSkipped } : null, spend: round($(spend)), notional: round($(result.attempts.reduce((sum, item) => sum + item.notional, 0))), models: result.run.models, capDollars: $(perRunCap), blendedPerCall: calls.length ? round($(spend) / calls.length, 5) : 0,
      projectedCentury: round($(spend) * 100 / years, 2), wallClockMinutes: round(result.elapsed / 60_000, 2), projectedCenturyMinutes: round(result.elapsed / 60_000 * 100 / years, 1),
      conversationShare: spend ? round(resident / spend, 3) : 0, shortageShare: round((s.counters.shortYears ?? 0) / years, 3),
      firstDecade: firstDecade(result.world), triggers: s.triggers ?? {},
      decisionsByGeneration: generations, decisionsByEra: eras, generation4VsGeneration1: generations['1'] ? round((generations['4'] ?? 0) / generations['1'], 3) : null,
      lastEraVsFirstEraDecisions: eras['0'] && lastEra > 0 ? round((eras[String(lastEra)] ?? 0) / eras['0'], 3) : null, topGeneration,
      lateVsEarlyCallCost: lastEra > 0 && mean(byEra(0)) ? round(mean(byEra(lastEra)) / mean(byEra(0)), 3) : null,
      trace: traceShare(result.world), demography: s.demography ?? null,
      // H3 (wave 2): how often each Law fallback decided the outcome of its kind (fired / all outcomes of that kind).
      fallbacks: fallbackShares(result.world), population, latency, tokens: tokenUse(result.attempts), speed: speedProjections(result.attempts, years, settlementConcurrency), agreements: duplicateAgreements(result.world), narratedEras: Object.values(s.narrations ?? {}).filter(item => item.summary).length, verified: result.verified, verifySeconds: round(result.verifyMs / 1000, 2),
    };
  });
  const baselines = results.filter(result => result.plan.arm === 'baseline');
  const pairs: { a: string; b: string; differences: string[] }[] = [];
  for (let i = 0; i < baselines.length; i++) for (let j = i + 1; j < baselines.length; j++) {
    if (baselines[i].plan.seed === baselines[j].plan.seed) continue;
    const a = firstDecade(baselines[i].world), b = firstDecade(baselines[j].world);
    pairs.push({ a: baselines[i].plan.label, b: baselines[j].plan.label, differences: [...a.filter(item => !b.includes(item)).map(item => '+' + item), ...b.filter(item => !a.includes(item)).map(item => '-' + item)] });
  }
  const repeats = options.seeds.map(seed => baselines.filter(result => result.plan.seed === seed)).filter(group => group.length > 1)
    .map(group => ({ seed: group[0].plan.seed, meanDistance: round(group.slice(1).reduce((sum, item) => sum + distance(group[0].world, item.world), 0) / (group.length - 1), 3) }));
  const variants = results.filter(result => result.plan.arm === 'variant');
  let variantGate: { baselineDistance: number; variantDistance: number; pass: boolean } | null = null;
  if (variants.length && baselines.length >= 2) {
    const within: number[] = [], across: number[] = [];
    for (let i = 0; i < baselines.length; i++) for (let j = i + 1; j < baselines.length; j++) within.push(distance(baselines[i].world, baselines[j].world));
    for (const variant of variants) for (const base of baselines) across.push(distance(variant.world, base.world));
    const avg = (items: number[]) => items.length ? round(items.reduce((sum, item) => sum + item, 0) / items.length, 3) : 0;
    variantGate = { baselineDistance: avg(within), variantDistance: avg(across), pass: avg(across) > avg(within) };
  }
  const totalSpend = runs.reduce((sum, run) => sum + run.spend, 0);
  const calls = runs.reduce((sum, run) => sum + run.calls, 0);
  const all = <T>(test: (run: typeof runs[number]) => T) => runs.map(test);
  const measured = (target: string, values: (number | null)[], ok: (value: number) => boolean) =>
    ({ target, value: values, pass: values.length && values.every(value => value !== null) ? values.every(value => ok(value!)) : null, ...(values.some(value => value === null) ? { note: 'not measured: the runs did not reach the eras this gate compares' } : {}) });
  // Section 8.3 society gates (Stream G): hard FAIL gates on what the residents actually built, chose and diverged on.
  const scenario = scenarioById(options.scenario);
  const scenarioText = scenario ? [scenario.title, scenario.description] : [];
  const gateRuns: GateRun[] = results.map(result => ({ label: result.plan.label, seed: result.plan.seed, arm: result.plan.arm, world: result.world, scenes: result.scenes, corpus: scenarioText }));
  const society = societyGates(gateRuns);
  const gates = {
    blendedPerCall: { target: '≤ $0.011', value: calls ? round(totalSpend / calls, 5) : 0, pass: calls ? totalSpend / calls <= .011 : null },
    projectedCentury: { target: '≤ $16 (hard ≤ $25)', value: all(run => run.projectedCentury), pass: all(run => run.projectedCentury <= 16).every(Boolean), hard: all(run => run.projectedCentury <= 25).every(Boolean) },
    wallClock: { target: '≤ 45 min per century', value: all(run => run.projectedCenturyMinutes), pass: all(run => run.projectedCenturyMinutes <= 45).every(Boolean),
      // Wave 3: the same from per-call latency (measured scene by scene, at all-low effort, at the target call rate).
      fromLatency: all(run => run.latency.perCentury) },
    conversationShare: { target: '≥ 45% of spend', value: all(run => run.conversationShare), pass: all(run => run.conversationShare >= .45).every(Boolean) },
    shortageShare: { target: '≤ 30% of years', value: all(run => run.shortageShare), pass: all(run => run.shortageShare <= .3).every(Boolean) },
    firstDecadeDifferences: { target: 'every seed pair differs', value: pairs, pass: pairs.length ? pairs.every(pair => pair.differences.length > 0) : null },
    // Not measured (null) unless every run reached the eras the gate compares.
    generation4: measured('generation 4 ≥ 70% of generation 1 decisions (else last era vs first)', all(run => run.topGeneration >= 4 ? run.generation4VsGeneration1 : run.lastEraVsFirstEraDecisions), value => value >= .7),
    lateCallCost: measured('late call ≤ 1.5 × early', all(run => run.lateVsEarlyCallCost), value => value <= 1.5),
    callRate: { target: '15–25 resident calls a year', value: all(run => run.residentCallsPerYear), pass: all(run => run.residentCallsPerYear >= 15 && run.residentCallsPerYear <= 25).every(Boolean) },
    traceToDecision: { target: '≥ 80% of standing places and rules', value: all(run => run.trace.share), pass: all(run => run.trace.share >= .8).every(Boolean) },
    verify: { target: '< 30 s', value: all(run => run.verifySeconds), pass: options.verify === false ? null : all(run => run.verified && run.verifySeconds < 30).every(Boolean) },
    ...(variantGate ? { changeOneFounder: { target: 'variants differ from baselines more than baselines differ', value: variantGate, pass: variantGate.pass } } : {}),
    ...society,
  };
  const triggers: Record<string, { wakes: number; changed: number; useful: number }> = {};
  for (const run of runs) for (const [kind, item] of Object.entries(run.triggers)) {
    triggers[kind] = { wakes: (triggers[kind]?.wakes ?? 0) + item.wakes, changed: (triggers[kind]?.changed ?? 0) + item.changed, useful: 0 };
  }
  for (const item of Object.values(triggers)) item.useful = item.wakes ? round(item.changed / item.wakes, 3) : 0;
  return { live: options.live, scenario: options.scenario, years: options.years, maxDollars: options.maxDollars, perRunCap: $(perRunCap), totalSpend: round(totalSpend), calls,
    duplicateBindings: results.reduce((sum, result) => sum + result.duplicateBindings, 0),
    runs, triggerUsefulness: triggers, repeats, gates, failed: failedGates(society), soft: softFailures(society) };
}

export async function runSettlementStudy(options: StudyOptions) {
  const plans = planRuns(options);
  const perRun = checkCap(options, plans.length);
  if (!options.live && !options.transport) options.transport = options.agents === 'chatty' || options.agents === 'joint' ? settlementTransport(options.agents === 'joint' ? jointAgents : chattyAgents, { usage: liveLikeUsage }) : settlementTransport(studyAgents);
  if (options.database && options.database !== ':memory:') mkdirSync(dirname(resolve(options.database)), { recursive: true });
  // Live transport is the real fetch; offline it is the fake, which never leaves the process.
  let built: ReturnType<typeof buildServer>;
  try {
    built = buildServer({ database: options.database ?? ':memory:', transport: options.live ? fetch : options.transport, ...(options.live && usesPlan(options.models ?? {}) ? { plan: options.plan ?? planFromEnvironment(options.database) } : {}), envKey: options.live ? options.key : 'sk-study-offline-0000000000', fixtures: true, clock: options.clock });
  } catch (error) { throw lockedError(error, options.database); }
  try {
    await built.provider.connect(null, false, randomUUID());
    if ((await built.provider.test(randomUUID())).state !== 'ready') throw new Error('The provider is not ready: ' + built.provider.status().detail);
    const usage = built.store.usage(null);
    built.store.nextBudget(Math.max(usage.limit, requestLimits.maxInstallation), Math.min(requestLimits.maxSpend, Math.max(usage.spendLimit, Math.ceil(options.maxDollars * 1_000_000))));
    options.log?.('Study: ' + plans.length + ' runs × ' + options.years + ' years, $' + options.maxDollars + ' total cap ($' + round($(perRun), 2) + ' per run), ' + (options.live ? 'LIVE' : 'offline fake transport'));
    const results: RunResult[] = [];
    built.store.list();
    if (options.parallel) results.push(...await Promise.all(plans.map(plan => studyRun(built, plan, perRun, options))));
    else for (const plan of plans) { options.log?.('Run ' + plan.label); results.push(await studyRun(built, plan, perRun, options)); }
    const spent = built.store.usage(null);
    const result = report(results, options, perRun);
    if (result.totalSpend > options.maxDollars + 1e-6) throw new Error('Spend exceeded the study cap (' + result.totalSpend + ' > ' + options.maxDollars + ').');
    return { ...result, ledger: { confirmed: $(spent.confirmed), reserved: $(spent.reserved) } };
  } catch (error) { throw lockedError(error, options.database); } finally { await built.app.close(); }
}

/** `--reasoning resident=none,reply=none`: per-purpose reasoning for live calls (wave 10). Wave 11: residents and replies may also be `hybrid`. */
export function parseReasoning(text: string | undefined): SettlementSetup['reasoning'] {
  if (!text) return undefined;
  const entries = text.split(',').map(item => item.trim()).filter(Boolean).map(item => item.split('=').map(part => part.trim()));
  for (const [purpose, effort] of entries) if (!['resident', 'reply', 'world', 'narrator'].includes(purpose) || !['none', 'low', ...(['resident', 'reply'].includes(purpose) ? ['hybrid'] : [])].includes(effort))
    throw new Error('--reasoning takes purpose=effort pairs: resident, reply, world or narrator; none or low (hybrid for resident and reply).');
  return Object.fromEntries(entries) as SettlementSetup['reasoning'];
}
/** A clear message for a database another process (usually `npm run dev`) holds. */
function lockedError(error: unknown, database: string | undefined) {
  const message = error instanceof Error ? error.message : String(error);
  if (!/database is locked|SQLITE_BUSY/i.test(message)) return error;
  return new Error('The study database ' + (database ?? '') + ' is locked by another process (is `npm run dev` running?). Stop it, or run the study on its own file: omit --database (the default writes .data/studies/study-<time>.sqlite).');
}

export function readable(result: Awaited<ReturnType<typeof runSettlementStudy>>) {
  const lines = ['settlement-v1 study · ' + result.scenario + ' · ' + result.years + ' years · ' + (result.live ? 'live' : 'offline') + ' · spent $' + result.totalSpend + ' of $' + result.maxDollars + ' (' + result.calls + ' calls)', ''];
  // Wave 3: whether each society fed and kept its people comes first.
  for (const run of result.runs) lines.push(run.label + ' · ' + readablePopulation(run.population, run.shortageShare).join('\n  '));
  lines.push('');
  for (const run of result.runs) {
    lines.push(run.label + ': year ' + run.years + (run.paused ? ' (stopped: ' + run.paused + ')' : '') + ', ' + run.calls + ' calls' + (run.notional ? ' (plan; list price ≈ $' + run.notional + ')' : '') + ' (' + run.callsPerYear + '/year, ' + run.residentCallsPerYear + ' resident/year), $' + run.spend + ', $' + run.blendedPerCall + '/call, century ≈ $' + run.projectedCentury +
      ' (≈ $' + run.projectedCenturyAtLiveRate + ' at $' + run.projectedAt + '/call), ' + run.projectedCenturyMinutes + ' min/century, talk ' + Math.round(run.conversationShare * 100) + '%, short ' + Math.round(run.shortageShare * 100) + '% of years, traced ' + Math.round(run.trace.share * 100) + '%, verify ' + run.verifySeconds + ' s');
    if (run.governor) lines.push('  governor: allowance ' + run.governor.meanAllowance + ' calls/season (min ' + run.governor.minAllowance + ', max ' + run.governor.maxAllowance + ') over ' + run.governor.seasons + ' paced seasons, ' +
      run.governor.deferrals + ' deferrals, ' + run.governor.thriftSeasons + ' thrift seasons, ' + run.governor.rationedSeasons + ' rationed seasons, ' + run.governor.exhaustedSeasons + ' very thrifty seasons, ' + run.governor.reviewsSkipped + ' reviews moved to the 4-year cadence');
    lines.push('  fallbacks (fired / outcomes of that kind): ' + (run.fallbacks ? Object.entries(run.fallbacks).map(([row, item]) => row + ' ' + item.fired + '/' + item.outcomes + ' (' + Math.round(item.share * 100) + '%' + (item.agentsReported ? '' : ', no agent-decided outcomes reported') + ')').join(', ') || 'none fired' : 'not recorded'));
    lines.push(...readableWallClock(run.latency, run.tokens, run.speed));
    lines.push('  agreements: ' + run.agreements.agreements + ' written, ' + run.agreements.duplicates + ' restating an earlier one among the same households, ' + run.agreements.emptyCompiled + ' compiled to nothing enforceable');
    if (Object.keys(run.resumed).length) lines.push('  resumed: ' + Object.entries(run.resumed).map(([code, count]) => count + ' × ' + code).join(', '));
  }
  lines.push('', 'Gates:');
  for (const [name, gate] of Object.entries(result.gates)) {
    const severity = 'severity' in gate ? gate.severity : null;
    lines.push('  ' + (gate.pass === null ? ('note' in gate ? 'NOT MEASURED' : '–') : gate.pass ? 'PASS' : severity === 'soft' ? 'FAIL (soft)' : 'FAIL') + ' ' + name + ' (' + gate.target + ')'
      + ('note' in gate && gate.note ? ' — ' + gate.note : '') + ': ' + JSON.stringify(gate.value).slice(0, severity ? 400 : 4000));
  }
  if (result.soft.length) lines.push('', 'Soft failures (reported, not failing the run): ' + result.soft.join(', ') + '.');
  if (result.failed.length) lines.push('', 'FAIL: ' + result.failed.length + ' society gate' + (result.failed.length > 1 ? 's' : '') + ' failed (' + result.failed.join(', ') + ').');
  lines.push('', 'Trigger usefulness: ' + Object.entries(result.triggerUsefulness).map(([kind, item]) => kind + ' ' + item.changed + '/' + item.wakes).join(', '));
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    seeds: { type: 'string', default: '3' }, 'seed-list': { type: 'string' }, years: { type: 'string', default: '25' }, 'max-dollars': { type: 'string' },
    repeats: { type: 'string', default: '1' }, 'variant-seat': { type: 'string' }, scenario: { type: 'string', default: 'riverbank' }, hazard: { type: 'string' },
    live: { type: 'boolean', default: false }, database: { type: 'string' }, parallel: { type: 'boolean' }, sequential: { type: 'boolean', default: false }, narrator: { type: 'boolean', default: false },
    reasoning: { type: 'string' }, 'reply-model': { type: 'string' }, models: { type: 'string' },
    chatty: { type: 'boolean', default: false }, joint: { type: 'boolean', default: false }, 'project-at': { type: 'string' }, profile: { type: 'string' }, found: { type: 'boolean', default: false },
    output: { type: 'string' }, json: { type: 'boolean', default: false },
  } });
  const seeds = values['seed-list'] ? values['seed-list'].split(',').map(item => item.trim()).filter(Boolean) : Array.from({ length: Number(values.seeds) }, (_, index) => 'study-' + (index + 1));
  const years = Number(values.years), repeats = Number(values.repeats);
  if (!seeds.length || seeds.length > 8) throw new Error('Choose one to eight seeds.');
  if (!Number.isInteger(years) || years < 1 || years > 300) throw new Error('Choose 1 to 300 years.');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) throw new Error('Choose one to five repeats.');
  if (values.hazard && !['calm', 'normal', 'harsh'].includes(values.hazard)) throw new Error('Hazard is calm, normal or harsh.');
  if (values['max-dollars'] === undefined) throw new Error('Pass --max-dollars: the study refuses to run without an explicit total cap.');
  const options: StudyOptions = { seeds, years, repeats, maxDollars: Number(values['max-dollars']), variantSeat: values['variant-seat'] === undefined ? null : Number(values['variant-seat']),
    scenario: values.scenario!, hazard: values.hazard as SettlementSetup['hazard'] | undefined, live: values.live!, models: parseModels(values.models), key: onlyPlan(parseModels(values.models)) ? undefined : process.env.OPENAI_API_KEY, database: values.database ?? studyDatabase(),
    // Wave 10: every run of a study plays at the same time (a two-seed century takes one century's wall clock), unless --sequential.
    parallel: values.parallel ?? !values.sequential, narrator: values.narrator!, reasoning: parseReasoning(values.reasoning), replyModel: values['reply-model'], log: line => console.error(line), agents: values.joint ? 'joint' : values.chatty ? 'chatty' : 'study', ...(values.profile ? { profile: values.profile } : {}), ...(values.found ? { found: true } : {}),
    ...(values['project-at'] ? { projectAt: Number(values['project-at']) } : {}) };
  if (options.variantSeat !== null && !(options.variantSeat >= 0 && options.variantSeat <= 3)) throw new Error('--variant-seat is 0 to 3.');
  const result = await runSettlementStudy(options);
  if (values.output) writeFileSync(values.output, JSON.stringify(result, null, 2));
  console.log(values.json ? JSON.stringify(result, null, 2) : readable(result));
  console.error('Study database: ' + options.database + ' (open it with CIVIL_DB=' + options.database + ' npm run dev)');
  // A failing society gate fails the run.
  if (result.failed.length) process.exitCode = 1;
}
