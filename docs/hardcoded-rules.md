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
| E1 | Exactly 6 stocks | World | moved: resource ids are open everywhere: `stockSchema` takes any codex id (offers, wants, founder stocks, ruling costs, provider schemas); the engine checks ids against the run's codex (unknown offers get feedback, founding drops stocks the terrain lacks); the founder editor lists the chosen terrain's resources; rules '3' saves validate through the frozen r3 schemas | `contracts/settlement.ts` `resourceIdSchema`, `stockSchema`; `settlement-threads.ts` `cleanTerms`; `settlement-economy.ts` `foundEconomy`; `apps/viewer/FounderEditor.tsx` |
| E2 | Foraging 0.8 / 1.3 / 1.5 / 0.4 per member per season | World | moved: each land resource's `wild` (per worker per season), `pool` and `regrowth` per zone come from the terrain codex; gathering depletes zone pools. Gathering order is Law E18 | `settlement-terrain.ts` presets / `terrainSpec`; `settlement-economy.ts` `advanceSeason` |
| E3 | Field harvest curve 0.5 / 1 / 2 / 0 | World | moved: a kind's `outputs` and `seasonal` multipliers | codex `KindEntry`; `settlement-economy.ts` `advanceSeason` |
| E4 | Timber +1 per household a year; nothing else regrows | World | moved: per-resource `regrowth` per zone per season (land resources only, validated) | codex `Resource`; `settlement-economy.ts` `advanceSeason` |
| E5 | Food kept before spoiling = 2 × members + 2 | World | moved: per-resource `spoilage` per season; a kind's `preserves` shields what it holds | codex `Resource`, `KindEntry`; `settlement-economy.ts` `advanceSeason` |
| E6 | Starting stocks 8/6/2/3/2/1; a new household starts with 2 food | Scenario / world / residents' terms | moved: founding stocks are the scenario's or the terrain's (founders' own win); a household that moves out takes what the movers' terms name (`offer`: some / most / all of one resource the old household holds, which needs the old household's voice), and starts with every codex resource at zero plus that, and no shelter; Law fallback only when the terms are silent: a per-head share of `moveFallbackResources` | `settlement-economy.ts` `foundEconomy`; `settlement-actions.ts` `moverTakings`, `moveHousehold`; `settlement-laws.ts` `moveFallbackResources` |
| E7 | Upkeep = 1 timber a year, paid automatically | World + residents | moved: per-kind `upkeep`, paid by the keeper's household (Stream C's terms), else the first owner | codex `KindEntry`; `settlement-economy.ts` `advanceSeason` |
| E8 | Wear = 1% + 0.4% × exposure per season | World | moved: per-kind `wear`; the exposure share is Law (`exposureWear`) | codex `KindEntry`; `settlement-laws.ts` `exposureWear` |
| E9 | Repair restores +60% / +30% | World | moved: per-kind `repair` (else the repair ruling's condition effect); partial outcomes are Law (`outcomeScale`, `partialRepair`) | codex `KindEntry`; `settlement-economy.ts` `finishProject` |
| E10 | Only field and store have effects; other yields ignored | World | moved: every standing place applies its kind's inputs, outputs, workers and holdings each season; damaged output is Law (`damagedOutput`) | `settlement-economy.ts` `advanceSeason` |
| E11 | A store holds food by default; surplus auto-deposited | World + residents | law (fallback): the kind says what it `holds`; owners keep `householdBufferSeasons` at home and store the rest in places they own until residents' terms say who deposits | `settlement-laws.ts` `householdBufferSeasons`; `settlement-economy.ts` (tagged `LAW E11`) |
| E12 | Trade is a one-off ruling with no counterparty | Residents + world | moved: a trade needs a counterparty. With another household (people from it named in the terms, so its voice consents) the agreed `offer` and `want` (shares of what each side holds) are exchanged as agreed, with no world call. With outsiders, a world event must have brought them (`trade`: what they want and offer, how long they stay); the world rules the exchange and the validator lets it bring in only what they offer and give up only what they want. No counterparty: feedback, nothing happens | `settlement-actions.ts` `householdTrade`; `settlement-core.ts` `tradeCounterparty`, `outsidersHere`; `settlement-economy.ts` `applyEvent`, `finishProject`; `settlement-world.ts` `validateRuling` |
| E13 | A field defaults to yield = capacity / 2 | World | removed: output comes only from the kind entry | — |
| E14 | An unmatched build becomes a "workshop" | World | plumbing: the ruling names the kind (existing or new) and its render family; an unruled planned site shows a render-only placeholder family until then | `settlement-world.ts` `guessArchetype`; Stream C's `plannedRenderFamily` |
| E15 | Ruling cache keyed by keyword class | World (kind id) | moved: the ruling names a codex kind; the cache key is verb + normalized object text (repairs: the kind), so any wording the world maps to a kind reuses it; explore, trade and other one-off stock effects are never cached; each build still rolls with its own adjusted odds | `settlement-world.ts` `rulingKey`, `normalizeObject`; `settlement-economy.ts` `resolveRulings` |
| E16 | Tech tier = standing places / 4, capped at 3 | **Law** (to be redefined by variety) | law: tier = (distinct render families standing − 1 + distinct skills at level 3+) / 4, capped at 3 | `settlement-laws.ts` `techTierOf`, `techTierVariety`, `techSkillLevel`, `techTierMax` |
| E17 | (new) Conservation and bounds for world-written kinds | **Law** | law: outputs need inputs or workers; made resources need inputs; only land resources regrow; output per season ≤ inputs + workers × `outputMultiple[tier]` × wild food per worker; capacity ≤ `capacityCap[tier]`; one-off gains bounded; effects physical only; a twice-rejected ruling stalls | `settlement-laws.ts` `kindBounds`, `rejectionsToStall`, `namesSocialThing`; `settlement-world.ts` `validateKind`, `validateRuling` |
| E18 | (new) Bodies and labor | **Law** | law: one `food` per person per season; worker share by age; gather food for this season plus 1 more, then other land resources evenly | `settlement-laws.ts` `foodResource`, `foodShortfall`, `foodPerPerson`, `workerShare`, `gatherAheadSeasons` |
| E19 | (new) Stalled builds | **Law** | law: a stalled build records its reason on the site, wakes the sponsor, resumes when its household rules a new build of the same kind, and is abandoned after 2 untouched years | `settlement-laws.ts` `stallAbandonYears`; `settlement-economy.ts` `startProject`, `applyRuling`, `abandonStale` |
| E20 | (new) Run monitor | **Law** | law: yearly food per person and resource per person against sane bounds; a breach held 2 years asks the next world turn for a correction (versioned in `codexRevisions`); shortfall severities | `settlement-laws.ts` `monitorBounds`, `shortfallSeverity`; `settlement-economy.ts` `monitor`, `applyCorrections` |
| E21 | (new) Economy display and layout | **Plumbing** | plumbing: percentages, rounding, float tolerance, object-text cap for the cache, founding-camp layout, the year's last season | `settlement-laws.ts` `percentScale`, `percent`, `floorHundredths`, `tolerance`, `objectTextCap`, `campRing`, `lastSeason` |

## 2b. Ownership, upkeep and access

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| O1 | Owners = every builder's household | Residents (law fallback: sponsor's household) | moved: the build terms' `owners` field; Law fallback (sponsor's household) when silent | `settlement-actions.ts` `ownershipFromTerms` (used by `execute` for a planned build); `settlement-laws.ts` `ownershipFallback` |
| O2 | Maintainer = the non-sponsor household; keeper = its builder | Residents | moved: the terms' `keeper` field (Law fallback: the sponsor); `finishProject` uses `ownershipFromTerms` | `settlement-actions.ts` `ownershipFromTerms`; `settlement-economy.ts` `finishProject` |
| O3 | Upkeep shortfall becomes a broken promise, −1 trust | Residents | moved: an upkeep shortfall writes a `lapsed` line and wakes the keeper and owners (kind `upkeep`); no trust change, no automatic broken promise | `settlement-economy.ts` `advanceSeason` |
| O4 | Owners may withdraw without limit | Residents | moved: compiled access effects may limit owners too (Law fallback: owners not named keep full access); withdrawals go through `ruleAllows` | `settlement-compiler.ts` `ruleAllows`; `settlement-economy.ts` `canAccess` |
| O5 | Shortage withdrawals in household order | **Law** (seeded rotation) | law | `settlement-laws.ts` `seededRotation`; `settlement-economy.ts` `advanceSeason` (tagged `LAW O5`) |
| O6 | Field output split evenly among owners | Residents | moved: the terms' `shares` (Law fallback: even split), stored on the place at finish and used to divide output | `settlement-actions.ts` `ownershipFromTerms`; `settlement-economy.ts` `finishProject`, `advanceSeason` |
| O7 | Rules can only say "X may take some/most/all of one store" | Residents + compiler | moved: plain-language rules, customs, agreements and institutions compile (one `rule_compile` world call) to who / what / how much / when / breach plus effects limited to stock moves, seats, access and teaching speed; in force only after every party accepts; enforced each season (`applyCompiledRules`); a breach wakes the parties when it begins (plumbing: a continuing breach is logged without waking them again) | `settlement-compiler.ts`; `contracts` Stream C section; `settlement.ts` `runSettlement`; `settlement-economy.ts` `advanceSeason` |

## 2c. What residents can say and do

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| A1 | Prompt example "build a raised grain store" | Removed | removed: profile `default` v2 describes the form of an action only, with no example objects (v1 archived verbatim as `default@1.json` for old runs) | `packages/scenarios/profiles/default.json` `residentInstructions`; `tests/settlement-agency.test.ts` scans every current profile |
| A2 | Too-small feedback lists verbs | Removed | removed: the feedback states the five-year test only; the vague-action fallback re-asks once a season with the household's own physical shortfalls (`householdShortfalls`), never examples | `settlement-threads.ts` `tooSmallFeedback`; `settlement-laws.ts` `repromptPerSeason` |
| A3 | Prompt says "four decision-making seats" | Written from the live seat count | removed: the profile says `{seats}`, filled from live state at call time | `settlement-profiles.ts` `residentInstructionsFor`, `seatPhrase`; `settlement-engine.ts` `instructions` |
| A4 | 19 fixed verbs | **Plumbing** | plumbing | `contracts/settlement.ts` `verbs` |
| A5 | 10 fixed archetypes | World (the 10 stay as render families) | moved: kinds are open codex entries the world writes; the 10 stay only as the render-family list the viewer can draw (each kind names one). E16 counts distinct families as Law; nothing else decides by family | `contracts/settlement.ts` `archetypes` / `renderFamilies`; codex `KindEntry.renderFamily` |
| A6 | some / most / all | **Law** | law | `settlement-laws.ts` `shareFraction` (from contracts), `capacityFactor` |
| A7 | Too-small regex (errand words or any digit) | **Law** pre-filter, minus the digit test | law (digit test removed; never shown to a model) | `settlement-laws.ts` `tooSmallPattern`, `tooSmallExemptVerbs` |
| A8 | Keeper found by keeping words | Residents | moved: the terms' `keeper` field; the keeping words remain only for terms that predate the field (transitional, in the laws file) | `settlement-actions.ts` `execute`; `settlement-laws.ts` `legacyRoleWords` |
| A9 | Heir, successor and seat by regex; `/seat-[1-4]/` | Residents | moved: the terms' `heir` and `seat` fields decide in `seatRole`, `seatClaim` and `initialTier`; a live turn always carries them (the provider schema fills absent fields with null), so rules '4' never reads role words. `legacyRoleWords` (Plumbing) are read only for scripted terms written before the fields; rules '3' saves use the frozen engine | `settlement-actions.ts` `seatRole`; `settlement-threads.ts` `seatClaim`, `initialTier`; `settlement-laws.ts` `legacyRoleWords` |
| A10 | Skill relevance regex; +4 per level, capped at 12 | World (which skills) + **Law** (bonus size) | law (the regex is gone: each kind's `skills` names what counts) | `settlement-world.ts` `skillBonus`; `settlement-laws.ts` `skillBonusPerLevel`, `skillBonusCap` |
| A11 | Offer bonus +0 / +2 / +4 | **Law** | law | `settlement-laws.ts` `offerBonus` |
| A12 | Standing stance consents for residents under thrift | Removed | removed: no stance is recorded and nothing accepts on anyone's behalf; under thrift the governor may only defer a round (the `standingAccepts` stub and its import are gone) | `settlement-threads.ts` |
| A13 | Customs deduplicated by exact text | **Plumbing** | plumbing (kept; the same text again is now recorded as reaffirmed, not as a revision) | `settlement-actions.ts` `execute` |

## 2d. Governance and who gets to act

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| G1 | Exactly 4 seats | Residents (cap 12, plumbing) | moved: four at founding; residents add seats by a contested thread every seat holder accepts (`take_role` with a new `seat` id) or by a compiled governance rule (`seat_grant` / `seat_hold` / `seat_remove`); Plumbing cap 12 | `settlement-laws.ts` `seatCap`; `settlement-actions.ts` `seatRole`; `settlement-compiler.ts` `applySeat`; founder fork no longer parses the seat id (`apps/server/settlement.ts` `fork`) |
| G2 | Only seat holders take initiatives | **Law**: every adult gets a yearly initiative | law (new form): every adult gets a yearly review (from year 1, due in the first season, folded into any call that year, else a standalone call on the people line, capped at 600 a century); a seat holder initiates in any turn, anyone else once a year; any wake addressed to a person makes them callable | `settlement-threads.ts` `callable`, `reviewOwed`, `mayInitiate`, `businessItems`, `governBusiness`; `settlement-laws.ts` `yearlyReview`, `yearlyReviewSeason`, `peopleReviewCap`, `voicesCap`, `exemptCap`, `shortfallWakeSeasons` |
| G3 | Succession default: oldest adult of the household | **Law** fallback | law | `settlement-laws.ts` `successionDefaultText`; `settlement-people.ts` `successorFor` |
| G4 | Thread tiers chosen by fixed rules | **Plumbing** | plumbing | `settlement-threads.ts` `initialTier`; `settlement-laws.ts` `tierRank` |
| G5 | Round caps 1/3/5; 1 round per season; 4 reopens per era | **Plumbing** (up to 3 rounds a season for consequential and contested) | plumbing: routine threads 1 round a season, consequential and contested up to 3 | `settlement-laws.ts` `roundCaps`, `reopenLimitPerEra`, `maxRoundsPerSeason`, `thriftConsequentialRounds`, `threadRoundsPerSeason`; `settlement-threads.ts` `threadDue` (`Thread.seasonRounds`) |
| G6 | Trust +1 / −1, ±5 clamp | **Law** | law | `settlement-laws.ts` `trustStep`, `trustLimit` |
| G7 | Claim conflicts pick the first claimant in seat order | **Law** (seeded order) | law: `claimOrder` (seeded by run seed and zone) orders competing claimants in `detectConflicts` | `settlement-actions.ts` `claimOrder`; `settlement-threads.ts` `detectConflicts` |

## 2e. People and generations

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| P1 | Mortality by age, × hunger, × 1.5 alone | **Law** base | law | `settlement-laws.ts` `mortality`, `carerMaxAge`, `causeAges` |
| P2 | Birth chance 25%, × hunger, × 0.35 crowded | **Law** base | law | `settlement-laws.ts` `birthChance` |
| P3 | Housing = 5 free camp places + dwellings at 2 to 8 | World | moved: shelter is the capacity of standing places whose codex kind relieves `shelter` (half when damaged); each household's founding camp is such a kind and wears without upkeep; crowding is a physical shortfall and feeds the P1/P2 modifiers | `settlement-economy.ts` `shelterCapacity`; `settlement-people.ts` `housing`; `settlement-needs.ts` `demographyFor` |
| P4 | Couples formed automatically | Residents | moved: a household forms when two people both ask (`partner` in the turn); the auto-couple is a Law fallback only for adults who chose nobody | `settlement-people.ts` `askPartner`, `couple`; `settlement-laws.ts` `autoCouple` |
| P5 | Leaving 10% / 20% for seatless adults 16 to 40 | **Law** base | law (halved for someone with a role or an initiative this year) | `settlement-laws.ts` `departure` (`engagedFactor`) |
| P6 | Coming of age 16, 25-year eras, 4 seasons | **Plumbing** | plumbing | `contracts/settlement.ts`, re-exported by `settlement-laws.ts` |
| P7 | Names from 24 syllables; "Newcomer N" | Residents / world | law (fallback name only): parents name the child on the birth wake (`names` in the turn); newcomers are Stream A's | `settlement-people.ts` `nameChildren`, `syllables`; `settlement-economy.ts` `applyEvent` |
| P8 | Newborns are blank | Residents (inherit with provenance) | moved: at coming of age the youth's own call forms values, temperament and traits, citing parents or teachers (`formation`); Law fallback draws from the parents (and a teacher) with provenance in `influences`; household skills pass by apprenticeship at level 1 | `settlement-people.ts` `formPerson`, `shapersOf`; `settlement-laws.ts` `inheritance`, `apprenticeLevel` |
| P9 | Teaching: teacher's level − 1, instantly | World | moved: teaching is a project the world rules on once per skill (the ruling is cached per skill): how many seasons it takes and, in a `skill` effect, the level a learner reaches (a partial outcome reaches part of it); Law: never above the teacher's level; a compiled teaching-speed rule (a school) divides the seasons | `settlement-actions.ts` `execute`; `settlement-economy.ts` `startProject`, `finishProject`; `settlement-world.ts` `rulingKey`, `skillOf`; `settlement-compiler.ts` `teachingFactor` |

## 2f. World events

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| W1 | 8 event kinds; "most turns should be quiet" | World | moved: event kinds and hazard names are open strings with their own `reach`, `damage`, `effects`, `arrivals` and `trade`; ruling risks name any hazard; the quiet line is dropped (profile `default` v2 and later) | `contracts/settlement.ts` `eventSchema`; `settlement-economy.ts` `applyEvent` |
| W2 | Blight, drought, flood, rich seam, trader effects | World (within severity caps) | moved: effects come in the event; Law `severityCaps` bounds them | `settlement-economy.ts` `applyEvent`; `settlement-laws.ts` `severityCaps` |
| W3 | Flood takes household food; flood at home cuts forage ×0.7 | World | moved: an event's `resource` and `modifier` effects (by zone and resource) | `settlement-economy.ts` `applyEvent`, `factorFor` |
| W4 | Damage −(0.2 + 0.15 × severity); below 0.3 destroyed; holdings halved | World (size) + **Law** (threshold) | law: the event's `damage` × the kind's `vulnerability` (capped by severity); holdings lose the same fraction; the destroy threshold stays Law | `settlement-economy.ts` `applyEvent`; `settlement-laws.ts` `destroyBelowCondition`, `severityCaps` |
| W5 | Damage chance formula | **Law** (+ per-kind vulnerability from the world) | law: reach (`exposed` / `all` / `none`) from the event, vulnerability from the kind | `settlement-laws.ts` `damageChance` |
| W6 | Newcomers 2 + severity, aged 20/25/30, 4 food, least exposed zone, no seat | World + residents | moved: the world names the newcomers (name, age, skills), up to a severity cap; they arrive with nothing and no shelter, and every seat holder is woken (`arrival`) to decide where they settle and whether they get a voice | `settlement-economy.ts` `applyEvent` |
| W7 | Event budgets 5 / 12 / 25 a century; 1 a turn (2 harsh) | **Plumbing** | plumbing | `settlement-laws.ts` `eventBudget`, `eventsPerTurn` (`eventBudgets` in contracts) |
| W8 | Three hand-made terrains | World (presets stay) | moved: presets are data in the codex shape (`TerrainSpec`); a world-described terrain is written by one `world_terrain` call before the run (POST `/settlement/terrain`, instructions from the profile's `terrainInstructions`), validated, and recorded in `setup.terrainSpec`, so replay never calls; a prompt without its written terrain is refused | `settlement-terrain.ts`; `apps/server/settlement.ts` `describeTerrain` |

## 2g. What residents see

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| V1 | Views keep the last 24 places, 16 rules, first 16 households | **Plumbing**, re-ranked by relevance | plumbing: places and rules ranked by relevance (owned, inherited, kept, used, nearby; ties oldest first), households by own then seated; memory sizes in one place; a place keeps its last 60 history lines in state (`historyCap`; the journal keeps them all) | `settlement-laws.ts` `viewCaps`, `relevanceWeights`, `memoryCaps`, `turnCaps`, `historyCap`; `settlement-views.ts` `residentView` (`ranked`) |
| V2 | The ruling view lists no kinds or economy | World (show the codex) | moved: ruling and world-turn views carry every kind and resource with its numbers, the terrain baseline, tier bounds, the monitor and any correction request | `settlement-views.ts` `rulingView`, `worldTurnView`; `settlement-needs.ts` `codexForWorld` |

## 2h. Budget and pacing

Plumbing on purpose. Envelopes, the governor, the reserve, the hard stop and the consequential cap per season live in
`packages/sim/settlement-budget.ts`. The review cadence, world-turn cadence and batch size are in `settlement-laws.ts`
(`reviewEvery`, `worldTurnEveryYears`, `maxBatchSeasons`). The 40 KB view cap is in `packages/agency/provider.ts`.

## Counts

At the day-1 change (rules `'4'`), by primary owner:
- 25 to the world, 13 to the residents and 4 removed or rewritten. All 42 were still hardcoded.
- 13 Law and 7 Plumbing. These are kept on purpose.

After wave 1 and its integration (the live tally is printed by `tests/settlement-hardcode.test.ts`):
- hardcoded 0; moved 32; removed 5; law 21; plumbing 9 (rows counted by status; new rows E17 to E21 included).

## Changes

- **Day 1 (rules '4').**
  - Law and Plumbing constants moved into `settlement-laws.ts`.
  - World- and resident-owned rules are tagged in place.
  - Prompts moved verbatim to `profiles/default.json`.
  - Seat ids and resource ids became open strings.
  - Rules '3' saves replay through the frozen `packages/sim/settlement-r3/`.

- **Stream C (rules, institutions, governance).**
  - Moved: O1, O7, A8, G1. A9 is transitional (explicit fields decide; legacy words only when the fields are absent). Ready on C's side, waiting on A/B wiring: O2, O4, O6 (A), G7 (B).
  - New Law / Plumbing rows in `settlement-laws.ts`: `seatCap` (G1, plumbing 12), `compileAttempts` (plumbing 2), `appliedLogCap` (plumbing 24), `teachingSpeedRange` (law 0.5..2), `ownershipFallback` (law text for O1/O2/O6 fallbacks), `legacyRoleWords` (transitional A8/A9 words, used only for terms without the explicit fields). Plumbing moved out of C's code: `termsLimits` (A4), `stockEpsilon`, `handoverPromiseCap`, `placeLayout` (place drawing only), `plannedRenderFamily` (E14, render placeholder until the ruling).
  - No-op rule changes (identical terms or text) are recorded as "reaffirmed", never "changed".
  - Compiled rules never change trust or relationships; a breach wakes the parties (no trust change).

- **Stream D (viewer, read routes, scenarios).** No inventory rows are D's, and none moved.
  - The viewer's read-only "Still hardcoded" panel reads this file on each request (GET `/settlement/laws`). The parser takes rows of five cells whose first cell is a row id, so keep that table shape.
  - Starter-scenario text no longer names an object ("a full granary" is now a value about hunger).
  - Viewer-only display constants, which decide no outcome: `elderAge` (60, villagers drawn stooped) and the existing `damageDrop` (0.25, diff marking) in `apps/viewer/play.ts`; the kind-variation ranges in `kindVariation`.

- **Stream G (beats, gates and checks).** No inventory rows are G's, and none moved.
  - `tests/settlement-hardcode.test.ts` is the live tracker for this file. It parses these tables (a row id in the first cell, the status's first word in the fourth), counts rows by status, and fails on any numeric, regex, keyword-matching or world-name literal in outcome code that is not under a `// HARDCODED <row>` tag for a row still marked **hardcoded**. It also checks that every export in `settlement-laws.ts` has a row id or is named here, says Law or Plumbing, and gives a reason.
  - `tests/settlement-prompts.test.ts` fails on any example object in the current profiles or in model-facing engine strings.
  - Thresholds in `packages/sim/settlement-beats.ts` (`beatSettings`) and in `tests/evals/settlement-gates.ts` (`gateThresholds`) only decide what gets flagged or measured. They never change an outcome, so they aren't inventory rows.
- **Stream B (agency, prompts, people).**
  - Removed: A1, A2, A3, A12. Moved to the residents: P4, P8. Law with a residents' first say: P7 (fallback name only).
  - Law or plumbing in a new form: A7 (no digit test), G2 (a yearly review for every adult), G5 (up to 3 rounds a season), P5 (halved when engaged), V1 (relevance ranking).
  - A9 stays transitional: the `heir` and `seat` fields decide, and Stream C's `legacyRoleWords` are read only for terms recorded without the fields.
  - New Law and Plumbing constants: `yearlyReview`, `yearlyReviewSeason`, `peopleReviewCap`, `shortfallWakeSeasons`, `repromptPerSeason` (G2, A2); `threadRoundsPerSeason` (G5); `autoCouple`, `inheritance`, `apprenticeLevel` (P4, P8); `relevanceWeights`, `memoryCaps`, `turnCaps`, `chanceResolution`, `conflictHouseholds` (V1, A4, P1/P2/P5, G7).
  - Budget (2h): envelopes are $4.25 an era, the reserve $2, the exempt pool $1, under the $25 hard stop.

- **Stream A (codex and economy).**
  - Moved to the world codex: E2, E3, E4, E5, E7, E8, E9, E10, E15, W1, W2, W3, W6, W8, V2 (and O3 to the residents). Removed: E13.
  - Kept as Law with a reason: E11 (deposit fallback), E16 (tier by variety), O5 (seeded rotation), W4/W5 (threshold, formula with per-kind vulnerability), A10 (bonus size only).
  - New rows: E17 (conservation and bounds), E18 (bodies and labor), E19 (stalled builds), E20 (run monitor), all Law; E21 (display and layout), Plumbing.
  - Still hardcoded: E1 (the six ids in `stockSchema`, offers and founder stocks; codex resources are open), E6 (moveHousehold's 2 food, Stream C), E12 (one-off stock effects). P3 moved once Stream B switched `housing()` to `shelterCapacity`.

- **Integration (wave 1).**
  - Moved: E1 (open resource ids in every schema, checked against the run's codex), E6 (movers' terms; Law fallback `moveFallbackResources`), E12 (trade needs a counterparty: another household on agreed `offer` / `want`, or outsiders a world event brought with their own wants and offers), A5 (render families are only a visual list), A9 (live turns always carry the role fields), P9 (teaching ruled by the world per skill, schools divide the time), W1 (hazard names open in ruling risks too). O2, O4, O6, O7 and G7 were wired by streams A and B and are marked accordingly.
  - New Law and Plumbing constants: `moveFallbackResources` (E6, Law fallback), `skillNameCap` (A4, Plumbing); `historyCap` now carries its V1 row and reason; `legacyRoleWords` is Plumbing for replaying terms written before the explicit fields.
  - Plumbing (pacing): a compiled rule's breach wakes its parties when it begins, not again each season while it continues.
  - Plumbing (state size): projects and the ruling cache keep a reference to a codex kind instead of a copy of its entry.
  - Shape bumps: `civil_resident_turn_v2` (the turn's why, partner, names, formation and the explicit terms, now with `want`), `civil_world_ruling_v3` (open resource and hazard ids), `civil_world_turn_v3` (events may bring traders); `settlementVersions` turn, ruling and worldTurn are '3'. Behavior profile `default` v3 (v2 archived as `default@2.json`).
  - Founding camps are founding conditions: the viewer and era summaries label them so and never count them as resident builds.
  - W8 wired end to end: POST `/settlement/terrain` makes the one world call, the viewer sends the result as `terrainSpec`, and run creation refuses a `terrainPrompt` without it.

