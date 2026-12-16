import type { Scene } from '../../packages/contracts/index.ts';
import type { ResidentTurn, SeatAgent, SettlementSetup } from '../../packages/contracts/settlement.ts';
import { scriptedTurn } from '../../packages/bench/baselines.ts';
import type { BaselineName } from '../../packages/bench/baselines.ts';
import { scriptedSettlementInput } from '../../packages/scenarios/grain-store.ts';
import type { ScriptedAgents } from '../../packages/scenarios/grain-store.ts';
import { scenarios } from '../../packages/scenarios/settlement-scenarios.ts';
import { baseline, runScene } from '../../packages/sim/index.ts';
import { lineOf } from '../../packages/sim/settlement-agents.ts';
import { initialSettlement, prepareSettlement, settlementComplete } from '../../packages/sim/settlement.ts';
import { residentView } from '../../packages/sim/settlement-views.ts';
import type { Store } from '../../packages/store/index.ts';
import { studyAgents } from './settlement-study-agents.ts';

// Bench tests: runs played by the scripted residents with the study's fixture world as the referee. No server, no calls.

const agent = (model: string): SeatAgent => ({ model, route: 'scripted', strategy: 'none' });
/** A setup whose four founding lines are played by the named scripts (one name: all four). */
export function offlineSetup(names: BaselineName | BaselineName[], years: number, scenario = 'riverbank'): SettlementSetup {
  const four = Array.isArray(names) ? names : [names, names, names, names];
  return { ...scenarios.find(item => item.id === scenario)!.setup, years, agents: four.map(agent) };
}
/** Plays a setup to its horizon. `onTurn` sees every scripted answer. */
export function playOffline(seed: string, setup: SettlementSetup, onTurn: (turn: ResidentTurn) => void = () => undefined, world: ScriptedAgents = studyAgents): Scene[] {
  const scenes: Scene[] = [baseline(initialSettlement(seed, setup))];
  while (!settlementComplete(scenes.at(-1)!.state)) {
    if (scenes.length > setup.years * 80) throw new Error('The offline run did not reach its horizon.');
    const state = scenes.at(-1)!.state, plan = prepareSettlement(state, scenes.length), input = scriptedSettlementInput(state, scenes.length, world);
    if (plan.kind === 'round') for (const turn of plan.turns) {
      const value = scriptedTurn(setup.agents![lineOf(state, turn.person)].model as BaselineName, state, turn, residentView(state, turn));
      onTurn(value);
      input.turns[turn.id] = { value, attempts: [], source: 'scripted' };
    }
    scenes.push(runScene(state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
  }
  return scenes;
}
export const saveOffline = (store: Store, seed: string, setup: SettlementSetup, scenes: Scene[]) => store.create({ label: 'Offline ' + seed, mode: 'live', seed, variant: 'riverbank', policy: 'selective', rules: [], cap: 10_000, engine: 'settlement-v1', settlement: setup }, scenes);
