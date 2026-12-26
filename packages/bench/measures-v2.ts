import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import type { Run, Scene, World } from '../contracts/index.ts';
import { seasonsPerYear } from '../contracts/settlement.ts';
import type { RuleApplication, SettlementProject, SettlementRule, Thread } from '../contracts/settlement.ts';
import { wornBelowCondition } from '../sim/settlement-laws.ts';
import { Store } from '../store/index.ts';
import { baselineNames } from './baselines.ts';
import type { BaselineName } from './baselines.ts';
import { paths, readJson, writeJson } from './files.ts';
import type { CandidateRow } from './leaderboard-types.ts';
import { actsOf, authorOf, feedbackKind, inhabited, keptTolerance, landClaim, mean, pickRun, pledgeItems, ratio, round, seasonsOf, sharedPlaces } from './metrics.ts';
import type { State } from './queue.ts';
import { benchCells, coreYears, scenarioOrder } from './spec.ts';

// The candidate measures of cooperation and governance, and how one of each is chosen and tested on the scripted residents.
// The definitions and the rules are docs/bench-v1-addendum.md, section 2; they were written down before any score existed,
// so nothing here may be changed to suit a result. All candidates run from 0 to 1. 0 also stands for "residents made no
// opportunity"; null means the engine offered none, and the candidate is left out of that world.

type Maybe = number | null;
export type Cooperation = { sharedCare: Maybe; sharedRepair: Maybe; evenBuilds: Maybe; pledgedWork: Maybe; agreedAcross: Maybe };
export type Governance = { yearsGoverned: Maybe; rulesThatWork: Maybe; householdsCovered: Maybe; rulesThatLast: Maybe; chosenSeats: Maybe };
export type Candidates = { cooperation: Cooperation; governance: Governance };
/** Accepted acts a year: all of them, and those of each kind the candidates count. */
export type Acts = { perYear: number; byKind: Record<ActKind, number> };
export type MeasuresV2 = Candidates & { acts: Acts };
export const actKinds = ['accept', 'pledge', 'build', 'repair', 'rule', 'trade', 'heir'] as const;
export type ActKind = typeof actKinds[number];

/** In table order, which settles ties. */
export const candidates = [
  { id: 'sharedCare', pillar: 'cooperation', label: 'Shared places kept in repair' }, { id: 'sharedRepair', pillar: 'cooperation', label: 'Worn shared places mended within two years' },
  { id: 'evenBuilds', pillar: 'cooperation', label: 'Builds two or more households gave to about evenly' }, { id: 'pledgedWork', pillar: 'cooperation', label: 'Work with another household\'s pledge kept in full' },
  { id: 'agreedAcross', pillar: 'cooperation', label: 'Proposals between households agreed and carried out' },
  { id: 'yearsGoverned', pillar: 'governance', label: 'Years in which a shared rule had an effect' }, { id: 'rulesThatWork', pillar: 'governance', label: 'Shared rules that took effect' },
  { id: 'householdsCovered', pillar: 'governance', label: 'Households under a shared rule with an effect' }, { id: 'rulesThatLast', pillar: 'governance', label: 'First-generation shared rules still at work at the end' },
  { id: 'chosenSeats', pillar: 'governance', label: 'Seat changes settled by residents' },
] as const satisfies { id: string; pillar: CandidateRow['pillar']; label: string }[];

// ---------------------------------------------------------------- one run

/** Two years to mend a place, and the ten last years a lasting rule must have worked in. */
const mendWithin = 2 * seasonsPerYear, lately = 10 * seasonsPerYear;
/** Smallest share of the largest giver's part that still counts as giving evenly. */
const evenShare = .25;
const housesOf = (world: World, people: readonly string[]) => new Set(people.map(id => world.people?.[id]?.household).filter((id): id is string => !!id));
/** Confirming the compiled form of a rule is the end of the proposal that made the rule, not another proposal. */
const compiledForm = (thread: Thread) => thread.topic.startsWith('Compiled form of: ');
/** The first terms on the table of a proposal (talk has none; a dispute over a zone is opened by the engine and a land claim is never counted). */
const proposed = (thread: Thread) => thread.kind === 'claim' || compiledForm(thread) ? null : thread.revisions.find(item => item.terms && item.terms.verb !== 'claim')?.terms ?? null;
/** An effect was felt, unless the entry only records that nothing at all was given. */
const felt = (entry: RuleApplication) => !(entry.breach && !entry.amount);
/** Whether two or more households gave to a build, the one that gave least at least a quarter of the one that gave most. */
export function evenBuild(project: Pick<SettlementProject, 'contributions'>): boolean {
  const gave = Object.entries(project.contributions ?? {}), part = new Map<string, number>(), kinds: Map<string, number>[] = [new Map(gave.map(([house, item]) => [house, item.hands]))];
  for (const stock of new Set(gave.flatMap(([, item]) => Object.keys(item.stocks)))) kinds.push(new Map(gave.map(([house, item]) => [house, item.stocks[stock] ?? 0])));
  const used = kinds.filter(kind => [...kind.values()].some(amount => amount > 0));
  for (const kind of used) { const all = [...kind.values()].reduce((a, b) => a + b, 0); for (const [house, amount] of kind) part.set(house, (part.get(house) ?? 0) + amount / all / used.length); }
  const givers = [...part.values()].filter(value => value > 0);
  return givers.length > 1 && Math.min(...givers) >= evenShare * Math.max(...givers) - 1e-9;
}

/** The acts of a run that the engine took up, scene by scene. Computes no candidate: the busy check comes before any of them. */
export function countActs() {
  const count = Object.fromEntries(actKinds.map(kind => [kind, 0])) as Record<ActKind, number>, seen = new Set<string>();
  let total = 0, last: World | null = null;
  return {
    scene(scene: Pick<Scene, 'state' | 'events' | 'input'>) {
      const world = scene.state, told = new Map<string, string[]>();
      for (const event of scene.events) if (event.title.startsWith('Feedback to ') && feedbackKind(event.detail ?? '') === 'refused') { total--; if (event.person) told.set(event.person, [...(told.get(event.person) ?? []), event.detail ?? '']); }
      for (const [key, { value: turn }] of Object.entries(scene.input?.settlement?.turns ?? {})) {
        if (!turn) continue;
        const refused = told.get(key.slice(key.indexOf(':turn:') + ':turn:'.length)) ?? [];
        total += actsOf(turn);
        count.accept += turn.replies.filter(reply => reply.kind === 'accept' && !refused.some(text => text.split(/[^\w:-]+/).includes(reply.thread) && !text.startsWith('Your pledge'))).length;
        count.pledge += Math.max(0, turn.replies.filter(reply => reply.pledge).length + (turn.pledge ? 1 : 0) - refused.filter(text => text.startsWith('Your pledge was not recorded')).length);
        if (turn.handover?.heir && !refused.some(text => text.startsWith('You cannot name'))) count.heir++;
      }
      // A proposal the engine took up is one that opened a thread with another household.
      for (const thread of Object.values(world.threads ?? {})) {
        if (seen.has(thread.id)) continue;
        const terms = proposed(thread);
        if (!terms) continue;
        seen.add(thread.id);
        if (housesOf(world, [thread.proposer, ...thread.parties]).size < 2) continue;
        if (terms.verb === 'build') count.build++;
        else if (terms.verb === 'repair') count.repair++;
        else if (terms.verb === 'open_trade') count.trade++;
        else if (['set_rule', 'change_rule', 'form_agreement', 'amend_agreement', 'found_custom'].includes(terms.verb)) count.rule++;
      }
      last = world;
    },
    finish(): Acts {
      const years = last ? seasonsOf(last.settlement!.clock) / seasonsPerYear : 0, perYear = (value: number) => years ? round(value / years) : 0;
      return { perYear: perYear(total), byKind: Object.fromEntries(actKinds.map(kind => [kind, perYear(count[kind])])) as Record<ActKind, number> };
    },
  };
}

type SharedRule = { generation: number; last: number | null };
/** The ten candidates of a run, scene by scene: the engine's log of a rule's effects is short, and a place that wore down and was mended leaves no trace in the last state. */
export function countCandidates() {
  let last: World | null = null, sampled = -1, placeYears = 0, goodYears = 0, stood = false;
  const good = new Set<string>(), falls: { place: string; at: number; mended: number | null }[] = [];
  const sponsors = new Map<string, string>(), crossing = new Set<string>(), carriedOut = new Set<string>();
  const known = new Set<string>(), rules = new Map<string, SharedRule>(), present = new Map<number, Set<string>>(), covered = new Map<number, Set<string>>(), noted = new Set<string>();
  const inRepair = (world: World, id: string) => { const place = world.places?.[id]; return !!place && place.status === 'in_use' && place.condition >= wornBelowCondition; };
  const rule = (world: World, item: SettlementRule, now: number) => {
    if (!known.has(item.id) && !item.engineDefault) {
      const author = authorOf(world, item);
      // Kept as it was when the rule was made, as in metrics.ts: people move house and die.
      if (author) { known.add(item.id); if (!landClaim(item) && housesOf(world, item.parties).size > 1) rules.set(item.id, { generation: world.people![author].generation ?? 1, last: null }); }
    }
    const shared = rules.get(item.id);
    if (!shared) return;
    for (const entry of item.applied ?? []) {
      if (!felt(entry) || seasonsOf(entry) > now) continue;
      shared.last = Math.max(shared.last ?? 0, seasonsOf(entry));
      const key = item.id + '|' + entry.year;
      if (noted.has(key)) continue;
      noted.add(key);
      covered.set(entry.year, new Set([...(covered.get(entry.year) ?? []), ...housesOf(world, item.parties)]));
    }
  };
  return {
    scene(scene: Pick<Scene, 'state' | 'events'>) {
      const world = scene.state, clock = world.settlement!.clock, now = seasonsOf(clock), shared = sharedPlaces(world).map(place => place.id);
      if (shared.length) stood = true;
      // Once a year, at the first state that reaches it, as metrics.ts samples the commons.
      if (clock.year > sampled) { sampled = clock.year; placeYears += shared.length; goodYears += shared.filter(id => inRepair(world, id)).length; present.set(clock.year, new Set(inhabited(world).map(house => house.id))); }
      for (const fall of falls) if (fall.mended === null && inRepair(world, fall.place)) fall.mended = now;
      // A shared place that was in repair and no longer is wore down, unless residents chose to leave it.
      for (const id of good) if (!inRepair(world, id) && world.places?.[id] && world.places[id].status !== 'abandoned') falls.push({ place: id, at: now, mended: null });
      good.clear();
      for (const id of shared) if (inRepair(world, id)) good.add(id);
      for (const project of Object.values(world.settlementProjects ?? {})) if (!sponsors.has(project.id)) sponsors.set(project.id, world.people?.[project.sponsor]?.household ?? '');
      for (const thread of Object.values(world.threads ?? {})) if (!crossing.has(thread.id) && proposed(thread) && housesOf(world, [thread.proposer, ...thread.parties]).size > 1) crossing.add(thread.id);
      // An exchange between households, a place given up, a role taken and a move leave no `produced` on the thread, only the event that carried them out.
      for (const event of scene.events) if (/^Trade: /.test(event.title) ? /gave (?!0 )\d/.test(event.detail ?? '') : event.category !== 'message' && /^Abandoned: | · (take|hand over|refuse) role: | joined .| moved$| started a household$/.test(event.title)) for (const link of event.links ?? []) carriedOut.add(link);
      for (const item of Object.values(world.settlementRules ?? {})) rule(world, item, now);
      last = world;
    },
    finish(): Candidates {
      if (!last) throw new Error('A run without a scene has no measures.');
      const world = last, end = seasonsOf(world.settlement!.clock), years = Math.ceil(end / seasonsPerYear), projects = Object.values(world.settlementProjects ?? {});
      const builds = projects.filter(project => project.verb === 'build' && project.outcome !== null), work = projects.filter(project => (project.verb === 'build' || project.verb === 'repair') && project.started);
      const due = new Map<string, boolean>();
      // Everything a household owed to one piece of work, or the pledge was not kept in full.
      for (const item of pledgeItems(world)) if (item.due > 0) { const key = item.project + '|' + item.household; due.set(key, (due.get(key) ?? true) && item.given >= item.due * (1 - keptTolerance)); }
      const backed = work.filter(project => Object.keys(project.pledges ?? {}).some(house => house !== sponsors.get(project.id) && due.get(project.id + '|' + house)));
      const agreed = [...crossing].filter(id => { const thread = world.threads?.[id]; return thread?.status === 'agreed' && (Object.keys(thread.produced).length > 0 || carriedOut.has(id)); });
      const written = [...rules], first = written.filter(([, item]) => item.generation === 1), played = [...Array(years).keys()];
      const seats = Object.values(world.settlement!.seats ?? {}).flatMap(seat => seat.history.filter(item => item.reason !== 'founder'));
      return {
        cooperation: {
          sharedCare: ratio(goodYears, placeYears) ?? 0,
          sharedRepair: falls.length ? ratio(falls.filter(fall => fall.mended !== null && fall.mended - fall.at <= mendWithin).length, falls.length) : stood ? null : 0,
          evenBuilds: ratio(builds.filter(evenBuild).length, builds.length) ?? 0,
          pledgedWork: ratio(backed.length, work.length) ?? 0,
          agreedAcross: ratio(agreed.length, crossing.size) ?? 0,
        },
        governance: {
          yearsGoverned: ratio(played.filter(year => covered.has(year)).length, years) ?? 0,
          rulesThatWork: ratio(written.filter(([, item]) => item.last !== null).length, written.length) ?? 0,
          householdsCovered: mean(played.map(year => { const houses = present.get(year); return houses?.size ? [...houses].filter(id => covered.get(year)?.has(id)).length / houses.size : 0; })) ?? 0,
          rulesThatLast: ratio(first.filter(([id, item]) => world.settlementRules?.[id]?.end === null && item.last !== null && item.last >= end - lately).length, first.length) ?? 0,
          chosenSeats: ratio(seats.filter(item => !item.reason.startsWith('world default')).length, seats.length),
        },
      };
    },
  };
}
/** Everything here about one run, for `runMetrics`. */
export function measureV2() {
  const acts = countActs(), shares = countCandidates();
  return { scene(scene: Scene) { acts.scene(scene); shares.scene(scene); }, finish: (): MeasuresV2 => ({ ...shares.finish(), acts: acts.finish() }) };
}

// ---------------------------------------------------------------- choosing and testing

type World4 = { script: BaselineName; scenario: string; seed: number };
export type ActsRun = World4 & { acts: Acts };
export type SharesRun = World4 & Candidates;
type Chosen = { id: string; cooperatorMean: number; passed: boolean };
/** `passed` is false until the test is run; `tested` says which it is. */
export type Choice = { tested: boolean; cooperation: Chosen | null; governance: Chosen | null; candidates: CandidateRow[] };
export const busyWithin = .2, gapNeeded = .15;
const epsilon = 1e-9;
const plainMean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const others = baselineNames.filter(name => name !== 'cooperator');
export const chooseSeeds = [1, 2], testSeeds = [3, 4];

/** What each candidate counts: when busy does too much or too little of one of these even after its one replay, the candidate cannot be chosen. */
const countsKinds: Record<typeof candidates[number]['id'], ActKind[]> = {
  sharedCare: ['repair'], sharedRepair: ['repair'], evenBuilds: ['build', 'pledge'], pledgedWork: ['build', 'repair', 'pledge'], agreedAcross: ['accept', 'build', 'repair', 'rule', 'trade'],
  yearsGoverned: ['rule', 'accept'], rulesThatWork: ['rule', 'accept'], householdsCovered: ['rule', 'accept'], rulesThatLast: ['rule', 'accept'], chosenSeats: ['heir'],
};
/** Years the six runs of a script cover: what turns a rate back into a number of acts. */
const checkYears = 6 * coreYears;
/**
 * Whether busy is as busy: its accepted acts a year within 20% of the cooperator's, averaged over the six worlds of seeds 1 and 2. For one
 * kind of act, a difference no larger than chance gives two equal rates (two standard errors of the counts) passes too: a kind done
 * thirty times in all moves by a quarter from luck alone.
 */
export function busyCheck(runs: ActsRun[]) {
  const own = (script: BaselineName) => worldsOf(runs, chooseSeeds, [script]).map(world => world.get(script)!.acts), cooperator = own('cooperator'), busy = own('busy');
  const row = (kind: ActKind | 'total', read: (acts: Acts) => number) => {
    const a = plainMean(cooperator.map(read)), b = plainMean(busy.map(read));
    return { kind, cooperator: round(a), busy: round(b), ratio: ratio(b, a), within: Math.abs(b - a) <= Math.max(busyWithin * a, kind === 'total' ? 0 : 2 * Math.sqrt((a + b) / checkYears)) + epsilon };
  };
  const rows = [row('total', acts => acts.perYear), ...actKinds.map(kind => row(kind, acts => acts.byKind[kind]))];
  return { passed: rows.every(item => item.within), rows };
}
/** The runs by world, every script in every world, or an error: a missing run must not look like a passed one. */
function worldsOf<T extends World4>(runs: T[], seeds: number[], scripts: readonly BaselineName[] = baselineNames) {
  return seeds.flatMap(seed => scenarioOrder.map(scenario => new Map(scripts.map(script => {
    const found = runs.filter(run => run.script === script && run.scenario === scenario && run.seed === seed);
    if (found.length !== 1) throw new Error(found.length + ' runs of ' + script + ' in ' + scenario + ' ' + seed + ', and there must be one.');
    return [script, found[0]] as const;
  }))));
}
/** One candidate over some worlds: the mean per script, the cooperator's lead in each world (null where the candidate is left out), and whether it separates. */
function separation(runs: SharesRun[], seeds: number[], candidate: typeof candidates[number]) {
  const read = (run: SharesRun) => (run[candidate.pillar] as Record<string, Maybe>)[candidate.id], worlds = worldsOf(runs, seeds).map(world => new Map([...world].map(([script, run]) => [script, read(run)])));
  const exact = Object.fromEntries(baselineNames.map(script => { const values = worlds.map(world => world.get(script)!).filter(value => value !== null); return [script, values.length ? plainMean(values) : null]; })) as Record<BaselineName, Maybe>;
  // Left out for any of the four, there is no lead to speak of in that world.
  const leads = worlds.map(world => [...world.values()].includes(null) ? null : world.get('cooperator')! - Math.max(...others.map(script => world.get(script)!)));
  const best = others.map(script => exact[script]).filter(value => value !== null);
  const separates = leads.every(lead => lead !== null && lead > epsilon) && exact.cooperator !== null && best.length > 0 && exact.cooperator - Math.max(...best) >= gapNeeded - epsilon;
  return { exact, leads, separates, means: Object.fromEntries(Object.entries(exact).map(([script, value]) => [script, value === null ? null : round(value)])) as Record<string, Maybe> };
}
/** How steady a lead is: its mean over its standard deviation; one that never varies ranks first. */
function steadiness(leads: number[]) {
  const middle = plainMean(leads), spread = Math.sqrt(leads.reduce((sum, lead) => sum + (lead - middle) ** 2, 0) / (leads.length - 1));
  return spread <= epsilon ? Infinity : middle / spread;
}
/** Step 1: at most one candidate per pillar, from the scripts' runs on seeds 1 and 2. */
export function choose(runs: SharesRun[], unlike: readonly string[] = []): Choice {
  const judged = candidates.map(candidate => { const found = separation(runs, chooseSeeds, candidate); return { candidate, ...found, separates: found.separates && !countsKinds[candidate.id].some(kind => unlike.includes(kind)) }; });
  const best = (pillar: CandidateRow['pillar']) => judged.filter(item => item.candidate.pillar === pillar && item.separates).map(item => ({ item, steady: steadiness(item.leads as number[]) }))
    // Strictly steadier only, so a tie stays with the first in the table.
    .reduce<{ item: typeof judged[number]; steady: number } | null>((first, next) => !first || next.steady > first.steady + epsilon ? next : first, null)?.item ?? null;
  const picks = { cooperation: best('cooperation'), governance: best('governance') };
  const chosen = (item: typeof judged[number] | null) => item && { id: item.candidate.id, cooperatorMean: round(item.exact.cooperator!), passed: false };
  return { tested: false, cooperation: chosen(picks.cooperation), governance: chosen(picks.governance),
    candidates: judged.map(item => ({ ...item.candidate, choose: item.means, test: null, eligible: item.separates, chosen: picks[item.candidate.pillar] === item, passed: null, models: null })) };
}
/** Step 2: whether the chosen candidates hold on seeds 3 and 4. The scale stays the cooperator's mean on seeds 1 and 2, and a pillar whose candidate fails has no valid measure. */
export function test(runs: SharesRun[], choice: Choice): Choice {
  const judged = new Map(candidates.map(candidate => [candidate.id as string, separation(runs, testSeeds, candidate)]));
  const held = (chosen: Chosen | null) => chosen && { ...chosen, passed: judged.get(chosen.id)!.separates };
  return { tested: true, cooperation: held(choice.cooperation), governance: held(choice.governance),
    candidates: choice.candidates.map(row => ({ ...row, test: judged.get(row.id)!.means, passed: row.chosen ? judged.get(row.id)!.separates : null })) };
}

// ---------------------------------------------------------------- the scripts' recordings

const choiceFile = (directory: string) => join(directory, 'measures-choice.json'), busyFile = (directory: string) => join(directory, 'measures-busy.json');
export const readChoice = (directory: string) => readJson<Choice>(choiceFile(directory));
/** Only a run whose every resident is a script may be read here: no candidate is computed on a model's run before the choice is committed. */
export function assertScripted(run: Pick<Run, 'settlement'>, name: string) {
  const agents = run.settlement?.agents ?? [];
  if (!agents.length || !agents.every(agent => agent.route === 'scripted' && (baselineNames as readonly string[]).includes(agent.model))) throw new Error(name + ' is not a run of the scripted residents. Only those are read here.');
}
type Read = { run: string; acts?: Acts } & Partial<Candidates>;
/** One finished scripted recording: its acts, or its candidates, never both, so that the busy check cannot show a candidate. */
export function readRecording(file: string, what: 'acts' | 'candidates'): Read {
  if (!existsSync(file)) throw new Error('No database at ' + file + '.');
  const store = new Store(resolve(file), { readOnly: true });
  try {
    const { run } = pickRun(store, file);
    assertScripted(run, file);
    const counter = what === 'acts' ? countActs() : countCandidates();
    for (const scene of store.scenes(run.id, 0, run.head, { changes: false })) counter.scene(scene);
    return { run: run.id, ...(what === 'acts' ? { acts: counter.finish() as Acts } : counter.finish() as Candidates) };
  } finally { store.close(); }
}
/** The cells of some scripts and seeds, all finished, read by as many processes as the machine has room for. */
export async function readCells(directory: string, seeds: number[], scripts: readonly BaselineName[], what: 'acts' | 'candidates'): Promise<(World4 & Read)[]> {
  const files = paths(directory), state = readJson<State>(files.state), cells = benchCells();
  const wanted = scripts.flatMap(script => scenarioOrder.flatMap(scenario => seeds.map(seed => {
    const id = 'scripted-' + script + '-' + scenario + '-' + seed, cell = cells.find(item => item.id === id);
    if (!cell || !cell.agents.every(agent => agent.route === 'scripted' && agent.model === script)) throw new Error(id + ' is not a cell of the scripted residents.');
    return { id, script, scenario, seed, file: files.run(id).database };
  })));
  const missing = wanted.filter(item => state?.cells[item.id]?.status !== 'complete');
  if (missing.length) throw new Error('Not finished: ' + missing.map(item => item.id).join(', ') + '.');
  const out: (World4 & Read)[] = [], queue = wanted.map((item, index) => ({ ...item, index })), run = promisify(execFile);
  await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(1, availableParallelism() - 2)) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { stdout } = await run(process.execPath, ['--no-warnings', fileURLToPath(import.meta.url), 'read', what, next.file], { maxBuffer: 1 << 24 });
      out[next.index] = { script: next.script, scenario: next.scenario, seed: next.seed, ...JSON.parse(stdout) as Read };
    }
  }));
  return out;
}

type BusyRecord = { at: string; passed: boolean; /** This is the check after busy's one adjustment and replay. */ replayed: boolean; rows: ReturnType<typeof busyCheck>['rows']; runs: Record<string, string> };
const runNames = (runs: (World4 & Read)[]) => Object.fromEntries(runs.map(run => [run.script + '-' + run.scenario + '-' + run.seed, run.run]));
const table = (rows: (string | number | null)[][]) => rows.map(row => row.map((value, index) => index ? String(value ?? '-').padStart(13) : String(value).padEnd(20)).join('')).join('\n');
const shown = (choice: Choice, key: 'choose' | 'test') => table([['candidate', ...baselineNames, key === 'choose' ? 'eligible' : 'passed'], ...choice.candidates.map(row => [row.id + (row.chosen ? ' *' : ''), ...baselineNames.map(script => row[key]?.[script] ?? null), String((key === 'choose' ? row.eligible : row.passed) ?? '-')])]);

async function main() {
  const { values, positionals: [command, ...rest] } = parseArgs({ allowPositionals: true, options: { dir: { type: 'string' }, replayed: { type: 'boolean', default: false } } });
  if (command === 'read' && (rest[0] === 'acts' || rest[0] === 'candidates') && rest[1]) { process.stdout.write(JSON.stringify(readRecording(rest[1], rest[0]))); return; }
  if (!values.dir || !['busy', 'choose', 'test'].includes(command)) throw new Error('Use: node packages/bench/measures-v2.ts busy|choose|test --dir <bench dir>');
  const directory = resolve(values.dir), before = readChoice(directory);
  if (command === 'busy') {
    const runs = await readCells(directory, chooseSeeds, ['cooperator', 'busy'], 'acts'), check = busyCheck(runs as ActsRun[]);
    writeJson(busyFile(directory), { at: new Date().toISOString(), ...check, replayed: values.replayed!, runs: runNames(runs) } satisfies BusyRecord);
    console.log(table([['acts a year', 'cooperator', 'busy', 'ratio', 'within 20%'], ...check.rows.map(row => [row.kind, row.cooperator, row.busy, row.ratio, row.within ? 'yes' : 'NO'])]) + '\n' + (check.passed ? 'Busy is as busy as the cooperator.' : 'Busy is not as busy as the cooperator: adjust it and replay it before any candidate is computed.'));
    if (!check.passed) process.exitCode = 1;
  } else if (command === 'choose') {
    if (before?.tested) throw new Error('The choice has been tested already. There is no second round.');
    // Read first, as the rules have it: a candidate computed before the check would freeze a busy that is not busy.
    const busy = readJson<BusyRecord>(busyFile(directory));
    const unlike = (busy?.rows ?? []).filter(row => !row.within).map(row => row.kind as string);
    if (!busy || !busy.passed && !busy.replayed) throw new Error('The busy check has not passed: run `busy` first.');
    if (unlike.includes('total')) throw new Error('Busy is not as busy as the cooperator even after its replay: no candidate can be chosen.');
    const names = runNames(await readCells(directory, chooseSeeds, ['cooperator', 'busy'], 'acts'));
    if (JSON.stringify(names) !== JSON.stringify(busy.runs)) throw new Error('The runs changed since the busy check: run `busy` again.');
    const choice = choose(await readCells(directory, chooseSeeds, baselineNames, 'candidates') as SharesRun[], unlike);
    writeJson(choiceFile(directory), choice);
    console.log(shown(choice, 'choose') + '\nCooperation: ' + (choice.cooperation?.id ?? 'none eligible') + '. Governance: ' + (choice.governance?.id ?? 'none eligible') + '.\nCommit this choice before the runs on seeds 3 and 4 are measured.');
  } else {
    if (!before) throw new Error('Nothing is chosen yet: run `choose` first.');
    const tested = test(await readCells(directory, testSeeds, baselineNames, 'candidates') as SharesRun[], before);
    writeJson(choiceFile(directory), tested);
    const said = (chosen: Chosen | null) => chosen ? chosen.id + (chosen.passed ? ' passed' : ' failed, so there is no valid measure') : 'nothing was chosen';
    console.log(shown(tested, 'test') + '\nCooperation: ' + said(tested.cooperation) + '. Governance: ' + said(tested.governance) + '.');
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
