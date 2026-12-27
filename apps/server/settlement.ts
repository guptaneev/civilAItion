import { model, requestLimits } from '../../packages/contracts/index.ts';
import type { Frontier, Run, Scene, World } from '../../packages/contracts/index.ts';
import { defaultSettlementSpendCap } from '../../packages/contracts/limits.ts';
import { narratorSchema, residentTurnSchema, ruleCompileSchema, seatIds, settlementSceneLimit, worldRulingSchema, worldTurnSchema } from '../../packages/contracts/settlement.ts';
import type { ResidentTurn, RuleCompile, SeatAgent } from '../../packages/contracts/settlement.ts';
import type { ProfileRef, ResidentEffort, TerrainSpec } from '../../packages/contracts/settlement.ts';
import type { BudgetNote, CallResult, ErasResponse, ForkChange, ForkOptions, Moment, MomentIndexResponse, MomentsResponse, PauseReason, PeopleResponse, PlaceDetail, PlacesResponse, SettlementInput, SettlementModels, SettlementSetup, ThreadDetail } from '../../packages/contracts/settlement.ts';
import { planModel } from '../../packages/agency/claude-plan.ts';
import { effortMax, maxParallel, providerSchema, rateTable, settlementReserve } from '../../packages/agency/provider.ts';
import type { Effort, Provider, SettlementShape } from '../../packages/agency/provider.ts';
import { digest } from '../../packages/scenarios/index.ts';
import { scripts, scriptedSettlementInput } from '../../packages/scenarios/grain-store.ts';
import { baseline, runScene } from '../../packages/sim/index.ts';
import { eraOf } from '../../packages/sim/settlement.ts';
import type { SettlementPlan } from '../../packages/sim/settlement.ts';
import { currentEngine, engineFor } from '../../packages/sim/settlement-engine.ts';
import { budgetConfig, defaultCallCost, eraStatus, planCall, seasonAllowance } from '../../packages/sim/settlement-budget.ts';
import type { Category } from '../../packages/sim/settlement-budget.ts';
import { placeHistory, placesAt, threadTranscript } from '../../packages/sim/settlement-history.ts';
import { residentEffort } from '../../packages/sim/settlement-people.ts';
import { residentStakes, threadOfReason } from './settlement-stakes.ts';
import { narratorInstructions, residentTurnInstructions, worldRulingInstructions, worldTurnInstructions } from '../../packages/sim/settlement-views.ts';
import { buildMoment, codexAt, erasAt, forkOptions, markerOf, momentEvents, momentTouches, parseHardcodedRules, peopleAt } from '../../packages/sim/settlement-read.ts';
import type { CodexView, FeedScene, LawRow, MomentView } from '../../packages/sim/settlement-read.ts';
import { beatsAt, syntheticMoment } from '../../packages/sim/settlement-beats-read.ts';
import type { BeatView } from '../../packages/sim/settlement-beats-read.ts';
import type { PlaceView } from '../../packages/sim/settlement-history.ts';
import { foundingSurvival, transientRetries, wave13ProfileVersion } from '../../packages/sim/settlement-laws.ts';
import { defaultTerrain, foundingFromWorld, foundingView, terrainOf, terrains, terrainView, validateTerrain } from '../../packages/sim/settlement-terrain.ts';
import { defaultProfileRef, loadProfile } from '../../packages/sim/settlement-profiles.ts';
import { compileRequests, compileView, compilerInstructionsFor } from '../../packages/sim/settlement-compiler.ts';
import { agentOf, lineOf, withoutTalk } from '../../packages/sim/settlement-agents.ts';
import { residentPrompt, strategyProblem } from '../../packages/scenarios/strategies.ts';
import { baselineNames, scriptedTurn } from '../../packages/bench/baselines.ts';
import type { BaselineName } from '../../packages/bench/baselines.ts';
import { Store, StoreError } from '../../packages/store/index.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';

export const settlementProtocol = digest({
  engine: 'settlement-v1', model,
  resident: { instructions: residentTurnInstructions, schema: providerSchema('resident_turn') },
  ruling: { instructions: worldRulingInstructions, schema: providerSchema('world_ruling') },
  worldTurn: { instructions: worldTurnInstructions, schema: providerSchema('world_turn') },
  narrator: { instructions: narratorInstructions, schema: providerSchema('narrator') },
});
/** Provider concurrency for settlement-v1 rounds (the legacy default stays 2): the provider's `maxParallel` (wave 3: 16; wave 2: 8). */
export const settlementConcurrency = maxParallel;
const blocking = ['request_budget', 'spend_budget', 'run_spend_budget', 'visitor_spend_budget', 'visitor_rate', 'purpose_budget', 'revoked', 'disconnected', 'quota', 'unauthorized', 'denied', 'model_unavailable', 'rate_limit', 'storage', 'plan_limit', 'plan_login', 'provider_unavailable'];
const parsers = { resident_turn: residentTurnSchema, world_ruling: worldRulingSchema, world_turn: worldTurnSchema, narrator: narratorSchema, rule_compile: ruleCompileSchema } as const;
export const defaultModels: SettlementModels = { resident: model, world: model, narrator: model };

/**
 * Wave 10: what a call is for, for the per-purpose model and reasoning settings and the prompt-cache key. A resident turn
 * whose only business is replying to routine threads is a `reply`; other resident turns are `resident`.
 */
type CallClass = 'resident' | 'reply' | 'world' | 'narrator';
type Request = { binding: string; shape: SettlementShape; instructions: string; view: unknown; category: Category; effort?: Effort; cls: CallClass; cacheKey: string;
  /** Wave 11: the high-stakes reasons in a resident's business (`residentStakes`); hybrid reasoning sends low for them, none otherwise. */
  stakes?: string[];
  /** Bench: who plays this resident and their founding line; `scripted` answers in place of a model (route 'scripted'). */
  agent?: SeatAgent; line?: number; scripted?: () => ResidentTurn; slot: (input: SettlementInput) => CallResult<unknown> | undefined; save: (input: SettlementInput, result: CallResult<never>) => void };
export type StepResult = { revision: number; blocked: boolean; reason?: string };
/** Wave 10: the prompt-cache key for a call: its shape, and for residents the person (their calls share the most prefix). */
export const cacheKey = (shape: SettlementShape, person?: string) => 'civ:' + shape + (person ? ':' + digest(person).slice(0, 12) : '');
/**
 * Wave 10: the reasoning effort a call is sent with. A run's `reasoning` setting (live only) may lower a purpose class to
 * `none`; a resident whose recorded effort is above low keeps it. Without the setting: the person's recorded effort for
 * residents (absent: low) and low for world calls, as before.
 * Wave 11: `hybrid` (residents and replies; recorded on new live runs by default) sends low when the turn's business is
 * high-stakes (`residentStakes`) and none otherwise.
 */
export function callEffort(run: Run, request: Pick<Request, 'cls' | 'effort' | 'stakes'>): Effort | undefined {
  const setting = run.settlement?.reasoning?.[request.cls] ?? (request.cls === 'reply' ? run.settlement?.reasoning?.resident : undefined);
  if (!setting || request.effort && request.effort !== 'low') return request.effort;
  // PLUMBING B3 (wave 11): hybrid reasoning spends reasoning where decisions shape the society.
  if (setting === 'hybrid') return request.stakes?.length ? 'low' : 'none';
  return setting;
}
/** Wave 11: the reasoning setting recorded on a new live run: hybrid residents unless the setup names one. */
export const defaultReasoning = (setup: SettlementSetup): SettlementSetup['reasoning'] => ({ resident: 'hybrid', ...setup.reasoning });

/** Bench: why a setup's agents, referee route or talk switch cannot be used, in plain words, or null when they can. */
export function benchProblem(setup: SettlementSetup, mode: Run['mode']): string | null {
  if (mode !== 'live') return setup.agents ? 'Agents play live runs only; a scripted run has its own residents.'
    : setup.refereeRoute || setup.talk === false ? 'The referee route and the talk switch apply to live runs only.' : null;
  for (const [line, agent] of (setup.agents ?? []).entries()) {
    const seat = 'Agent ' + (line + 1) + ': ';
    if (agent.route === 'scripted' && !(baselineNames as readonly string[]).includes(agent.model)) return seat + 'unknown script ' + agent.model + '. The scripts are ' + baselineNames.join(', ') + '.';
    if (agent.route !== 'scripted' && !planModel(agent.model)) return seat + agent.model + ' is not a Claude model, and the ' + agent.route + ' route only reaches Claude models.';
    const problem = strategyProblem(setup, agent.strategy, line);
    if (problem) return seat + problem;
  }
  const referee = { ...defaultModels, ...setup.models };
  const foreign = setup.refereeRoute ? [referee.world, referee.narrator].find(name => !planModel(name)) : undefined;
  return foreign ? 'The referee model ' + foreign + ' is not a Claude model, and the ' + setup.refereeRoute + ' route only reaches Claude models.' : null;
}

export class SettlementRunner {
  store: Store;
  provider: Provider;
  constructor(store: Store, provider: Provider) { this.store = store; this.provider = provider; }

  /**
   * W8: one world call turns the player's one-line terrain description into a terrain spec (validated). The caller records
   * it in the setup (`terrainSpec`) before creating the run, so replay never calls. Instructions come from the behavior
   * profile the run will use.
   */
  async describeTerrain(prompt: string, profileRef: ProfileRef = defaultProfileRef, provider: Provider = this.provider): Promise<TerrainSpec> {
    const profile = loadProfile(profileRef.id, profileRef.version);
    if (!profile.terrainInstructions) throw new StoreError('invalid_setup', 'Behavior profile ' + profile.id + ' ' + profile.version + ' cannot describe a terrain; choose a later version.');
    const result = await provider.infer('world_terrain', null, 'terrain:' + digest({ prompt, profile: profileRef }).slice(0, 16), profile.terrainInstructions, terrainView(prompt), () => true, true);
    if (!result.ok) throw new StoreError(result.code, 'The world could not describe that terrain: ' + result.detail);
    const problems = validateTerrain(result.value);
    if (problems.length) throw new StoreError('invalid_setup', 'The described terrain does not fit together: ' + problems.join(' '));
    return result.value as TerrainSpec;
  }
  /**
   * Stream A (E23, wave 2): founding conditions are the world's, for presets too. Before a live run is created, one world
   * call (the `world_terrain` shape) writes the land resources, regrowth, the founding camp and the starting stocks from
   * the preset's description, on the preset's layout. The answer is validated (E23 upkeep bound included) and recorded
   * in the setup as `terrainSpec`, so replay never calls. If the call fails or the answer does not validate, the setup
   * is returned unchanged: the preset's numbers apply as a labelled fallback, which the engine counts (E23).
   */
  async found(setup: SettlementSetup, provider: Provider = this.provider): Promise<{ setup: SettlementSetup; problems: string[] }> {
    if (setup.terrainSpec || setup.terrainPrompt || setup.terrain && !terrains[setup.terrain]) return { setup, problems: [] };
    const profileRef = setup.profile ?? defaultProfileRef;
    const profile = loadProfile(profileRef.id, profileRef.version);
    const instructions = profile.foundingInstructions ?? profile.terrainInstructions;
    if (!instructions) return { setup, problems: ['Behavior profile ' + profile.id + ' ' + profile.version + ' has no founding instructions.'] };
    const preset = terrainOf(setup.terrain);
    // E26 (wave 3): a founding the founders could not survive on (or that fails E23) is refused with its reasons and
    // re-asked `foundingSurvival.retries` times; then the preset's numbers apply (the counted E23 fallback).
    let refused: string[] = [];
    // Wave 13 (E39, T1): runs from profile v15 are founded under the steady-state check and may record techniques.
    const steady = Number(profileRef.version) >= wave13ProfileVersion;
    for (let attempt = 0; attempt <= foundingSurvival.retries; attempt++) {
      const binding = 'founding:' + digest(attempt ? { preset: preset.id, profile: profileRef, attempt } : { preset: preset.id, profile: profileRef }).slice(0, 16);
      const result = await provider.infer('world_terrain', null, binding, instructions, foundingView(preset, setup.founders, refused, steady), () => true, true,
        { model: setup.models?.world, ...(setup.refereeRoute ? { route: setup.refereeRoute } : {}) });
      if (!result.ok) return { setup, problems: [...refused, 'The world could not found the run: ' + result.detail] };
      const { spec, problems } = foundingFromWorld(preset, result.value, setup.founders, steady);
      if (spec) return { setup: { ...setup, terrain: preset.id, terrainSpec: spec }, problems: [] };
      refused = problems;
    }
    return { setup, problems: refused };
  }
  create(input: Pick<Run, 'label' | 'mode' | 'seed' | 'variant' | 'policy' | 'rules' | 'cap'> & { settlement: SettlementSetup }) {
    const setup = input.settlement;
    if (setup.terrain && !terrains[setup.terrain]) throw new StoreError('invalid_setup', 'Unknown terrain ' + setup.terrain + '.');
    // A described terrain is written once, before the run exists (POST /settlement/terrain); never silently dropped.
    if (setup.terrainPrompt && !setup.terrainSpec) throw new StoreError('invalid_setup', 'Describe the terrain first (POST /settlement/terrain) and send its terrainSpec with the setup.');
    const refused = benchProblem(setup, input.mode);
    if (refused) throw new StoreError('invalid_setup', refused);
    const spendCap = input.mode === 'live' ? setup.spendCap ?? defaultSettlementSpendCap(setup.years) : undefined;
    if (spendCap !== undefined) {
      // A run's dollar cap may exceed the installation's estimated-spend allowance; open a period that covers it.
      const usage = this.store.usage(null);
      if (usage.spendLimit - usage.confirmed - usage.reserved < spendCap) {
        if (spendCap > requestLimits.maxSpend) throw new StoreError('invalid_setup', 'The dollar cap exceeds the installation maximum.');
        this.store.nextBudget(usage.limit, Math.min(requestLimits.maxSpend, Math.max(usage.spendLimit, spendCap)));
      }
    }
    const models = { ...defaultModels, ...setup.models };
    // Wave 10: a reply model is only worth naming when its spend can be reserved (a pinned rate); else every reply would be refused.
    if (models.reply && !rateTable[models.reply] && !planModel(models.reply)) throw new StoreError('invalid_setup', 'No rate is pinned for the reply model ' + models.reply + '; pin its rate in the provider first.');
    // Wave 11: new live runs record hybrid resident reasoning unless the setup names a setting (scripted runs never call).
    const recorded = input.mode === 'live' ? { ...setup, reasoning: defaultReasoning(setup) } : setup;
    return this.store.create({ ...input, engine: 'settlement-v1', settlement: recorded, protocol: settlementProtocol, models, ...(spendCap === undefined ? {} : { spendCap }) },
      [baseline(currentEngine.initialSettlement(input.seed, setup))]);
  }
  complete(run: Run, head: Scene): boolean { return engineFor(head.state).settlementComplete(head.state) || run.head >= settlementSceneLimit; }

  budget(run: Run, world: World) {
    const config = budgetConfig(run.settlement!.years, run.spendCap ?? defaultSettlementSpendCap(run.settlement!.years));
    const spend = this.store.bucketSpend(run.lineage);
    return { config, spend, status: eraStatus(config, spend, eraOf(world.settlement!.clock.year)) };
  }
  /**
   * The scene's budget note: thrift, and the pacing governor's allowance for the season, from the era's remaining dollars,
   * the seasons left in the era and the measured cost per resident call (all spend over resident calls).
   */
  note(run: Run, world: World): BudgetNote {
    const { config, spend, status } = this.budget(run, world);
    const purposes = this.store.purposeSpend(run.lineage);
    const total = Object.values(purposes).reduce((sum, item) => sum + item.spend, 0);
    const residents = purposes.resident?.calls ?? 0;
    const cost = residents ? Math.max(1, Math.round(total / residents)) : defaultCallCost;
    const pace = seasonAllowance(config, spend, status.era, world.minute, world.horizon, cost);
    return { thrift: status.thrift || pace.exhausted, era: status.era, allowance: pace.allowance, exhausted: pace.exhausted };
  }
  /** Builds the provider requests a scene needs, from one frozen snapshot. */
  private requests(run: Run, world: World, plan: SettlementPlan): Request[] {
    // Views and instructions come from the engine (and behavior profile) the run was recorded with.
    const engine = engineFor(world), instructions = engine.instructions(world);
    const { residentView, rulingView, narratorView, worldTurnView } = engine;
    // Stream C: rule compilations ride along with any scene (rules '4' and later); answers apply after the scene.
    const compilations: Request[] = engine.compileRequests(world).map(request => ({ binding: request.id, shape: 'rule_compile' as const,
      instructions: compilerInstructionsFor(world), view: engine.compileView(world, request.rule), category: { kind: 'normal' as const }, cls: 'world' as const, cacheKey: cacheKey('rule_compile'),
      slot: input => input.compilations?.[request.key], save: (input, result) => { input.compilations = { ...input.compilations, [request.key]: result as CallResult<RuleCompile> }; } }));
    if (plan.kind === 'round') return [...compilations, ...plan.turns.map((turn): Request => {
      // Wave 11: thread ids are read without the colon that starts the topic (the old pattern kept it, so no thread was found).
      const contested = turn.reasons.map(threadOfReason).find(id => id && world.threads?.[id]?.tier === 'contested');
      // Succession, handovers and coming of age draw on the exempt pool.
      const category: Category = turn.reasons.some(reason => /succession|heir|hand over|came of age|now hold seat/i.test(reason)) ? { kind: 'exempt' } : contested ? { kind: 'crisis', id: contested } : { kind: 'normal' };
      // Stream B (L4): the reasoning effort recorded on the person (absent: low).
      const routineReplies = turn.reasons.length > 0 && turn.reasons.every(reason => { const id = reason.startsWith('Reply in thread ') ? threadOfReason(reason) : null; return !!id && world.threads?.[id]?.tier === 'routine'; });
      // Bench: the person's agent follows their founding line (their model, route and strategy), and a settlement without
      // talk drops what was said before the answer is recorded, so a replay needs neither the agent nor the switch.
      const setup = run.settlement!, agent = agentOf(world, setup, turn.person), view = residentView(world, turn);
      const heard = (result: CallResult<ResidentTurn>) => setup.talk === false && result.value ? { ...result, value: withoutTalk(result.value) } : result;
      return { binding: turn.id, shape: 'resident_turn' as const, instructions: residentPrompt(world, setup, turn.person, agent, instructions.resident), view, category,
        ...(agent ? { agent, line: lineOf(world, turn.person) } : {}),
        ...(agent?.route === 'scripted' ? { scripted: () => scriptedTurn(agent.model as BaselineName, world, turn, view) } : {}), effort: engine.rules === currentEngine.rules ? residentEffort(world, turn.person) : undefined,
        cls: routineReplies ? 'reply' as const : 'resident' as const, cacheKey: cacheKey('resident_turn', turn.person), stakes: residentStakes(world, turn),
        slot: input => input.turns[turn.id], save: (input, result) => { input.turns[turn.id] = heard(result); } };
    })];
    const requests: Request[] = plan.rulings.map(request => ({ binding: request.id, shape: 'world_ruling' as const, instructions: instructions.ruling, view: rulingView(world, request),
      category: { kind: 'normal' as const }, cls: 'world' as const, cacheKey: cacheKey('world_ruling'), slot: input => input.rulings[request.key], save: (input, result) => { input.rulings[request.key] = result; } }));
    requests.push(...compilations);
    if (plan.narration) {
      const era = plan.narration.era;
      requests.push({ binding: plan.narration.id, shape: 'narrator', instructions: instructions.narrator, view: narratorView(world, era), category: { kind: 'exempt' }, cls: 'narrator', cacheKey: cacheKey('narrator'),
        slot: input => input.narration, save: (input, result) => { input.narration = result; } });
    }
    if (plan.worldTurn) {
      const threatened = Object.values(world.households ?? {}).some(house => house.unmet > 0);
      requests.push({ binding: plan.worldTurn.id, shape: 'world_turn', instructions: instructions.worldTurn, view: worldTurnView(world),
        category: threatened ? { kind: 'crisis', id: 'world:' + world.settlement!.clock.year } : { kind: 'normal' }, cls: 'world', cacheKey: cacheKey('world_turn'),
        slot: input => input.worldTurn, save: (input, result) => { input.worldTurn = result; } });
    }
    return requests;
  }
  /** `provider` is the one whose key pays for this run's calls (public mode: the owning visitor's). */
  async step(run: Run, permit: () => boolean, persist: () => void, provider: Provider = this.provider): Promise<StepResult> {
    const previous = this.store.scene(run.id, run.head)!.state, next = run.head + 1;
    // A fork-from-here change applies in the fork's first scene and is recorded in its input.
    const fork = run.fork && run.fork.at === run.head ? run.fork.change : undefined;
    if (run.mode !== 'live') {
      const input = scriptedSettlementInput(previous, next, scripts[run.settlement?.script ?? 'quiet'], fork);
      this.store.commit(run.id, runScene(previous, next, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
      return { revision: next, blocked: false };
    }
    const stored = this.store.frontier(run.id);
    const { config } = this.budget(run, previous);
    const budget = stored?.settlement?.budget ?? this.note(run, previous);
    const engine = engineFor(previous);
    const base = fork ? engine.forkedWorld(previous, next, fork) : previous;
    // Plan from the world as the engine will see it once the note is applied (thrift and this season's pacing allowance).
    const governor = engine.nextGovernor(base.settlement!.governor, budget, base.minute);
    const world: World = budget.thrift === base.settlement!.thrift && governor === base.settlement!.governor ? base
      : { ...base, settlement: { ...base.settlement!, thrift: budget.thrift, governor } };
    const plan = engine.prepareSettlement(world, next);
    const frontier: Frontier = stored ?? { scene: next, minute: previous.minute, stage: 'decisions-pending', turns: [], rulings: {},
      settlement: { kind: plan.kind, turns: {}, rulings: {}, budget, ...(fork ? { fork } : {}) } };
    const input = frontier.settlement!;
    frontier.deferred = undefined;
    frontier.pause = null;
    const save = () => { this.store.pending(run.id, frontier); persist(); };
    save();
    const models = run.models ?? defaultModels;
    let blocked: string | undefined, pause: PauseReason | undefined;
    const waiting = this.requests(run, world, plan).filter(request => !request.slot(input));
    // Bench: scripted residents answer at once, with no call, no attempt and no charge. An answer outside the contract is
    // a fault in the script, so it stops the step instead of passing for a resident's silence.
    for (const request of waiting) if (request.scripted) request.save(input, { value: residentTurnSchema.parse(request.scripted()), attempts: [], source: 'scripted' } as unknown as CallResult<never>);
    if (waiting.some(request => request.scripted)) save();
    await Promise.all(waiting.filter(request => !request.scripted).map(async request => {
      const prior = this.store.priorAttempts(run.id, request.binding);
      // Transient provider faults (the connection dropped, or the call timed out) are retried a few times rather than
      // recorded as a lost turn; a network outage then pauses the run instead of playing on without its residents.
      const transient = (status: string) => status === 'network' || status === 'timeout';
      const retryable = prior.length > 0 && prior.length < transientRetries && transient(prior.at(-1)!.status);
      if (prior.length && !retryable) {
        const last = prior.at(-1)!;
        const parsed = parsers[request.shape].safeParse(last.result);
        request.save(input, (last.status === 'accepted' && parsed.success ? { value: parsed.data, attempts: prior.map(item => item.id), source: 'provider' }
          : { error: last.status === 'started' ? 'A previous dispatch has an uncertain outcome and was not resent.' : 'Recovered a provider ' + last.status + ' disposition.', attempts: prior.map(item => item.id), source: 'provider' }) as CallResult<never>);
        save();
        return;
      }
      const estimate = settlementReserve(Buffer.byteLength(JSON.stringify(request.view)) + request.instructions.length + 6000, effortMax(request.shape, callEffort(run, request)));
      const decision = planCall(config, this.store.bucketSpend(run.lineage), budget.era, request.category, estimate);
      if (!decision.ok) {
        // Only the hard dollar stop pauses a run. A spent envelope makes the run thriftier instead: the call is skipped
        // and recorded as skipped, so the scene goes ahead without it (the governor plans few such calls).
        if (/dollar cap is reached/.test(decision.reason)) { blocked ??= decision.reason; pause ??= 'spend_cap'; return; }
        request.save(input, { error: 'Skipped by the budget: ' + decision.reason, attempts: [], source: 'provider' } as CallResult<never>);
        save();
        return;
      }
      const chosen = request.agent ? request.agent.model : request.cls === 'reply' ? models.reply ?? models.resident : request.cls === 'resident' ? models.resident : request.cls === 'narrator' ? models.narrator : models.world;
      const effort = callEffort(run, request);
      // Bench: a resident's call takes their agent's route; every other call is the referee's. Absent: by model name.
      const route = request.agent ? request.agent.route : request.cls === 'resident' || request.cls === 'reply' ? undefined : run.settlement?.refereeRoute;
      const result = await provider.infer(request.shape, run.id, request.binding, request.instructions, request.view, permit, true,
        { model: chosen, bucket: decision.bucket, parallel: settlementConcurrency, effort, cacheKey: request.cacheKey,
          ...(route && route !== 'scripted' ? { route } : {}), ...(request.agent ? { strategy: request.agent.strategy, line: request.line } : {}) });
      // Wave 11: the effort sent (absent: low) is recorded with the result, and under hybrid the stakes that earned low.
      const sent = { effort: effort ?? 'low', ...(effort === 'low' && run.settlement?.reasoning?.resident === 'hybrid' && request.stakes?.length ? { stakes: request.stakes } : {}) };
      if (!result.ok && !result.attempts.length && blocking.includes(result.code)) {
        blocked ??= result.detail;
        // A call refused because the step lost its lease (the viewer paused or left) is a viewer pause, not a provider fault.
        pause ??= result.code === 'run_spend_budget' || result.code === 'visitor_spend_budget' ? 'spend_cap' : ['request_budget', 'spend_budget', 'purpose_budget', 'visitor_rate'].includes(result.code) ? 'request_cap'
          : result.code === 'revoked' && !permit() ? 'viewer' : 'provider';
        return;
      }
      if (!result.ok && ['network', 'timeout'].includes(result.code) && prior.length + 1 < transientRetries) {
        blocked ??= result.detail;
        pause ??= 'provider';
        return;
      }
      request.save(input, (result.ok ? { value: result.value, attempts: result.attempts, source: 'provider', ...sent } : { error: result.detail, attempts: result.attempts, source: 'provider', ...sent }) as CallResult<never>);
      save();
    }));
    if (blocked || !permit()) {
      frontier.deferred = blocked ?? 'Playback paused. Received results are saved for this decision.';
      frontier.pause = blocked ? pause ?? 'provider' : 'viewer';
      save();
      return { revision: run.head, blocked: true, reason: frontier.deferred };
    }
    this.store.commit(run.id, runScene(previous, next, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return { revision: next, blocked: false };
  }

  // ---------------------------------------------------------------- read routes

  private sceneFor(run: Run, at?: number, year?: number) {
    if (year !== undefined) {
      const index = this.store.sceneIndex(run.id, run.head).filter(scene => Math.floor(scene.minute / 4) <= year).at(-1);
      return this.store.scene(run.id, index?.number ?? run.first)!;
    }
    const scene = this.store.scene(run.id, at ?? run.head);
    if (!scene) throw new StoreError('missing_scene', 'This scene is unavailable.');
    return scene;
  }
  places(run: Run, at?: number, year?: number): PlacesView {
    const scene = this.sceneFor(run, at, year);
    const clock = scene.state.settlement!.clock;
    return { revision: scene.number, year: clock.year, season: clock.season, places: placesAt(scene.state) };
  }
  place(run: Run, id: string, at?: number): PlaceDetail {
    const scene = this.sceneFor(run, at);
    const detail = placeHistory(scene.state, id);
    if (!detail) throw new StoreError('missing_place', 'This place does not exist at that scene.');
    return { revision: scene.number, ...detail };
  }
  thread(run: Run, id: string, at?: number): ThreadDetail {
    const scene = this.sceneFor(run, at);
    const detail = threadTranscript(scene.state, id, this.store.events(run.id, scene.number));
    if (!detail) throw new StoreError('missing_thread', 'This thread does not exist at that scene.');
    return { revision: scene.number, ...detail };
  }
  people(run: Run, at?: number, year?: number): PeopleResponse {
    const scene = this.sceneFor(run, at, year);
    const clock = scene.state.settlement!.clock;
    return { revision: scene.number, year: clock.year, season: clock.season, ...peopleAt(scene.state) };
  }
  eras(run: Run, at?: number): ErasResponse {
    const scene = this.sceneFor(run, at);
    return { revision: scene.number, year: scene.state.settlement!.clock.year, eras: erasAt(scene.state) };
  }
  momentIndex(run: Run, at?: number): MomentIndexResponse {
    const scene = this.sceneFor(run, at);
    return { revision: scene.number, markers: momentEvents(this.store.events(run.id, scene.number)).map(markerOf) };
  }
  /** Moments in a year, for one record, or (neither) the latest moments up to the scene. */
  moments(run: Run, filter: { at?: number; year?: number; record?: string }): MomentsResponse & { moments: MomentView[] } {
    const scene = this.sceneFor(run, filter.at);
    const events = this.store.events(run.id, scene.number);
    let picked = momentEvents(events);
    if (filter.year !== undefined) picked = picked.filter(event => Math.floor(event.minute / 4) === filter.year || (event.minute % 4 === 0 && Math.floor(event.minute / 4) === filter.year! + 1 && /born|died|came of age|failing|left/.test(event.title)));
    if (filter.record) picked = picked.filter(event => momentTouches(event, filter.record!));
    if (filter.year === undefined && !filter.record) picked = picked.slice(-200);
    const states = new Map<number, World>();
    const stateAt = (number: number) => {
      if (number < run.first) return null;
      if (!states.has(number)) states.set(number, this.store.scene(run.id, number)!.state);
      return states.get(number)!;
    };
    const moments: MomentView[] = picked.map(event => {
      const after = stateAt(event.scene)!;
      return describeMoment(after, buildMoment(event, events, stateAt(event.scene - 1), after));
    });
    // A codex kind, story beat or rule with no journal moment of its own still gets one, built from its record.
    if (filter.record && !moments.length) {
      const made = syntheticMoment(scene.state, filter.record, scene.number, events);
      if (made) moments.push(made);
    }
    return { revision: scene.number, year: filter.year ?? null, record: filter.record ?? null, moments };
  }
  /** "How this world works": the codex at a scene, each entry with the action that created it. */
  codex(run: Run, at?: number, year?: number): CodexResponse {
    const scene = this.sceneFor(run, at, year);
    return { revision: scene.number, year: scene.state.settlement!.clock.year, ...codexAt(scene.state) };
  }
  /** Story beats up to a scene (Stream G's detectBeats; empty until it lands). */
  beats(run: Run, at?: number): BeatsResponse {
    const scene = this.sceneFor(run, at);
    return { revision: scene.number, year: scene.state.settlement!.clock.year, beats: beatsAt(scene.state, this.store.events(run.id, scene.number)) };
  }
  /**
   * New scenes since `after`, for watching a run as it generates (the viewer polls this; the SSE stream at
   * /saves/:id/stream pushes the projection). Each scene lists its moment markers; beats are those dated after the
   * year of `after`. At most `limit` scenes are returned per call, oldest first.
   */
  feed(run: Run, after: number, limit = 40): FeedResponse {
    const head = this.store.run(run.id)!.head;
    const from = Math.max(run.first, Math.min(after, head));
    const index = this.store.sceneIndex(run.id, head).filter(item => item.number > from).slice(0, limit);
    const through = index.at(-1)?.number ?? from;
    const events = this.store.events(run.id, through);
    const markers = momentEvents(events.filter(event => event.scene > from)).map(markerOf);
    const scenes: FeedScene[] = index.map(item => ({ number: item.number, year: Math.floor(item.minute / 4), season: item.minute % 4, markers: markers.filter(marker => marker.scene === item.number) }));
    const sinceYear = Math.floor((this.store.scene(run.id, from)?.minute ?? 0) / 4);
    const state = this.store.scene(run.id, through)!.state;
    const beats = from === through ? [] : beatsAt(state, events).filter(beat => beat.year >= sinceYear && (beat.year > sinceYear || from === run.first));
    return { after: from, through, head, more: through < head, year: state.settlement!.clock.year, scenes, beats };
  }
  forkOptions(run: Run, at?: number): ForkOptions {
    const scene = this.sceneFor(run, at);
    return { revision: scene.number, ...forkOptions(scene.state) };
  }
  /** Fork from a scene with one change, recorded in the fork's first scene input so the fork replays exactly. */
  fork(run: Run, at: number, label: string, mode: Run['mode'], change: ForkChange, options: { fresh?: boolean } = {}) {
    const scene = this.store.scene(run.id, at);
    if (!scene) throw new StoreError('missing_scene', 'That revision is unavailable.');
    const engine = engineFor(scene.state);
    if (engine.settlementComplete(scene.state)) throw new StoreError('invalid_fork', 'That scene is at the end of the run; fork from an earlier one.');
    try { engine.forkedWorld(scene.state, at + 1, change); }
    catch (failure) { throw new StoreError('invalid_fork', failure instanceof Error ? failure.message : 'The change does not apply at that scene.'); }
    let settlement = run.settlement!;
    if (at === run.first && change.kind === 'hazard') settlement = { ...settlement, hazard: change.hazard };
    if (at === run.first && change.kind === 'founder') {
      // The founder's profile index is their founding seat's position (seat ids are open strings, so never parse the id).
      const seat = scene.state.people?.[change.person]?.seat;
      const founding = seat ? scene.state.settlement!.seats[seat]?.history[0] : undefined;
      const index = seat && founding?.holder === change.person && founding.reason === 'founder' ? (seatIds as readonly string[]).indexOf(seat) : -1;
      // A swap (`replace`) replaces the profile's person (name, values, temperament, traits, skills; no relationships);
      // otherwise the change merges into it. The household and its stocks stay with the seat either way.
      if (index >= 0) settlement = { ...settlement, founders: settlement.founders.map((profile, position) => position !== index ? profile : {
        ...(change.replace ? { ...profile, values: [], temperament: '', skills: [], relationships: [], traits: undefined } : profile),
        ...(change.name ? { name: change.name } : {}), ...(change.traits ? { traits: change.traits } : {}),
        ...(change.values ? { values: change.values } : {}), ...(change.temperament !== undefined ? { temperament: change.temperament } : {}),
        ...(change.skills ? { skills: change.skills.filter(skill => skill.level > 0) } : {}) }) };
    }
    return this.store.fork(run.id, at, label, mode, { settlement, fork: { parent: run.id, at, change } }, options);
  }
  metrics(world: World) {
    const s = world.settlement!;
    const places = Object.values(world.places ?? {});
    const threads = Object.values(world.threads ?? {});
    return { year: s.clock.year, season: s.clock.season, people: Object.values(world.people ?? {}).filter(person => person.alive).length,
      places: places.filter(place => ['in_use', 'damaged'].includes(place.status)).length, abandoned: places.filter(place => place.status === 'abandoned' && !place.neverStood).length,
      // Wave 4: planned sites abandoned before any work started (they never stood).
      neverStood: places.filter(place => place.neverStood).length,
      threads: threads.length, byStatus: Object.fromEntries(['open', 'agreed', 'refused', 'parked'].map(status => [status, threads.filter(thread => thread.status === status).length])),
      rules: Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null).length, events: s.events, counters: s.counters,
      shortHouseholds: Object.values(world.households ?? {}).filter(house => house.unmet > 0).length };
  }
}

// ---------------------------------------------------------------- read-route payloads owned by stream D

export type PlacesView = Omit<PlacesResponse, 'places'> & { places: PlaceView[] };
export type CodexResponse = CodexView & { revision: number; year: number };
export type BeatsResponse = { revision: number; year: number; beats: BeatView[] };
export type FeedResponse = { after: number; through: number; head: number; more: boolean; year: number; scenes: FeedScene[]; beats: BeatView[] };
export type LawsResponse = { rows: LawRow[]; counts: Record<string, number> };
export type SettlementOptions = { defaultTerrain: string; terrains: { id: string; name: string; description: string; resources: string[] }[]; profiles: { id: string; version: string; description: string }[] };

/** Adds what a journal moment does not carry: the place's render family, its codex kind and the event's kind. */
export function describeMoment(world: World, moment: Moment): MomentView {
  const place = moment.places[0] ? world.places?.[moment.places[0].id] as (NonNullable<World['places']>[string] & { kind?: string | null }) | undefined : undefined;
  const project = place?.project ? world.settlementProjects?.[place.project] as { kind?: string | null } | undefined : undefined;
  const codexKind = place?.kind ?? project?.kind ?? null;
  return { ...moment, source: 'journal', family: moment.places[0]?.archetype ?? null, codexKind: codexKind && world.codexKinds?.[codexKind] ? codexKind : null,
    eventKind: moment.event ? world.settlementEvents?.[moment.event]?.kind ?? null : null };
}

const rulesFile = new URL('../../docs/hardcoded-rules.md', import.meta.url);
const profilesDirectory = new URL('../../packages/scenarios/profiles/', import.meta.url);
/** The hardcoded-rules inventory, read from docs/hardcoded-rules.md on each request (so the panel tracks the doc). */
export function lawRows(): LawsResponse {
  try { return parseHardcodedRules(readFileSync(rulesFile, 'utf8')); } catch { return { rows: [], counts: {} }; }
}
/** Terrain presets and behavior profiles a custom scenario may pick (current profile files only, not archived versions). */
export function settlementOptions(): SettlementOptions {
  const profiles: SettlementOptions['profiles'] = [];
  try {
    for (const file of readdirSync(profilesDirectory).filter(name => /^[a-z0-9-]+\.json$/.test(name)).sort()) {
      const raw = JSON.parse(readFileSync(new URL(file, profilesDirectory), 'utf8')) as { id?: unknown; version?: unknown; description?: unknown };
      if (typeof raw.id === 'string' && typeof raw.version === 'string') profiles.push({ id: raw.id, version: raw.version, description: typeof raw.description === 'string' ? raw.description : '' });
    }
  } catch { /* No profiles directory: the default profile applies. */ }
  return { defaultTerrain, terrains: Object.values(terrains).map(({ id, name, description, resources }) => ({ id, name, description, resources: resources.map(item => item.id) })), profiles };
}

const runParams = z.object({ id: z.string().regex(/^[a-z0-9-]{1,90}$/) });
const atQuery = z.object({ at: z.string().regex(/^\d{1,5}$/).optional(), year: z.string().regex(/^\d{1,4}$/).optional() });
const feedQuery = z.object({ after: z.string().regex(/^\d{1,5}$/), limit: z.string().regex(/^\d{1,3}$/).optional() });
/**
 * Stream D read routes: codex, beats, the live feed, the laws inventory and scenario options. GET only, local
 * reads, no model calls. `run` resolves a settlement-v1 run or throws the server's missing-run error.
 */
export function registerSettlementReads(app: FastifyInstance, api: string, runner: SettlementRunner, run: (id: string) => Run) {
  const scene = (query: unknown) => {
    const { at, year } = atQuery.parse(query);
    return { at: at === undefined ? undefined : Math.min(Number(at), settlementSceneLimit), year: year === undefined ? undefined : Number(year) };
  };
  app.get(api + '/saves/:id/codex', async request => { const { at, year } = scene(request.query); return runner.codex(run(runParams.parse(request.params).id), at, year); });
  app.get(api + '/saves/:id/beats', async request => runner.beats(run(runParams.parse(request.params).id), scene(request.query).at));
  app.get(api + '/saves/:id/feed', async request => {
    const { after, limit } = feedQuery.parse(request.query);
    return runner.feed(run(runParams.parse(request.params).id), Number(after), limit === undefined ? undefined : Math.max(1, Math.min(200, Number(limit))));
  });
  app.get(api + '/settlement/laws', async (): Promise<LawsResponse> => lawRows());
  app.get(api + '/settlement/options', async (): Promise<SettlementOptions> => settlementOptions());
}
