import type { Variant } from '../../packages/contracts/index.ts';
import type { SettlementSetup } from '../../packages/contracts/settlement.ts';

// Typed local stand-ins for routes that docs/settlement-v1-api.md and packages/contracts/settlement.ts do not define yet.
// When the contracts add them, replace these with imports from packages/contracts/settlement.ts.

/** GET /settlement/scenarios — the recorded starters (plan-v2 phase 6), offered as starting conditions only. */
export type Scenario = { id: string; title: string; description: string; variant: Variant; setup: SettlementSetup };
export type ScenariosResponse = { scenarios: Scenario[] };
