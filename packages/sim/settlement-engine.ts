import type { World } from '../contracts/index.ts';
import { settlementVersions } from '../contracts/settlement.ts';
import * as live from './settlement.ts';
import { nextGovernor } from './settlement-budget.ts';
import { profileOf, residentInstructionsFor } from './settlement-profiles.ts';
import { narratorView, residentView, rulingView, worldTurnView } from './settlement-views.ts';
import { compileRequests, compileView } from './settlement-compiler.ts';
import * as r3 from './settlement-r3/index.ts';

// Dispatch by `world.settlement.versions.rules`: every recorded save replays (and a paused run resumes) through the
// engine it was recorded with. Rules '3' is the frozen copy in settlement-r3/; the current rules use the live modules.
// Callers that plan, run or view a settlement scene go through `engineFor(world)`, never the live modules directly,
// so an old save never meets new rules. Creating a new run uses `currentEngine` (live).

export type Instructions = { resident: string; ruling: string; worldTurn: string; narrator: string };
export type SettlementEngine = {
  rules: string;
  initialSettlement: typeof live.initialSettlement;
  prepareSettlement: typeof live.prepareSettlement;
  runSettlement: typeof live.runSettlement;
  settlementComplete: typeof live.settlementComplete;
  forkedWorld: typeof live.forkedWorld;
  nextGovernor: typeof nextGovernor;
  residentView: typeof residentView;
  rulingView: typeof rulingView;
  worldTurnView: typeof worldTurnView;
  narratorView: typeof narratorView;
  /** Rule compilations the next scene carries (rules '4'; none for rules '3'), and the view each one sends. Live and scripted runs both read these. */
  compileRequests: typeof compileRequests;
  compileView: typeof compileView;
  /** The instructions this run's calls use (rules '4': from the run's behavior profile). */
  instructions: (world: World) => Instructions;
};

export const currentEngine: SettlementEngine = {
  rules: settlementVersions.rules,
  initialSettlement: live.initialSettlement, prepareSettlement: live.prepareSettlement, runSettlement: live.runSettlement,
  settlementComplete: live.settlementComplete, forkedWorld: live.forkedWorld, nextGovernor,
  residentView, rulingView, worldTurnView, narratorView, compileRequests, compileView,
  instructions: world => {
    const profile = profileOf(world);
    return { resident: residentInstructionsFor(world, profile), ruling: profile.worldRulingInstructions, worldTurn: profile.worldTurnInstructions, narrator: profile.narratorInstructions };
  },
};
/** The frozen rules '3' engine. Its views have the same shape as the live views had at the freeze. */
export const rules3Engine: SettlementEngine = {
  rules: r3.settlementVersions.rules,
  initialSettlement: r3.initialSettlement, prepareSettlement: r3.prepareSettlement as typeof live.prepareSettlement, runSettlement: r3.runSettlement,
  settlementComplete: r3.settlementComplete, forkedWorld: r3.forkedWorld, nextGovernor: r3.nextGovernor,
  residentView: r3.residentView as unknown as typeof residentView, rulingView: r3.rulingView as unknown as typeof rulingView,
  worldTurnView: r3.worldTurnView as unknown as typeof worldTurnView, narratorView: r3.narratorView as unknown as typeof narratorView,
  // Rules '3' had no compiler: its scenes never carry compilations.
  compileRequests: () => [], compileView,
  instructions: () => ({ resident: r3.residentTurnInstructions, ruling: r3.worldRulingInstructions, worldTurn: r3.worldTurnInstructions, narrator: r3.narratorInstructions }),
};
export const engines: Record<string, SettlementEngine> = { [rules3Engine.rules]: rules3Engine, [currentEngine.rules]: currentEngine };

export function engineForRules(rules: string): SettlementEngine {
  const engine = engines[rules];
  if (!engine) throw new Error('No settlement engine for rules ' + rules + '.');
  return engine;
}
/** The engine a settlement world was recorded with. */
export const engineFor = (world: World): SettlementEngine => engineForRules(world.settlement?.versions.rules ?? currentEngine.rules);
