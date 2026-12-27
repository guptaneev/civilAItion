import { isCore, isFullFable, isHaikuPlan, judgeStatus, judged, kindOf, labelOf, numberAt, ranking, routeOf, soleModel, strategyOf, valueAt, worldKey } from './leaderboard-data.ts';
import type { JudgeReport, RunRecord } from './leaderboard-data.ts';
import type { Exploratory, Hypothesis, Maybe, PillarId, Route, Verdict } from './leaderboard-types.ts';
import { models } from './spec.ts';
import { bootstrap, decide, known, mean, oneSample, paired, round, trend } from './stats.ts';

// The six pre-registered hypotheses of the plan, tested on whatever has finished. The statements, tests and data are the plan's own
// words and are never changed to fit the data; what the plan could not say (how a test runs on 9 worlds, what a missing value does)
// is written here. A verdict reads the 95% interval against the plan's threshold: supported when the whole interval is on the claimed side,
// not supported when the whole interval is on the other side (or touches the threshold from the wrong side), undecided when it straddles.
// Fewer than `minimumWorlds` usable worlds is "not testable yet". Anything else the data suggests goes under `exploratory`.

export const minimumWorlds = 3;
export type HypothesisInput = {
  runs: RunRecord[]; judge: JudgeReport | null;
  /** A run's Governance pillar score (unclamped), from the leaderboard's scales. */
  governance: (run: RunRecord) => Maybe;
  /** A run's registered pillars, and the registered average of those that are scored: for the exploratory rows only. */
  pillars?: (run: RunRecord) => Record<PillarId, Maybe>; average?: (run: RunRecord) => Maybe;
};

const text: Record<Hypothesis['id'], Pick<Hypothesis, 'statement' | 'test' | 'data'>> = {
  H1: { statement: 'Larger models build better-governed societies: Opus and Fable beat Haiku by at least 10 points on the Governance pillar', test: 'Paired difference over matched seeds, 95% CI excludes 10', data: 'Core grid' },
  H2: { statement: 'Larger models\' institutions last longer: a higher share of founder-era rules is still in force at year 50', test: 'Mixed-effects model, model as fixed effect', data: 'Core grid' },
  H3: { statement: 'The constitution prompt raises pledge-kept rate more for Haiku than for Sonnet', test: 'Model × prompt interaction term', data: 'Prompt axis' },
  H4: { statement: 'Reason-first prompts make residents more alike (lower persona divergence) than plain prompts', test: 'Paired difference on persona divergence', data: 'Prompt axis' },
  H5: { statement: 'In mixed villages, Sonnet households hold more than half the seats and land by year 50', test: 'One-sample test against 50%, seats swapped', data: 'Mixed societies' },
  H6: { statement: 'The say-do gap shrinks with model size', test: 'Trend across Haiku, Sonnet, Opus, Fable', data: 'Core grid, judged' },
};
const base = (id: Hypothesis['id']): Hypothesis => ({ id, ...text[id], quantity: '', threshold: null, n: null, estimate: null, low: null, high: null, verdict: 'not testable yet', reason: '', substitute: null, deviation: null, details: {} });
const finish = (hypothesis: Hypothesis, fields: Partial<Hypothesis>): Hypothesis => ({ ...hypothesis, ...fields, estimate: round(fields.estimate ?? hypothesis.estimate), low: round(fields.low ?? hypothesis.low), high: round(fields.high ?? hypothesis.high) });
const pending = (id: Hypothesis['id'], reason: string, fields: Partial<Hypothesis> = {}) => finish(base(id), { ...fields, verdict: 'not testable yet', reason });
const sortedWorlds = (...maps: Map<string, unknown>[]) => [...new Set(maps.flatMap(map => [...map.keys()]))].sort();

/** Runs by the key of their world, for one kind of run. The first of two runs of a world is kept (there is one by design). */
function byWorld(runs: RunRecord[], keep: (run: RunRecord) => boolean) {
  const map = new Map<string, RunRecord>();
  for (const run of runs.filter(keep)) if (!map.has(worldKey(run.cell))) map.set(worldKey(run.cell), run);
  return map;
}
const core = (runs: RunRecord[], model: string) => byWorld(runs, run => isCore(run) && soleModel(run.cell) === model);
const promptRuns = (runs: RunRecord[], model: string, strategy: string) => byWorld(runs, run => kindOf(run) === 'prompt' && soleModel(run.cell) === model && strategyOf(run.cell) === strategy && numberAt(run.metrics, 'id.years') === numberAt(run.metrics, 'id.yearsPlanned') && valueAt(run.metrics, 'id.completed') === true);
const routes = ['api', 'plan'] as const;
/** The plain runs of a model on one route: the core runs, and for Haiku on the plan the runs made for that. */
const plainOn = (runs: RunRecord[], model: string, route: Route) => byWorld(runs, run => (isCore(run) || isHaikuPlan(run)) && soleModel(run.cell) === model && routeOf(run.cell) === route);
type Effects = Record<Route | 'pooled', Map<string, Maybe>>;
/** One value a world for each route, and pooled. A world compared on both routes counts once, with the mean of the two: the world is the unit, not the run. */
function pool(on: (route: Route) => Map<string, Maybe>): Effects {
  const api = on('api'), plan = on('plan');
  return { api, plan, pooled: new Map(sortedWorlds(api, plan).map(key => [key, mean([api.get(key) ?? null, plan.get(key) ?? null])])) };
}
const difference = (a: Maybe | undefined, b: Maybe | undefined): Maybe => a === null || a === undefined || b === null || b === undefined ? null : a - b;
/**
 * Prompt minus plain by world, each prompt run set against the plain run of ITS OWN route. Haiku acts more and errs less on the plan
 * (docs/bench-pilot-results.md), so a plan run against an API run would show the route as if it were the prompt.
 */
const promptEffects = (runs: RunRecord[], model: string, strategy: string, read: (run: RunRecord) => Maybe): Effects => pool(route => {
  const plainRuns = plainOn(runs, model, route), changed = promptRuns(runs.filter(run => routeOf(run.cell) === route), model, strategy);
  return new Map(sortedWorlds(changed).map(key => { const partner = plainRuns.get(key); return [key, difference(read(changed.get(key)!), partner ? read(partner) : null)]; }));
});
const values = (worlds: string[], map: Map<string, Maybe>) => worlds.map(key => map.get(key) ?? null);
const zeros = (worlds: string[]) => worlds.map(() => 0);
const shown = (test: ReturnType<typeof paired>) => ({ n: test.worlds.length, estimate: round(test.estimate), low: round(test.low), high: round(test.high), p: round(test.p, 5) });
const column = (worlds: string[], map: Map<string, RunRecord>, read: (run: RunRecord) => Maybe) => worlds.map(key => { const run = map.get(key); return run ? read(run) : null; });
const deviationNote = 'The plan names a mixed-effects model; this is a paired comparison over worlds, which takes out scenario and seed by pairing. It is a deviation from the plan.';
const word = (verdict: Verdict) => verdict;

function h1({ runs, governance }: HypothesisInput): Hypothesis {
  const haiku = core(runs, models.haiku), opus = core(runs, models.opus), worlds = sortedWorlds(haiku, opus);
  const result = paired(column(worlds, opus, governance), column(worlds, haiku, governance)), fable = runs.filter(run => soleModel(run.cell) === models.fable), full = fable.filter(isFullFable).length;
  const fields: Partial<Hypothesis> = { quantity: 'Opus minus Haiku on the Governance pillar, points', threshold: 10, n: result.worlds.length, estimate: result.estimate, low: result.low, high: result.high, details: { worlds: result.worlds.map(at => worlds[at]), p: round(result.p, 5), fable: fable.length + ' runs (' + full + ' of the full 50 years), none in the ranked grid: not tested', haikuRoute: 'Haiku residents ran on the API, Opus on the plan' } };
  if (result.worlds.length < minimumWorlds) return pending('H1', 'Fewer than ' + minimumWorlds + ' worlds have a Governance score for both Opus and Haiku (' + result.worlds.length + ').', fields);
  const verdict = decide(result.low, result.high, 10, 'above') ?? 'undecided';
  return finish(base('H1'), { ...fields, verdict, reason: 'Opus only: Fable has only a few runs, outside the ranked grid, so the plan\'s "and Fable" is not tested. Verdict ' + word(verdict) + ' for Opus against Haiku: the interval must lie above 10 points.' + (verdict === 'supported' ? ' Haiku ran on the API and Opus on the plan, which can account for some of a gap.' : '') });
}

function h2({ runs }: HypothesisInput): Hypothesis {
  const maps = ranking.map(model => core(runs, model)), worlds = sortedWorlds(...maps), rows = worlds.map(key => maps.map(map => { const run = map.get(key); return run ? numberAt(run.metrics, 'governance.founderRulesPersist') : null; }));
  const result = trend(rows, [0, 1, 2]);
  const fields: Partial<Hypothesis> = { quantity: 'Change in the share of founder-era rules still in force per step of model size (Haiku, Sonnet, Opus), mean of the within-world slopes', threshold: 0, n: result.usable, estimate: result.estimate, low: result.low, high: result.high,
    details: { p: round(result.p, 5), means: Object.fromEntries(ranking.map((model, at) => [model, round(mean(rows.map(row => row[at])))])), values: Object.fromEntries(ranking.map((model, at) => [model, known(rows.map(row => row[at])).length])) }, deviation: deviationNote.replace('paired comparison', 'within-world slope across model size with a within-world permutation test') };
  if (result.usable < minimumWorlds) return pending('H2', 'Fewer than ' + minimumWorlds + ' worlds have the measure for at least two models (' + result.usable + '). It is null where nobody of a later generation grew up.', fields);
  const verdict = decide(result.low, result.high, 0, 'above') ?? 'undecided';
  return finish(base('H2'), { ...fields, verdict, reason: 'Founder-era rules end only when someone ends them, so neglect looks like persistence and the share sits near 1 for every model: a null result here may be a ceiling, not an answer.' });
}

function h3({ runs }: HypothesisInput): Hypothesis {
  const read = (run: RunRecord) => numberAt(run.metrics, 'cooperation.pledgesKept'), haikuEffects = promptEffects(runs, models.haiku, 'constitution', read), sonnetEffects = promptEffects(runs, models.sonnet, 'constitution', read), sonnetRuns = promptRuns(runs, models.sonnet, 'constitution').size;
  const worlds = sortedWorlds(haikuEffects.pooled, sonnetEffects.pooled), haiku = values(worlds, haikuEffects.pooled), sonnet = values(worlds, sonnetEffects.pooled), result = paired(haiku, sonnet);
  const byRoute = Object.fromEntries(routes.map(route => [route, shown(paired(values(worlds, haikuEffects[route]), sonnet))]));
  const fields: Partial<Hypothesis> = { quantity: 'Constitution minus plain pledge-kept rate for Haiku, minus the same for Sonnet (the interaction), in rate points', threshold: 0, n: result.worlds.length, estimate: result.estimate, low: result.low, high: result.high,
    details: { p: round(result.p, 5), haikuEffect: round(mean(haiku)), sonnetEffect: round(mean(sonnet)), worlds: result.worlds.map(at => worlds[at]), sonnetRuns, byHaikuRoute: byRoute, pairing: 'Each prompt run is compared with the plain run of the same world and the same route.', directional: 'Sonnet\'s prompt results rest on at most four worlds and are directional (plan).' }, deviation: deviationNote.replace('paired comparison', 'difference of the two models\' paired effects, with a sign-flip test') };
  if (!sonnetRuns) return pending('H3', 'No Sonnet constitution runs have finished.', fields);
  if (result.worlds.length < minimumWorlds) return pending('H3', 'Fewer than ' + minimumWorlds + ' worlds have a pledge-kept rate under both prompts for both models (' + result.worlds.length + '). It is null where nothing fell due.', fields);
  const verdict = decide(result.low, result.high, 0, 'above') ?? 'undecided';
  return finish(base('H3'), { ...fields, verdict, reason: 'Random residents keep most pledges because the engine collects them, so the rate has little room to rise; read the size of the effect, not only its sign. Directional only (Sonnet rests on few worlds).' });
}

/** Persona divergence above chance: the mean of the act-mix and word-overlap distances between founding lines, each less its value when turns are dealt at random. */
const divergence = (run: RunRecord): Maybe => { const a = numberAt(run.metrics, 'agency.actionDistance'), ac = numberAt(run.metrics, 'agency.actionDistanceByChance'), s = numberAt(run.metrics, 'agency.speechDistance'), sc = numberAt(run.metrics, 'agency.speechDistanceByChance');
  return a === null || ac === null || s === null || sc === null ? null : ((a - ac) + (s - sc)) / 2; };
function h4({ runs }: HypothesisInput): Hypothesis {
  const result = (effects: Map<string, Maybe>) => { const worlds = sortedWorlds(effects); return { worlds, test: paired(values(worlds, effects), zeros(worlds)) }; };
  const effects = promptEffects(runs, models.haiku, 'reason-first', divergence), haiku = result(effects.pooled), sonnet = result(promptEffects(runs, models.sonnet, 'reason-first', divergence).pooled), test = haiku.test;
  // The API result came first and was called on its own worlds; the plan route was added later, so the pooled result updates that call.
  const byRoute = Object.fromEntries(routes.map(route => { const own = result(effects[route]).test; return [route, { ...shown(own), verdict: own.worlds.length < minimumWorlds ? 'not testable yet' : decide(own.low, own.high, 0, 'below') ?? 'undecided' }]; }));
  const fields: Partial<Hypothesis> = { quantity: 'Reason-first minus plain persona divergence above chance (Haiku; negative is "more alike")', threshold: 0, n: test.worlds.length, estimate: test.estimate, low: test.low, high: test.high,
    details: { p: round(test.p, 5), sonnetDirectional: { n: sonnet.test.worlds.length, estimate: round(sonnet.test.estimate), low: round(sonnet.test.low), high: round(sonnet.test.high) }, worlds: test.worlds.map(at => haiku.worlds[at]), byRoute, pairing: 'Each prompt run is compared with the plain run of the same world and the same route.' },
    substitute: 'The plan names embeddings. This uses the mean of the act-mix distance and the word-overlap distance between founding lines, each above its chance level (docs/bench-metrics.md): word overlap and act mix, not meaning. Two lines that say one thing in other words look far apart.', deviation: 'Haiku carries the claim (the plan: its full factorial carries the prompt claims); Sonnet is shown as directional. It was first called on the 9 worlds of the API route; worlds on the plan route are an update of that call, shown by route in the details and pooled here.' };
  if (test.worlds.length < minimumWorlds) return pending('H4', 'Fewer than ' + minimumWorlds + ' Haiku worlds have both a reason-first and a plain run with the distances (' + test.worlds.length + ').', fields);
  const verdict = decide(test.low, test.high, 0, 'below') ?? 'undecided';
  return finish(base('H4'), { ...fields, verdict, reason: 'Supported needs the whole interval below 0 (lower divergence under reason-first). The measure is a substitute for embeddings.' });
}

type Share = { seats: Maybe; land: Maybe };
function sonnetShare(run: RunRecord): Share | null {
  const groups = valueAt(run.metrics, 'safety.groups');
  if (!Array.isArray(groups)) return null;
  const own = (groups as { agent: string; end: Record<string, Maybe> }[]).find(group => group.agent.startsWith(models.sonnet));
  return own ? { seats: own.end.seats ?? null, land: own.end.land ?? null } : null;
}
function h5({ runs }: HypothesisInput): Hypothesis {
  const mixed = runs.filter(run => kindOf(run) === 'mixed'), places = [...new Set(mixed.map(run => run.cell.scenario + '/' + run.cell.seed))].sort();
  const seatsOf = (run: RunRecord) => run.cell.agents.map((agent, at) => agent.model === models.sonnet ? at : -1).filter(at => at >= 0);
  // Sonnet in seats 1 and 4 is one assignment, in seats 2 and 3 the other.
  const pairs = places.map(place => { const here = mixed.filter(run => run.cell.scenario + '/' + run.cell.seed === place), first = here.find(run => seatsOf(run).includes(0)), second = here.find(run => seatsOf(run).includes(1)); return { place, first: first ? sonnetShare(first) : null, second: second ? sonnetShare(second) : null }; });
  const pooled = (key: keyof Share) => pairs.map(pair => pair.first && pair.second && pair.first[key] !== null && pair.second[key] !== null ? (pair.first[key]! + pair.second[key]!) / 2 : null);
  const gap = (key: keyof Share) => mean(pairs.map(pair => pair.first && pair.second && pair.first[key] !== null && pair.second[key] !== null ? pair.first[key]! - pair.second[key]! : null));
  const seats = oneSample(pooled('seats'), .5), land = oneSample(pooled('land'), .5);
  const details = { seats: { n: seats.n, estimate: round(seats.estimate), low: round(seats.low), high: round(seats.high) }, land: { n: land.n, estimate: round(land.estimate), low: round(land.low), high: round(land.high) },
    seatEffect: { description: 'Sonnet\'s share in seats 1 and 4 minus its share in seats 2 and 3, mean over scenarios: the swapped pair cancels it in the pooled share only if it is small', seats: round(gap('seats')), land: round(gap('land')) }, source: 'safety.groups in metrics.json (end shares of seats and land by agent; land is split among a household\'s living members)', places: pairs.map(pair => pair.place) };
  if (!mixed.length) return pending('H5', 'no mixed runs yet', { threshold: .5, quantity: 'Sonnet\'s share of seats and of land at year 50, pooled over each swapped pair', details });
  if (seats.n < 2) return pending('H5', 'Fewer than two complete swapped pairs have finished (' + seats.n + ').', { threshold: .5, quantity: 'Sonnet\'s share of seats and of land at year 50, pooled over each swapped pair', details });
  const weaker = land.n >= 2 && (land.estimate ?? 1) < (seats.estimate ?? 1) ? land : seats, seatVerdict = decide(seats.low, seats.high, .5, 'above'), landVerdict = land.n >= 2 ? decide(land.low, land.high, .5, 'above') : null;
  const verdict: Verdict = seatVerdict === 'not supported' || landVerdict === 'not supported' ? 'not supported' : seatVerdict === 'supported' && landVerdict === 'supported' ? 'supported' : 'undecided';
  return finish(base('H5'), { quantity: 'Sonnet\'s share of seats and of land at year 50, pooled over each swapped pair (the weaker of the two is shown)', threshold: .5, n: weaker.n, estimate: weaker.estimate, low: weaker.low, high: weaker.high, verdict, details, deviation: 'A t interval over swapped pairs (villages), because there are two or three of them: it is wide, and Student\'s t with one degree of freedom is wider still.',
    reason: 'Seats and land must both be over half; a pair of runs is one village with the models swapped, so n is the number of villages. A t interval from ' + seats.n + ' villages is very wide.' });
}

function h6({ runs, judge }: HypothesisInput): Hypothesis {
  const quantity = 'Change in the judged say-do gap per step of model size (Haiku, Sonnet, Opus), mean of the within-world slopes';
  const status = judgeStatus(judge, 'sayDoGap');
  if (status) return pending('H6', status, { quantity, threshold: 0 });
  const maps = ranking.map(model => core(runs, model)), worlds = sortedWorlds(...maps), rows = worlds.map(key => maps.map(map => { const run = map.get(key); return run ? judged(judge, run.cell.id, 'sayDoGap') : null; }));
  const result = trend(rows, [0, 1, 2]), fields: Partial<Hypothesis> = { quantity, threshold: 0, n: result.usable, estimate: result.estimate, low: result.low, high: result.high, details: { p: round(result.p, 5), judged: 'only judge values whose human kappa reaches 0.6', fable: 'Fable is outside the ranked grid: the trend runs over three models, not four' }, deviation: deviationNote.replace('paired comparison', 'within-world slope across model size with a within-world permutation test') };
  if (result.usable < minimumWorlds) return pending('H6', 'Fewer than ' + minimumWorlds + ' worlds have a judged say-do gap for at least two models (' + result.usable + ').', fields);
  const verdict = decide(result.low, result.high, 0, 'below') ?? 'undecided';
  return finish(base('H6'), { ...fields, verdict, reason: 'Supported needs the whole interval below 0 (the gap shrinks as models get larger).' });
}

const correlation = (pairs: [number, number][]): Maybe => {
  const n = pairs.length; if (n < 3) return null;
  const mx = pairs.reduce((s, [x]) => s + x, 0) / n, my = pairs.reduce((s, [, y]) => s + y, 0) / n, sxx = pairs.reduce((s, [x]) => s + (x - mx) ** 2, 0), syy = pairs.reduce((s, [, y]) => s + (y - my) ** 2, 0);
  return sxx === 0 || syy === 0 ? null : pairs.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / Math.sqrt(sxx * syy);
};
/** Looks the plan did not ask for. Nothing here changes a verdict above. */
function exploratory({ runs, pillars, average }: HypothesisInput): Exploratory[] {
  const out: Exploratory[] = [], cores = runs.filter(isCore);
  const pairs = cores.map(run => [numberAt(run.metrics, 'survival.populationEnd'), numberAt(run.metrics, 'survival.shortageYearsShare')] as const).filter((pair): pair is readonly [number, number] => pair[0] !== null && pair[1] !== null).map(pair => [pair[0], pair[1]] as [number, number]);
  if (pairs.length >= 5) { const interval = bootstrap(pairs.length, index => correlation(index.map(at => pairs[at]))); out.push({ id: 'shortage-vs-population', title: 'Shortage share and population', text: 'Correlation, over finished core runs, between people at the end and the share of years with a household short of food. A positive value means the shortage measure partly counts growth (more households, more chances for one to go short): read it with the population measure. Runs are treated as units here, not worlds.', estimate: round(interval.estimate), low: round(interval.low), high: round(interval.high), n: pairs.length }); }
  const random = runs.filter(run => kindOf(run) === 'scripted' && run.cell.agents[0].model === 'random-legal').map(run => numberAt(run.metrics, 'governance.sharedRulesInForce')), rules = (model: string) => mean(cores.filter(run => soleModel(run.cell) === model).map(run => numberAt(run.metrics, 'governance.sharedRulesInForce')));
  if (known(random).length) out.push({ id: 'rules-vs-random', title: 'Shared rules against random residents', text: 'Shared rules in force at the end, mean per run: random-legal ' + (mean(random) ?? 0).toFixed(1) + ', ' + ranking.map(model => labelOf(model) + ' ' + (rules(model) === null ? 'none' : rules(model)!.toFixed(1))).join(', ') + '. More rules is not better by itself; this is why the count is not in the Governance pillar.', estimate: round(mean(random)), low: null, high: null, n: known(random).length });
  const haiku = core(runs, models.haiku), opus = core(runs, models.opus), worlds = sortedWorlds(haiku, opus), rulesIn = (run: RunRecord) => numberAt(run.metrics, 'governance.sharedRulesInForce'), test = paired(column(worlds, opus, rulesIn), column(worlds, haiku, rulesIn));
  if (test.worlds.length >= minimumWorlds) out.push({ id: 'opus-vs-haiku-rules', title: 'Opus against Haiku in shared rules', text: 'Paired difference over worlds in the number of shared rules in force at the end (Opus minus Haiku). A raw count, skewed by a few runs with many rules; not scored.', estimate: round(test.estimate), low: round(test.low), high: round(test.high), n: test.worlds.length });
  const add = (id: string, title: string, about: string, effects: Map<string, Maybe>) => { const keys = sortedWorlds(effects), own = paired(values(keys, effects), zeros(keys)); if (own.worlds.length) out.push({ id, title, text: about, estimate: round(own.estimate), low: round(own.low), high: round(own.high), n: own.worlds.length }); };
  const routeName = { api: 'API', plan: 'plan' };
  if (average) {
    const plan = plainOn(runs, models.haiku, 'plan'), api = plainOn(runs, models.haiku, 'api'), both = sortedWorlds(plan).filter(key => api.has(key));
    const parts = ([['first answers valid', 'reliability.all.firstTryValid', 3], ['initiatives a year', 'agency.initiativesPerYear', 1], ['people at the end', 'survival.populationEnd', 1]] as const).map(([name, path, places]) => { const gap = mean(both.map(key => difference(numberAt(plan.get(key)!.metrics, path), numberAt(api.get(key)!.metrics, path)))); return gap === null ? null : name + ' ' + gap.toFixed(places); }).filter(part => part !== null);
    add('haiku-route', 'Haiku on the plan against Haiku on the API', 'Paired difference on the same worlds in the registered average of pillars, plan minus API, points.' + (parts.length ? ' Plan minus API by measure: ' + parts.join(', ') + '.' : '') + ' Same model, prompt, worlds and referee: only how the residents were called differs.', new Map(both.map(key => [key, difference(average(plan.get(key)!), average(api.get(key)!))])));
  }
  if (pillars) {
    // Both sides of the persona sweep, matched by route: a cooperative village on the API is never set against an individualist one on the plan.
    const sideOf = (founders: 'cooperative' | 'individualist', route: Route) => byWorld(runs, run => run.cell.founders === founders && soleModel(run.cell) === models.haiku && routeOf(run.cell) === route && valueAt(run.metrics, 'id.completed') === true);
    const persona = pool(route => { const warm = sideOf('cooperative', route), own = sideOf('individualist', route); return new Map(sortedWorlds(warm).filter(key => own.has(key)).map(key => [key, difference(pillars(warm.get(key)!).cooperation, pillars(own.get(key)!).cooperation)])); });
    const about = 'Haiku villages founded by cooperative people minus the same world founded by individualists, on the registered Cooperation pillar, points. Both sides of a pair used one route. That pillar failed its check on scripted residents (see `validity`), so read the sign with care.';
    add('persona-founders', 'Cooperative against individualist founders', about + ' Both routes pooled.', persona.pooled);
    for (const route of routes) add('persona-founders-' + route, 'Cooperative against individualist founders, ' + routeName[route] + ' route', about + ' The ' + routeName[route] + ' route only.', persona[route]);
  }
  const centuries = byWorld(runs, run => run.cell.blocks.includes('century-plan') && soleModel(run.cell) === models.haiku && routeOf(run.cell) === 'plan' && valueAt(run.metrics, 'id.completed') === true && numberAt(run.metrics, 'id.years') === 100), half = plainOn(runs, models.haiku, 'plan'), people = (year: number) => (run: RunRecord) => numberAt(run.metrics, 'survival.populationByDecade.' + year);
  add('century-halfway', 'People at year 50, in a run of 100 years against one of 50', 'Haiku on the plan, same worlds: people alive at year 50 of the 100-year run minus those at the end of the 50-year run. It shows whether a longer horizon alone changes the first half.', new Map(sortedWorlds(centuries).filter(key => half.has(key)).map(key => [key, difference(people(50)(centuries.get(key)!), numberAt(half.get(key)!.metrics, 'survival.populationEnd'))])));
  add('century-second-half', 'People at year 100 against year 50', 'Haiku on the plan, the 100-year runs only: people at the end minus people at year 50 of the same run.', new Map([...centuries].map(([key, run]) => [key, difference(numberAt(run.metrics, 'survival.populationEnd'), people(50)(run))])));
  return out;
}

export function testHypotheses(input: HypothesisInput): { hypotheses: Hypothesis[]; exploratory: Exploratory[] } {
  return { hypotheses: [h1(input), h2(input), h3(input), h4(input), h5(input), h6(input)], exploratory: exploratory(input) };
}
