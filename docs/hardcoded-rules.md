# Hardcoded rules: the living inventory

This is the inventory from `docs/plan-v3.md` section 2: every rule in the settlement engine that decides an outcome, its
owner from now on, and where it lives. It reflects the settlement-v4 day-1 change (rules `'4'`). Streams update
their own rows as they land work. Change only a row's **Status** and **Where now** cells, and add a note under
"Changes" when a row moves.

**How to find a row in the code.** Every row still in code carries a greppable tag:
- `// HARDCODED <row> -> world|residents|removed` marks a rule the world or the residents will own (streams A, B, C remove these).
- `// LAW <row>` and `// PLUMBING <row>` mark fixed rules kept on purpose.
- `packages/sim/settlement-laws.ts` holds every Law and Plumbing constant with its row id and reason.

```sh
grep -rn "HARDCODED\|// LAW\|// PLUMBING" packages/sim/*.ts packages/contracts/settlement.ts
```

**Status values**
- **hardcoded**: still a fixed rule in code that someone else should own.
- **law** / **plumbing**: kept on purpose. The constant lives in `settlement-laws.ts`, or the code is tagged where no constant exists.
- **moved**: now owned by the world (codex) or the residents. Say how in the cell.
- **removed**: deleted from the engine.

**Files after the split** (all `packages/sim/`):
- `settlement-core.ts`: shared helpers.
- `settlement-threads.ts` (B): turns, threads and pacing.
- `settlement-actions.ts` (C): agreed actions, rules, seats and succession.
- `settlement-economy.ts` (A): rulings, events and seasons.
- `settlement-world.ts` (A): ruling validation, cache key and odds.
- `settlement-people.ts` (B): demography.
- `settlement-views.ts` (B): views.
- `settlement-terrain.ts` (A): terrains.
- `settlement-laws.ts` (shared, row by row): laws and plumbing.
- `settlement-budget.ts`: section 2h.

Prompts live in `packages/scenarios/profiles/default.json`.

## 2a. Economy and production

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| E1 | Exactly 6 stocks | World | hardcoded (the type is open: `ResourceId = string`; the codex `codexResources` starts with the six; provider schemas still enumerate them) | `contracts/settlement.ts` `stocks`, `stockSchema`, `initialResources`; `settlement-core.ts` `zeros` |
| E2 | Foraging 0.8 / 1.3 / 1.5 / 0.4 per member per season | World | hardcoded | `settlement-economy.ts` `forage` |
| E3 | Field harvest curve 0.5 / 1 / 2 / 0 | World | hardcoded | `settlement-economy.ts` `harvest` |
| E4 | Timber +1 per household a year; nothing else regrows | World | hardcoded | `settlement-economy.ts` `advanceSeason` |
| E5 | Food kept before spoiling = 2 × members + 2 | World | hardcoded | `settlement-economy.ts` `keepLimit` |
| E6 | Starting stocks 8/6/2/3/2/1; a new household starts with 2 food | Scenario / world / residents' terms | hardcoded | `settlement-economy.ts` `defaultStocks`; `settlement-actions.ts` `moveHousehold` |
| E7 | Upkeep = 1 timber a year, paid automatically | World + residents | hardcoded | `settlement-economy.ts` `advanceSeason` |
| E8 | Wear = 1% + 0.4% × exposure per season | World | hardcoded | `settlement-economy.ts` `advanceSeason` |
| E9 | Repair restores +60% / +30% | World | hardcoded | `settlement-economy.ts` `finishProject` |
| E10 | Only field and store have effects; other yields ignored | World | hardcoded | `settlement-economy.ts` `applyRuling`, `finishProject`, `advanceSeason` |
| E11 | A store holds food by default; surplus auto-deposited | World + residents | hardcoded | `settlement-economy.ts` `depositSurplus`, `finishProject` |
| E12 | Trade is a one-off ruling with no counterparty | Residents + world | hardcoded | `settlement-actions.ts` `execute`; `settlement-economy.ts` `finishProject` |
| E13 | A field defaults to yield = capacity / 2 | World | hardcoded | `settlement-economy.ts` `finishProject` |
| E14 | An unmatched build becomes a "workshop" | World | hardcoded | `settlement-actions.ts` `execute` |
| E15 | Ruling cache keyed by keyword class | World (kind id) | hardcoded | `settlement-world.ts` `classes`, `rulingKey`; `settlement-economy.ts` `resolveRulings` |
| E16 | Tech tier = standing places / 4, capped at 3 | **Law** (to be redefined by variety) | law | `settlement-laws.ts` `techTierPlaces`, `techTierMax` (used by `settlement-world.ts` `techTier`) |

## 2b. Ownership, upkeep and access

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| O1 | Owners = every builder's household | Residents (law fallback: sponsor's household) | hardcoded | `settlement-actions.ts` `execute` |
| O2 | Maintainer = the non-sponsor household; keeper = its builder | Residents | hardcoded | `settlement-economy.ts` `finishProject` |
| O3 | Upkeep shortfall becomes a broken promise, −1 trust | Residents | hardcoded | `settlement-economy.ts` `advanceSeason` |
| O4 | Owners may withdraw without limit | Residents | hardcoded | `settlement-economy.ts` `canAccess` |
| O5 | Shortage withdrawals in household order | **Law** (seeded rotation) | law, pending: no constant; still household order | `settlement-economy.ts` `advanceSeason` (tagged `LAW O5`) |
| O6 | Field output split evenly among owners | Residents | hardcoded | `settlement-economy.ts` `advanceSeason` |
| O7 | Rules can only say "X may take some/most/all of one store" | Residents + compiler | hardcoded (`CompiledRule` type ready) | `settlement-economy.ts` `canAccess`; `contracts` Stream C section |

## 2c. What residents can say and do

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| A1 | Prompt example "build a raised grain store" | Removed | hardcoded (moved verbatim into data) | `packages/scenarios/profiles/default.json` `residentInstructions` |
| A2 | Too-small feedback lists verbs | Removed | hardcoded | `settlement-threads.ts` `runRound` |
| A3 | Prompt says "four decision-making seats" | Written from the live seat count | hardcoded (data) | `profiles/default.json` `residentInstructions` |
| A4 | 19 fixed verbs | **Plumbing** | plumbing | `contracts/settlement.ts` `verbs` |
| A5 | 10 fixed archetypes | World (the 10 stay as render families) | hardcoded (`renderFamilies` alias ready) | `contracts/settlement.ts` `archetypes` |
| A6 | some / most / all | **Law** | law | `settlement-laws.ts` `shareFraction` (from contracts), `capacityFactor` |
| A7 | Too-small regex (errand words or any digit) | **Law** pre-filter, minus the digit test | law (digit test still there) | `settlement-laws.ts` `tooSmallPattern`, `tooSmallExemptVerbs` |
| A8 | Keeper found by keeping words | Residents | hardcoded | `settlement-actions.ts` `execute` |
| A9 | Heir, successor and seat by regex; `/seat-[1-4]/` | Residents | hardcoded (the `/seat-[1-4]/` assumption is gone: seat ids are open) | `settlement-actions.ts` `seatRole`; `settlement-threads.ts` `seatClaim`, `initialTier` |
| A10 | Skill relevance regex; +4 per level, capped at 12 | World (which skills) + **Law** (bonus size) | hardcoded + law | `settlement-world.ts` `relevantSkill`; `settlement-laws.ts` `skillBonusPerLevel`, `skillBonusCap` |
| A11 | Offer bonus +0 / +2 / +4 | **Law** | law | `settlement-laws.ts` `offerBonus` |
| A12 | Standing stance consents for residents under thrift | Removed | hardcoded | `settlement-threads.ts` `standingAccepts`, stance writes in `openThread`, `applyReply` |
| A13 | Customs deduplicated by exact text | **Plumbing** | plumbing | `settlement-actions.ts` `execute` |

## 2d. Governance and who gets to act

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| G1 | Exactly 4 seats | Residents (cap 12, plumbing) | hardcoded (four created at founding; `SeatId` is an open string matching `seatIdPattern`) | `contracts/settlement.ts` `seatIds`; `settlement.ts` `initialSettlement` |
| G2 | Only seat holders take initiatives | **Law**: every adult gets a yearly initiative | law (current form) | `settlement-threads.ts` `callable`; caps in `settlement-laws.ts` `voicesCap`, `exemptCap` |
| G3 | Succession default: oldest adult of the household | **Law** fallback | law | `settlement-laws.ts` `successionDefaultText`; `settlement-people.ts` `successorFor` |
| G4 | Thread tiers chosen by fixed rules | **Plumbing** | plumbing | `settlement-threads.ts` `initialTier`; `settlement-laws.ts` `tierRank` |
| G5 | Round caps 1/3/5; 1 round per season; 4 reopens per era | **Plumbing** (up to 3 rounds a season for consequential and contested) | plumbing (one round a season still) | `settlement-laws.ts` `roundCaps`, `reopenLimitPerEra`, `maxRoundsPerSeason`, `thriftConsequentialRounds`; `settlement-threads.ts` `threadDue` |
| G6 | Trust +1 / −1, ±5 clamp | **Law** | law | `settlement-laws.ts` `trustStep`, `trustLimit` |
| G7 | Claim conflicts pick the first claimant in seat order | **Law** (seeded order) | law, pending: still seat order | `settlement-threads.ts` `detectConflicts` (tagged `LAW G7`) |

## 2e. People and generations

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| P1 | Mortality by age, × hunger, × 1.5 alone | **Law** base | law | `settlement-laws.ts` `mortality`, `carerMaxAge`, `causeAges` |
| P2 | Birth chance 25%, × hunger, × 0.35 crowded | **Law** base | law | `settlement-laws.ts` `birthChance` |
| P3 | Housing = 5 free camp places + dwellings at 2 to 8 | World | hardcoded | `settlement-people.ts` `housing` |
| P4 | Couples formed automatically | Residents | hardcoded | `settlement-people.ts` `couple` |
| P5 | Leaving 10% / 20% for seatless adults 16 to 40 | **Law** base | law | `settlement-laws.ts` `departure` |
| P6 | Coming of age 16, 25-year eras, 4 seasons | **Plumbing** | plumbing | `contracts/settlement.ts`, re-exported by `settlement-laws.ts` |
| P7 | Names from 24 syllables; "Newcomer N" | Residents / world | hardcoded | `settlement-people.ts` `syllables`; `settlement-economy.ts` `applyEvent` |
| P8 | Newborns are blank | Residents (inherit with provenance) | hardcoded (`Person.traits`, `Person.influences` ready) | `settlement-people.ts` `newPerson` |
| P9 | Teaching: teacher's level − 1, instantly | World | hardcoded | `settlement-actions.ts` `execute` (`teach`) |

## 2f. World events

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| W1 | 8 event kinds; "most turns should be quiet" | World | hardcoded (`EventEffect` type ready) | `contracts/settlement.ts` `hazards`, `opportunities`; `profiles/default.json` `worldTurnInstructions`; `settlement-economy.ts` `applyEvent` |
| W2 | Blight, drought, flood, rich seam, trader effects | World (within severity caps) | hardcoded | `settlement-economy.ts` `applyEvent` |
| W3 | Flood takes household food; flood at home cuts forage ×0.7 | World | hardcoded | `settlement-economy.ts` `applyEvent`, `advanceSeason` |
| W4 | Damage −(0.2 + 0.15 × severity); below 0.3 destroyed; holdings halved | World (size) + **Law** (threshold) | hardcoded + law | `settlement-economy.ts` `applyEvent`; `settlement-laws.ts` `destroyBelowCondition` |
| W5 | Damage chance formula | **Law** (+ per-kind vulnerability from the world) | law | `settlement-laws.ts` `damageChance` |
| W6 | Newcomers 2 + severity, aged 20/25/30, 4 food, least exposed zone, no seat | World + residents | hardcoded | `settlement-economy.ts` `applyEvent` |
| W7 | Event budgets 5 / 12 / 25 a century; 1 a turn (2 harsh) | **Plumbing** | plumbing | `settlement-laws.ts` `eventBudget`, `eventsPerTurn` (`eventBudgets` in contracts) |
| W8 | Three hand-made terrains | World (presets stay) | hardcoded | `settlement-terrain.ts` `terrains` |

## 2g. What residents see

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| V1 | Views keep the last 24 places, 16 rules, first 16 households | **Plumbing**, re-ranked by relevance | plumbing (still recency) | `settlement-laws.ts` `viewCaps`; `settlement-views.ts` `cap` |
| V2 | The ruling view lists no kinds or economy | World (show the codex) | hardcoded | `settlement-views.ts` `rulingView` |

## 2h. Budget and pacing

Plumbing on purpose. Envelopes, the governor, the reserve, the hard stop and the consequential cap per season live in
`packages/sim/settlement-budget.ts`. The review cadence, world-turn cadence and batch size are in `settlement-laws.ts`
(`reviewEvery`, `worldTurnEveryYears`, `maxBatchSeasons`). The 40 KB view cap is in `packages/agency/provider.ts`.

## Counts

At the day-1 change (rules `'4'`), by primary owner:
- 25 to the world, 13 to the residents and 4 removed or rewritten. All 42 are still hardcoded.
- 13 Law and 7 Plumbing. These are kept on purpose.

## Changes

- **Day 1 (rules '4').**
  - Law and Plumbing constants moved into `settlement-laws.ts`.
  - World- and resident-owned rules are tagged in place.
  - Prompts moved verbatim to `profiles/default.json`.
  - Seat ids and resource ids became open strings.
  - Rules '3' saves replay through the frozen `packages/sim/settlement-r3/`.
