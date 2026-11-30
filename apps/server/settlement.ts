import { model, requestLimits } from '../../packages/contracts/index.ts';
import type { Frontier, Run, Scene, World } from '../../packages/contracts/index.ts';
import { settlementSpendCap } from '../../packages/contracts/limits.ts';
import { narratorSchema, residentTurnSchema, settlementSceneLimit, worldRulingSchema, worldTurnSchema } from '../../packages/contracts/settlement.ts';
import type { CallResult, PlaceDetail, PlacesResponse, SettlementInput, SettlementModels, SettlementSetup, ThreadDetail } from '../../packages/contracts/settlement.ts';
import { providerSchema, settlementReserve, shapeLimits } from '../../packages/agency/provider.ts';
import type { Provider, SettlementShape } from '../../packages/agency/provider.ts';
import { digest } from '../../packages/scenarios/index.ts';
import { scripts, scriptedSettlementInput } from '../../packages/scenarios/grain-store.ts';
import { baseline, runScene } from '../../packages/sim/index.ts';
import { eraOf, initialSettlement, prepareSettlement } from '../../packages/sim/settlement.ts';
import type { SettlementPlan } from '../../packages/sim/settlement.ts';
import { budgetConfig, eraStatus, planCall } from '../../packages/sim/settlement-budget.ts';
import type { Category } from '../../packages/sim/settlement-budget.ts';
import { placeHistory, placesAt, threadTranscript } from '../../packages/sim/settlement-history.ts';
import { narratorInstructions, residentTurnInstructions, residentView, rulingView, worldRulingInstructions, worldTurnInstructions, worldTurnView } from '../../packages/sim/settlement-views.ts';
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
const parsers = { resident_turn: residentTurnSchema, world_ruling: worldRulingSchema, world_turn: worldTurnSchema, narrator: narratorSchema } as const;
export const defaultModels: SettlementModels = { resident: model, world: model, narrator: model };

type Request = { binding: string; shape: SettlementShape; instructions: string; view: unknown; category: Category; slot: (input: SettlementInput) => CallResult<unknown> | undefined; save: (input: SettlementInput, result: CallResult<never>) => void };
export type StepResult = { revision: number; blocked: boolean; reason?: string };

export class SettlementRunner {
  store: Store;
  provider: Provider;
  constructor(store: Store, provider: Provider) { this.store = store; this.provider = provider; }

  create(input: Pick<Run, 'label' | 'mode' | 'seed' | 'variant' | 'policy' | 'rules' | 'cap'> & { settlement: SettlementSetup }) {
    const setup = input.settlement;
    const spendCap = input.mode === 'live' ? setup.spendCap ?? settlementSpendCap : undefined;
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
      [baseline(initialSettlement(input.seed, setup))]);
  }
  complete(run: Run, head: Scene): boolean { return head.minute >= head.state.horizon || run.head >= settlementSceneLimit; }

  budget(run: Run, world: World) {
    const config = budgetConfig(run.settlement!.years, run.spendCap ?? settlementSpendCap);
    const spend = this.store.bucketSpend(run.lineage);
    return { config, spend, status: eraStatus(config, spend, eraOf(world.settlement!.clock.year)) };
  }
  /** Builds the provider requests a scene needs, from one frozen snapshot. */
  private requests(run: Run, world: World, plan: SettlementPlan): Request[] {
    if (plan.kind === 'round') return plan.turns.map(turn => {
      const contested = turn.reasons.map(reason => /thread ([\w:-]+)/.exec(reason)?.[1]).find(id => id && world.threads?.[id]?.tier === 'contested');
      const category: Category = turn.reasons.some(reason => /succession|heir/i.test(reason)) ? { kind: 'exempt' } : contested ? { kind: 'crisis', id: contested } : { kind: 'normal' };
      return { binding: turn.id, shape: 'resident_turn' as const, instructions: residentTurnInstructions, view: residentView(world, turn), category,
        slot: input => input.turns[turn.id], save: (input, result) => { input.turns[turn.id] = result; } };
    });
    const requests: Request[] = plan.rulings.map(request => ({ binding: request.id, shape: 'world_ruling' as const, instructions: worldRulingInstructions, view: rulingView(world, request),
      category: { kind: 'normal' as const }, slot: input => input.rulings[request.key], save: (input, result) => { input.rulings[request.key] = result; } }));
    if (plan.worldTurn) {
      const threatened = Object.values(world.households ?? {}).some(house => house.unmet > 0);
      requests.push({ binding: plan.worldTurn.id, shape: 'world_turn', instructions: worldTurnInstructions, view: worldTurnView(world),
        category: threatened ? { kind: 'crisis', id: 'world:' + world.settlement!.clock.year } : { kind: 'normal' },
        slot: input => input.worldTurn, save: (input, result) => { input.worldTurn = result; } });
    }
    return requests;
  }
  async step(run: Run, permit: () => boolean, persist: () => void): Promise<StepResult> {
    const previous = this.store.scene(run.id, run.head)!.state, next = run.head + 1;
    if (run.mode !== 'live') {
      const input = scriptedSettlementInput(previous, next, scripts[run.settlement?.script ?? 'quiet']);
      this.store.commit(run.id, runScene(previous, next, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
      return { revision: next, blocked: false };
    }
    const stored = this.store.frontier(run.id);
    const { config, status } = this.budget(run, previous);
    const budget = stored?.settlement?.budget ?? { thrift: status.thrift, era: status.era };
    const world: World = budget.thrift === previous.settlement!.thrift ? previous : { ...previous, settlement: { ...previous.settlement!, thrift: budget.thrift } };
    const plan = prepareSettlement(world, next);
    const frontier: Frontier = stored ?? { scene: next, minute: previous.minute, stage: 'decisions-pending', turns: [], rulings: {},
      settlement: { kind: plan.kind, turns: {}, rulings: {}, budget } };
    const input = frontier.settlement!;
    frontier.deferred = undefined;
    const save = () => { this.store.pending(run.id, frontier); persist(); };
    save();
    const models = run.models ?? defaultModels;
    let blocked: string | undefined;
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
      if (!decision.ok) { blocked ??= decision.reason; return; }
      const chosen = request.shape === 'resident_turn' ? models.resident : request.shape === 'narrator' ? models.narrator : models.world;
      const result = await this.provider.infer(request.shape, run.id, request.binding, request.instructions, request.view, permit, true,
        { model: chosen, bucket: decision.bucket, parallel: settlementConcurrency });
      if (!result.ok && !result.attempts.length && blocking.includes(result.code)) { blocked ??= result.detail; return; }
      request.save(input, (result.ok ? { value: result.value, attempts: result.attempts, source: 'provider' } : { error: result.detail, attempts: result.attempts, source: 'provider' }) as CallResult<never>);
      save();
    }));
    if (blocked || !permit()) {
      frontier.deferred = blocked ?? 'Playback paused. Received results are saved for this decision.';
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
