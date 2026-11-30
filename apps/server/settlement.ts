import { model, requestLimits } from '../../packages/contracts/index.ts';
import type { Frontier, Run, Scene, World } from '../../packages/contracts/index.ts';
import { defaultSettlementSpendCap } from '../../packages/contracts/limits.ts';
import { narratorSchema, residentTurnSchema, ruleCompileSchema, settlementSceneLimit, worldRulingSchema, worldTurnSchema } from '../../packages/contracts/settlement.ts';
import type { BudgetNote, CallResult, ErasResponse, ForkChange, ForkOptions, Moment, MomentIndexResponse, MomentsResponse, PauseReason, PeopleResponse, PlaceDetail, PlacesResponse, SettlementInput, SettlementModels, SettlementSetup, ThreadDetail } from '../../packages/contracts/settlement.ts';
import { providerSchema, settlementReserve, shapeLimits } from '../../packages/agency/provider.ts';
import type { Provider, SettlementShape } from '../../packages/agency/provider.ts';
import { digest } from '../../packages/scenarios/index.ts';
import { scripts, scriptedSettlementInput } from '../../packages/scenarios/grain-store.ts';
import { baseline, runScene } from '../../packages/sim/index.ts';
import { eraOf } from '../../packages/sim/settlement.ts';
import type { SettlementPlan } from '../../packages/sim/settlement.ts';
import { currentEngine, engineFor } from '../../packages/sim/settlement-engine.ts';
import { budgetConfig, defaultCallCost, eraStatus, planCall, seasonAllowance } from '../../packages/sim/settlement-budget.ts';
import type { Category } from '../../packages/sim/settlement-budget.ts';
import { placeHistory, placesAt, threadTranscript } from '../../packages/sim/settlement-history.ts';
import { narratorInstructions, residentTurnInstructions, worldRulingInstructions, worldTurnInstructions } from '../../packages/sim/settlement-views.ts';
import { buildMoment, erasAt, forkOptions, markerOf, momentEvents, momentTouches, peopleAt } from '../../packages/sim/settlement-read.ts';
import { terrains } from '../../packages/sim/settlement-terrain.ts';
import { Store, StoreError } from '../../packages/store/index.ts';

export const settlementProtocol = digest({
  engine: 'settlement-v1', model,
  resident: { instructions: residentTurnInstructions, schema: providerSchema('resident_turn') },
  ruling: { instructions: worldRulingInstructions, schema: providerSchema('world_ruling') },
  worldTurn: { instructions: worldTurnInstructions, schema: providerSchema('world_turn') },
  narrator: { instructions: narratorInstructions, schema: providerSchema('narrator') },
});
/** Provider concurrency for settlement-v1 rounds (the legacy default stays 2). */
export const settlementConcurrency = 4;
const blocking = ['request_budget', 'spend_budget', 'run_spend_budget', 'purpose_budget', 'revoked', 'disconnected', 'quota', 'unauthorized', 'denied', 'model_unavailable', 'rate_limit', 'storage'];
const parsers = { resident_turn: residentTurnSchema, world_ruling: worldRulingSchema, world_turn: worldTurnSchema, narrator: narratorSchema, rule_compile: ruleCompileSchema } as const;
export const defaultModels: SettlementModels = { resident: model, world: model, narrator: model };

type Request = { binding: string; shape: SettlementShape; instructions: string; view: unknown; category: Category; slot: (input: SettlementInput) => CallResult<unknown> | undefined; save: (input: SettlementInput, result: CallResult<never>) => void };
export type StepResult = { revision: number; blocked: boolean; reason?: string };

export class SettlementRunner {
  store: Store;
  provider: Provider;
  constructor(store: Store, provider: Provider) { this.store = store; this.provider = provider; }

  create(input: Pick<Run, 'label' | 'mode' | 'seed' | 'variant' | 'policy' | 'rules' | 'cap'> & { settlement: SettlementSetup }) {
    const setup = input.settlement;
    if (setup.terrain && !terrains[setup.terrain]) throw new StoreError('invalid_setup', 'Unknown terrain ' + setup.terrain + '.');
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
    return this.store.create({ ...input, engine: 'settlement-v1', settlement: setup, protocol: settlementProtocol, models, ...(spendCap === undefined ? {} : { spendCap }) },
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
    if (plan.kind === 'round') return plan.turns.map(turn => {
      const contested = turn.reasons.map(reason => /thread ([\w:-]+)/.exec(reason)?.[1]).find(id => id && world.threads?.[id]?.tier === 'contested');
      // Succession, handovers and coming of age draw on the exempt pool.
      const category: Category = turn.reasons.some(reason => /succession|heir|hand over|came of age|now hold seat/i.test(reason)) ? { kind: 'exempt' } : contested ? { kind: 'crisis', id: contested } : { kind: 'normal' };
      return { binding: turn.id, shape: 'resident_turn' as const, instructions: instructions.resident, view: residentView(world, turn), category,
        slot: input => input.turns[turn.id], save: (input, result) => { input.turns[turn.id] = result; } };
    });
    const requests: Request[] = plan.rulings.map(request => ({ binding: request.id, shape: 'world_ruling' as const, instructions: instructions.ruling, view: rulingView(world, request),
      category: { kind: 'normal' as const }, slot: input => input.rulings[request.key], save: (input, result) => { input.rulings[request.key] = result; } }));
    if (plan.narration) {
      const era = plan.narration.era;
      requests.push({ binding: plan.narration.id, shape: 'narrator', instructions: instructions.narrator, view: narratorView(world, era), category: { kind: 'exempt' },
        slot: input => input.narration, save: (input, result) => { input.narration = result; } });
    }
    if (plan.worldTurn) {
      const threatened = Object.values(world.households ?? {}).some(house => house.unmet > 0);
      requests.push({ binding: plan.worldTurn.id, shape: 'world_turn', instructions: instructions.worldTurn, view: worldTurnView(world),
        category: threatened ? { kind: 'crisis', id: 'world:' + world.settlement!.clock.year } : { kind: 'normal' },
        slot: input => input.worldTurn, save: (input, result) => { input.worldTurn = result; } });
    }
    return requests;
  }
  async step(run: Run, permit: () => boolean, persist: () => void): Promise<StepResult> {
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
    await Promise.all(this.requests(run, world, plan).filter(request => !request.slot(input)).map(async request => {
      const prior = this.store.priorAttempts(run.id, request.binding);
      if (prior.length) {
        const last = prior.at(-1)!;
        const parsed = parsers[request.shape].safeParse(last.result);
        request.save(input, (last.status === 'accepted' && parsed.success ? { value: parsed.data, attempts: prior.map(item => item.id), source: 'provider' }
          : { error: last.status === 'started' ? 'A previous dispatch has an uncertain outcome and was not resent.' : 'Recovered a provider ' + last.status + ' disposition.', attempts: prior.map(item => item.id), source: 'provider' }) as CallResult<never>);
        save();
        return;
      }
      const estimate = settlementReserve(Buffer.byteLength(JSON.stringify(request.view)) + request.instructions.length + 6000, shapeLimits(request.shape).output);
      const decision = planCall(config, this.store.bucketSpend(run.lineage), budget.era, request.category, estimate);
      if (!decision.ok) {
        // Only the hard dollar stop pauses a run. A spent envelope makes the run thriftier instead: the call is skipped
        // and recorded as skipped, so the scene goes ahead without it (the governor plans few such calls).
        if (/dollar cap is reached/.test(decision.reason)) { blocked ??= decision.reason; pause ??= 'spend_cap'; return; }
        request.save(input, { error: 'Skipped by the budget: ' + decision.reason, attempts: [], source: 'provider' } as CallResult<never>);
        save();
        return;
      }
      const chosen = request.shape === 'resident_turn' ? models.resident : request.shape === 'narrator' ? models.narrator : models.world;
      const result = await this.provider.infer(request.shape, run.id, request.binding, request.instructions, request.view, permit, true,
        { model: chosen, bucket: decision.bucket, parallel: settlementConcurrency });
      if (!result.ok && !result.attempts.length && blocking.includes(result.code)) {
        blocked ??= result.detail;
        // A call refused because the step lost its lease (the viewer paused or left) is a viewer pause, not a provider fault.
        pause ??= result.code === 'run_spend_budget' ? 'spend_cap' : ['request_budget', 'spend_budget', 'purpose_budget'].includes(result.code) ? 'request_cap'
          : result.code === 'revoked' && !permit() ? 'viewer' : 'provider';
        return;
      }
      request.save(input, (result.ok ? { value: result.value, attempts: result.attempts, source: 'provider' } : { error: result.detail, attempts: result.attempts, source: 'provider' }) as CallResult<never>);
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
  places(run: Run, at?: number, year?: number): PlacesResponse {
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
  moments(run: Run, filter: { at?: number; year?: number; record?: string }): MomentsResponse {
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
    const moments: Moment[] = picked.map(event => buildMoment(event, events, stateAt(event.scene - 1), stateAt(event.scene)!));
    return { revision: scene.number, year: filter.year ?? null, record: filter.record ?? null, moments };
  }
  forkOptions(run: Run, at?: number): ForkOptions {
    const scene = this.sceneFor(run, at);
    return { revision: scene.number, ...forkOptions(scene.state) };
  }
  /** Fork from a scene with one change, recorded in the fork's first scene input so the fork replays exactly. */
  fork(run: Run, at: number, label: string, mode: Run['mode'], change: ForkChange) {
    const scene = this.store.scene(run.id, at);
    if (!scene) throw new StoreError('missing_scene', 'That revision is unavailable.');
    const engine = engineFor(scene.state);
    if (engine.settlementComplete(scene.state)) throw new StoreError('invalid_fork', 'That scene is at the end of the run; fork from an earlier one.');
    try { engine.forkedWorld(scene.state, at + 1, change); }
    catch (failure) { throw new StoreError('invalid_fork', failure instanceof Error ? failure.message : 'The change does not apply at that scene.'); }
    let settlement = run.settlement!;
    if (at === run.first && change.kind === 'hazard') settlement = { ...settlement, hazard: change.hazard };
    if (at === run.first && change.kind === 'founder') {
      const seat = scene.state.people?.[change.person]?.seat;
      const index = seat ? Number(seat.slice(-1)) - 1 : -1;
      if (index >= 0) settlement = { ...settlement, founders: settlement.founders.map((profile, position) => position !== index ? profile : { ...profile,
        ...(change.values ? { values: change.values } : {}), ...(change.temperament !== undefined ? { temperament: change.temperament } : {}),
        ...(change.skills ? { skills: change.skills.filter(skill => skill.level > 0) } : {}) }) };
    }
    return this.store.fork(run.id, at, label, mode, { settlement, fork: { parent: run.id, at, change } });
  }
  metrics(world: World) {
    const s = world.settlement!;
    const places = Object.values(world.places ?? {});
    const threads = Object.values(world.threads ?? {});
    return { year: s.clock.year, season: s.clock.season, people: Object.values(world.people ?? {}).filter(person => person.alive).length,
      places: places.filter(place => ['in_use', 'damaged'].includes(place.status)).length, abandoned: places.filter(place => place.status === 'abandoned').length,
      threads: threads.length, byStatus: Object.fromEntries(['open', 'agreed', 'refused', 'parked'].map(status => [status, threads.filter(thread => thread.status === status).length])),
      rules: Object.values(world.settlementRules ?? {}).filter(rule => rule.end === null).length, events: s.events, counters: s.counters,
      shortHouseholds: Object.values(world.households ?? {}).filter(house => house.unmet > 0).length };
  }
}
