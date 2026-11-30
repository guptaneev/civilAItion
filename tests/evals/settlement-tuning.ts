import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildServer } from '../../apps/server/index.ts';
import type { World } from '../../packages/contracts/index.ts';
import { requestLimits } from '../../packages/contracts/index.ts';
import type { ProfileRef, SettlementSetup } from '../../packages/contracts/settlement.ts';
import { scenarioById } from '../../packages/scenarios/settlement-scenarios.ts';
import { loadProfile } from '../../packages/sim/settlement-profiles.ts';
import { liveLikeUsage, settlementTransport } from '../fixtures/settlement.ts';
import { chattyAgents } from '../fixtures/settlement-study-agents.ts';
import { playScripted } from '../../packages/scenarios/grain-store.ts';
import { defaultFounders } from '../../packages/sim/settlement.ts';
import { settlementConcurrency } from '../../apps/server/settlement.ts';

// The tuning study (plan section 4b): run the same seeds under two behavior profiles and report how the societies
// diverged: kinds of places, rules, institutions, who held power, conflict counts, initiative verbs and why-citations.
// Offline by default (the fake transport with live-like chatty residents, which never leaves the process: the two arms
// then differ only where the engine reads the profile, so offline it checks the harness). It makes live calls only with
// --live, an OPENAI_API_KEY and an explicit --max-dollars cap it refuses to exceed.
//
//   npm run eval:tuning -- --a default@1 --b default@2 --seeds 2 --years 10
//   npm run eval:tuning -- --a default@2 --b communal@1 --seeds 3 --years 25 --live --max-dollars 6   (live: costs money)

export type TuningOptions = {
  a: ProfileRef; b: ProfileRef; seeds: string[]; years: number; scenario: string;
  live: boolean; key?: string; maxDollars: number; transport?: typeof fetch; database?: string; log?: (line: string) => void;
};
const round = (value: number, places = 3) => Math.round(value * 10 ** places) / 10 ** places;
const $ = (micro: number) => micro / 1_000_000;
export const parseRef = (text: string): ProfileRef => { const [id, version] = text.split('@'); if (!id || !version) throw new Error('A profile is <id>@<version>, for example default@2.'); return { id, version }; };

/** What a society looks like at the end of a run, in the terms the tuning report compares. */
export function society(world: World) {
  const places = Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned');
  const rules = Object.values(world.settlementRules ?? {}).filter(rule => !rule.engineDefault);
  const threads = Object.values(world.threads ?? {});
  const kindOf = (place: (typeof places)[number]) => String((place as { kind?: string }).kind ?? place.archetype) + ':' + place.name.toLowerCase();
  const seats = Object.values(world.settlement!.seats);
  const year = world.settlement!.clock.year;
  // Seat-years held per household: who held power, and how concentrated it was.
  const held: Record<string, number> = {};
  for (const seat of seats) for (const entry of seat.history) {
    const house = world.people?.[entry.holder]?.household ?? entry.holder;
    held[house] = (held[house] ?? 0) + Math.max(0, (entry.to ?? year) - entry.from);
  }
  const total = Object.values(held).reduce((sum, value) => sum + value, 0) || 1;
  const verbs: Record<string, number> = {};
  for (const thread of threads) { const verb = thread.revisions[0]?.terms?.verb; if (verb && thread.kind !== 'talk') verbs[verb] = (verbs[verb] ?? 0) + 1; }
  for (const project of Object.values(world.settlementProjects ?? {})) if (!project.thread) verbs[project.verb] = (verbs[project.verb] ?? 0) + 1;
  const agency = world.settlement!.agency;
  return {
    year,
    kinds: [...new Set(places.map(kindOf))].sort(),
    rules: [...new Set(rules.map(rule => rule.kind + ':' + rule.text.toLowerCase()))].sort(),
    institutions: [...new Set(rules.filter(rule => rule.compiled || ['custom', 'role', 'agreement'].includes(rule.kind)).map(rule => rule.kind + ':' + rule.text.toLowerCase()))].sort(),
    power: { holders: new Set(seats.flatMap(seat => seat.history.map(entry => entry.holder))).size, seats: seats.length,
      topShare: round(Math.max(0, ...Object.values(held)) / total), byHousehold: Object.fromEntries(Object.entries(held).map(([house, years]) => [house, round(years / total)])) },
    conflict: { contested: threads.filter(thread => thread.tier === 'contested').length, refused: threads.filter(thread => thread.status === 'refused').length,
      parked: threads.filter(thread => thread.status === 'parked').length, claims: threads.filter(thread => thread.kind === 'claim').length,
      cold: Object.values(world.people ?? {}).reduce((sum, person) => sum + Object.values(person.memory.relationships).filter(score => score < 0).length, 0) },
    verbs,
    citations: agency ? { initiatives: agency.initiatives, cited: agency.cited, share: agency.initiatives ? round(agency.cited / agency.initiatives) : 0, seatless: agency.seatless } : null,
    people: Object.values(world.people ?? {}).filter(person => person.alive).length,
  };
}
const jaccardDistance = (a: string[], b: string[]) => { const x = new Set(a), y = new Set(b); const union = new Set([...x, ...y]).size; return union ? round(1 - [...x].filter(item => y.has(item)).length / union) : 0; };
const verbDistance = (a: Record<string, number>, b: Record<string, number>) => {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])], sa = Object.values(a).reduce((s, v) => s + v, 0) || 1, sb = Object.values(b).reduce((s, v) => s + v, 0) || 1;
  return round(keys.reduce((sum, key) => sum + Math.abs((a[key] ?? 0) / sa - (b[key] ?? 0) / sb), 0) / 2);
};
/** How far apart two societies grown from the same seed are, per dimension (0 = identical, 1 = nothing shared). */
export function divergence(a: ReturnType<typeof society>, b: ReturnType<typeof society>) {
  const dims = { kinds: jaccardDistance(a.kinds, b.kinds), rules: jaccardDistance(a.rules, b.rules), institutions: jaccardDistance(a.institutions, b.institutions),
    power: round(Object.keys({ ...a.power.byHousehold, ...b.power.byHousehold }).reduce((sum, house) => sum + Math.abs((a.power.byHousehold[house] ?? 0) - (b.power.byHousehold[house] ?? 0)), 0) / 2),
    verbs: verbDistance(a.verbs, b.verbs) };
  const conflict = Object.fromEntries(Object.keys(a.conflict).map(key => [key, b.conflict[key as keyof typeof a.conflict] - a.conflict[key as keyof typeof a.conflict]]));
  return { ...dims, mean: round(Object.values(dims).reduce((sum, value) => sum + value, 0) / Object.values(dims).length), conflictDelta: conflict };
}

async function playRun(built: ReturnType<typeof buildServer>, seed: string, setup: SettlementSetup, label: string, log?: (line: string) => void) {
  const { simulation, store } = built;
  const run = simulation.create({ label, seed, mode: 'live', variant: 'riverbank', policy: 'selective', rules: [], cap: requestLimits.run, engine: 'settlement-v1', settlement: setup });
  let generation = 1, expected = run.head, paused: string | null = null;
  while (!simulation.status(run.id).complete) {
    const result = await simulation.step(run.id, randomUUID(), generation++, expected, false);
    if (result.blocked) { paused = result.reason ?? 'paused'; break; }
    expected = result.revision;
  }
  const head = store.scene(run.id, store.run(run.id)!.head)!;
  log?.('  ' + label + ': year ' + head.state.settlement!.clock.year + ', $' + round($(store.runSpend(run.lineage)), 4) + (paused ? ' (stopped: ' + paused + ')' : ''));
  return { world: head.state, spend: $(store.runSpend(run.lineage)), paused, calls: store.attemptsForRun(run.id).length };
}

export async function runTuningStudy(options: TuningOptions) {
  for (const ref of [options.a, options.b]) loadProfile(ref.id, ref.version);
  const base = scenarioById(options.scenario);
  if (!base) throw new Error('Unknown scenario ' + options.scenario + '.');
  if (options.live && !options.key) throw new Error('--live needs OPENAI_API_KEY.');
  if (!(options.maxDollars > 0)) throw new Error('Pass --max-dollars: the tuning study refuses to run without an explicit total cap.');
  const runs = options.seeds.length * 2;
  const perRun = Math.floor(options.maxDollars * 1_000_000 / runs);
  const transport = options.live ? fetch : options.transport ?? settlementTransport(chattyAgents, { usage: liveLikeUsage });
  if (options.database && options.database !== ':memory:') mkdirSync(dirname(resolve(options.database)), { recursive: true });
  const built = buildServer({ database: options.database ?? ':memory:', transport, envKey: options.live ? options.key : 'sk-tuning-offline-0000000000', fixtures: true });
  try {
    await built.provider.connect(null, false, randomUUID());
    if ((await built.provider.test(randomUUID())).state !== 'ready') throw new Error('The provider is not ready.');
    const usage = built.store.usage(null);
    built.store.nextBudget(Math.max(usage.limit, requestLimits.maxInstallation), Math.min(requestLimits.maxSpend, Math.max(usage.spendLimit, Math.ceil(options.maxDollars * 1_000_000))));
    options.log?.('Tuning: ' + options.a.id + '@' + options.a.version + ' vs ' + options.b.id + '@' + options.b.version + ', ' + options.seeds.length + ' seeds × ' + options.years + ' years, ' + (options.live ? 'LIVE' : 'offline') + ', $' + options.maxDollars + ' cap');
    type Side = ReturnType<typeof society> & { spend: number; calls: number; paused: string | null };
    const pairs: { seed: string; a: Side; b: Side; divergence: ReturnType<typeof divergence> }[] = [];
    for (const seed of options.seeds) {
      const arm = async (profile: ProfileRef) => playRun(built, seed, { ...base.setup, years: options.years, profile, spendCap: Math.max(10_000, perRun) }, seed + ' · ' + profile.id + '@' + profile.version, options.log);
      const a = await arm(options.a), b = await arm(options.b);
      const sa = society(a.world), sb = society(b.world);
      pairs.push({ seed, a: { ...sa, spend: round(a.spend, 4), calls: a.calls, paused: a.paused }, b: { ...sb, spend: round(b.spend, 4), calls: b.calls, paused: b.paused }, divergence: divergence(sa, sb) });
    }
    const totalSpend = round(pairs.reduce((sum, pair) => sum + pair.a.spend + pair.b.spend, 0), 4);
    if (totalSpend > options.maxDollars + 1e-6) throw new Error('Spend exceeded the tuning cap (' + totalSpend + ' > ' + options.maxDollars + ').');
    const mean = (pick: (pair: (typeof pairs)[number]) => number) => round(pairs.reduce((sum, pair) => sum + pick(pair), 0) / Math.max(1, pairs.length));
    return { a: options.a, b: options.b, years: options.years, live: options.live, totalSpend, pairs,
      summary: { kinds: mean(pair => pair.divergence.kinds), rules: mean(pair => pair.divergence.rules), institutions: mean(pair => pair.divergence.institutions),
        power: mean(pair => pair.divergence.power), verbs: mean(pair => pair.divergence.verbs), mean: mean(pair => pair.divergence.mean) } };
  } finally { await built.app.close(); }
}

export function readableTuning(result: Awaited<ReturnType<typeof runTuningStudy>>) {
  const name = (ref: ProfileRef) => ref.id + '@' + ref.version;
  const lines = ['Tuning study · ' + name(result.a) + ' vs ' + name(result.b) + ' · ' + result.years + ' years · ' + (result.live ? 'live' : 'offline') + ' · $' + result.totalSpend, ''];
  for (const pair of result.pairs) {
    lines.push(pair.seed + ': divergence ' + pair.divergence.mean + ' (kinds ' + pair.divergence.kinds + ', rules ' + pair.divergence.rules + ', institutions ' + pair.divergence.institutions + ', power ' + pair.divergence.power + ', verbs ' + pair.divergence.verbs + ')');
    for (const [label, side] of [[name(result.a), pair.a], [name(result.b), pair.b]] as const) {
      lines.push('  ' + label + ': ' + side.kinds.length + ' kinds, ' + side.rules.length + ' rules, ' + side.institutions.length + ' institutions; power: ' + side.power.holders + ' holders, top household ' + Math.round(side.power.topShare * 100) + '% of seat-years; '
        + 'conflict: ' + side.conflict.contested + ' contested, ' + side.conflict.refused + ' refused, ' + side.conflict.claims + ' claims, ' + side.conflict.cold + ' cold ties; '
        + 'verbs ' + JSON.stringify(side.verbs) + (side.citations ? '; why cited ' + Math.round(side.citations.share * 100) + '% of ' + side.citations.initiatives + ' initiatives (' + side.citations.seatless + ' by people without a seat)' : ''));
    }
    lines.push('  conflict change (b - a): ' + JSON.stringify(pair.divergence.conflictDelta));
  }
  lines.push('', 'Mean divergence: ' + JSON.stringify(result.summary));
  if (!result.live) lines.push('Offline: the fake residents do not read instructions, so the arms differ only where the engine reads the profile. Use --live (with a cap) to measure a prompt change.');
  return lines.join('\n');
}

/**
 * Wave 2 (wall clock): an offline pacing profile. Plays the engine with the chatty live-like fake residents and counts,
 * per century: conversation rounds, calls, sequential call batches (scenes that make calls: each costs about one call's
 * latency), and waves at a concurrency (a batch larger than the concurrency takes several waves). No model calls.
 *
 *   npm run eval:tuning -- --pacing --seeds 2 --years 25
 */
export function pacingProfile(seed: string, years: number, concurrency = settlementConcurrency) {
  const scenes = playScripted(seed, { years, hazard: 'normal', founders: defaultFounders }, chattyAgents, years * 200);
  let calls = 0, batches = 0, waves = 0, rounds = 0, largest = 0;
  for (const scene of scenes.slice(1)) {
    const input = scene.input.settlement!;
    if (input.kind === 'round') rounds++;
    const n = Object.keys(input.turns).length + Object.keys(input.rulings).length + (input.worldTurn ? 1 : 0) + Object.keys(input.compilations ?? {}).length + (input.narration ? 1 : 0);
    if (!n) continue;
    calls += n; batches++; waves += Math.ceil(n / concurrency); largest = Math.max(largest, n);
  }
  const perCentury = (value: number) => Math.round(value * 100 / years);
  return { seed, years, concurrency, roundsPerCentury: perCentury(rounds), callsPerCentury: perCentury(calls), batchesPerCentury: perCentury(batches), wavesPerCentury: perCentury(waves), largestBatch: largest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    a: { type: 'string', default: 'default@1' }, b: { type: 'string', default: 'default@2' }, seeds: { type: 'string', default: '2' }, 'seed-list': { type: 'string' },
    years: { type: 'string', default: '10' }, scenario: { type: 'string', default: 'riverbank' }, live: { type: 'boolean', default: false }, 'max-dollars': { type: 'string' },
    database: { type: 'string' }, output: { type: 'string' }, json: { type: 'boolean', default: false }, pacing: { type: 'boolean', default: false },
  } });
  const seeds = values['seed-list'] ? values['seed-list'].split(',').map(item => item.trim()).filter(Boolean) : Array.from({ length: Number(values.seeds) }, (_, index) => 'tuning-' + (index + 1));
  const years = Number(values.years);
  if (!seeds.length || seeds.length > 8) throw new Error('Choose one to eight seeds.');
  if (!Number.isInteger(years) || years < 1 || years > 300) throw new Error('Choose 1 to 300 years.');
  if (values.pacing) { for (const seed of seeds) console.log(JSON.stringify(pacingProfile(seed, years))); process.exit(0); }
  if (values.live && values['max-dollars'] === undefined) throw new Error('Pass --max-dollars with --live: the tuning study refuses to make live calls without an explicit total cap.');
  const options: TuningOptions = { a: parseRef(values.a!), b: parseRef(values.b!), seeds, years, scenario: values.scenario!, live: values.live!,
    key: values.live ? process.env.OPENAI_API_KEY : undefined, maxDollars: Number(values['max-dollars'] ?? 100), database: values.database, log: line => console.error(line) };
  const result = await runTuningStudy(options);
  if (values.output) writeFileSync(values.output, JSON.stringify(result, null, 2));
  console.log(values.json ? JSON.stringify(result, null, 2) : readableTuning(result));
}
