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
- **law (fallback)** (wave 2, H3): residents or the world decide, but code still holds a labelled day-0 default that fires when they are silent. The cell says what the default is. Each firing is counted in `settlement.fallbacks[row]` (`countFallback`) and the study reports the share of outcomes the default decided.
- **data**: starting conditions the person creating a run chooses (section 2j).

**How the tracker reads code (wave 2, M1).** `tests/settlement-hardcode.test.ts` scans every `packages/sim/settlement-*.ts` (not `settlement-r3/`), `packages/contracts/settlement.ts`, `packages/agency/provider.ts` and `packages/scenarios/settlement-scenarios.ts`.
- A tag covers one statement: its own line if it has code, else the next statement (up to a block's opening `{`).
- Contract strings are no longer exempt: a string a text-matching call receives is a keyword rule.
- Every branch (`if`, `while`, `switch`/`case`, a ternary, a filter/find/some/every predicate) over verbs, tiers, statuses, render families, seats or roles must be covered by a row (a tag, or an entry in `tests/evals/settlement-branch-allow.ts` naming the row) or be listed there as pure plumbing with a reason.
- Read-side files (beats, read routes, history) are listed and not counted.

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
| E6 | Starting stocks 8/6/2/3/2/1; a new household starts with 2 food | Scenario / world / residents' terms | law (fallback: when the movers' terms are silent, a per-head share of `moveFallbackResources` goes with them; reclassified in wave 2 from "moved", H3): founding stocks are the scenario's or the terrain's (founders' own win); a household that moves out takes what the movers' terms name (`offer`: some / most / all of one resource the old household holds, which needs the old household's voice), and starts with every codex resource at zero plus that, and no shelter; Law fallback only when the terms are silent: a per-head share of `moveFallbackResources` | `settlement-economy.ts` `foundEconomy`; `settlement-actions.ts` `moverTakings`, `moveHousehold`; `settlement-laws.ts` `moveFallbackResources` |
| E7 | Upkeep = 1 timber a year, paid automatically | World + residents | moved: per-kind `upkeep`, paid by the keeper's household (Stream C's terms), else the first owner | codex `KindEntry`; `settlement-economy.ts` `advanceSeason` |
| E8 | Wear = 1% + 0.4% × exposure per season | World | moved: per-kind `wear`; the exposure share is Law (`exposureWear`) | codex `KindEntry`; `settlement-laws.ts` `exposureWear` |
| E9 | Repair restores +60% / +30% | World | moved: per-kind `repair` (else the repair ruling's condition effect); partial outcomes are Law (`outcomeScale`, `partialRepair`) | codex `KindEntry`; `settlement-economy.ts` `finishProject` |
| E10 | Only field and store have effects; other yields ignored | World | moved: every standing place applies its kind's inputs, outputs, workers and holdings each season; damaged output is Law (`damagedOutput`) | `settlement-economy.ts` `advanceSeason` |
| E11 | A store holds food by default; surplus auto-deposited | World + residents | law (fallback): the kind says what it `holds`; owners keep `householdBufferSeasons` at home and store the rest in places they own until residents' terms say who deposits; counted in `settlement.fallbacks.E11` each time it moves stock (wave 2) | `settlement-laws.ts` `householdBufferSeasons`; `settlement-economy.ts` (tagged `LAW E11`) |
| E12 | Trade is a one-off ruling with no counterparty | Residents + world | moved: a trade needs a counterparty. With another household (people from it named in the terms, so its voice consents) the agreed `offer` and `want` (shares of what each side holds) are exchanged as agreed, with no world call. With outsiders, a world event must have brought them (`trade`: what they want and offer, how long they stay); the world rules the exchange and the validator lets it bring in only what they offer and give up only what they want. No counterparty: feedback, nothing happens | `settlement-actions.ts` `householdTrade`; `settlement-core.ts` `tradeCounterparty`, `outsidersHere`; `settlement-economy.ts` `applyEvent`, `finishProject`; `settlement-world.ts` `validateRuling` |
| E13 | A field defaults to yield = capacity / 2 | World | removed: output comes only from the kind entry | — |
| E14 | An unmatched build becomes a "workshop" | World | plumbing: the ruling names the kind (existing or new) and its render family; an unruled planned site shows a render-only placeholder family until then | `settlement-world.ts` `guessArchetype`; Stream C's `plannedRenderFamily` |
| E15 | Ruling cache keyed by keyword class | World (kind id) | moved: the ruling names a codex kind; the cache key is verb + normalized object text + the site's exposure class + the tier (repairs: the kind and its version; teaching: the skill), so the world's odds are reused only for the same kind of site; physical numbers come from the codex kind; explore, trade and other one-off stock effects are never cached; each build still rolls with its own locally adjusted odds (skills, a repaired place's condition) | `settlement-world.ts` `rulingKey`, `normalizeObject`; `settlement-economy.ts` `resolveRulings` |
| E16 | Tech tier = standing places / 4, capped at 3 | **Law** (to be redefined by variety) | law: tier = (distinct render families standing − 1 + distinct skills at level 3+) / 4, capped at 3 | `settlement-laws.ts` `techTierOf`, `techTierVariety`, `techSkillLevel`, `techTierMax` |
| E17 | (new) Conservation and bounds for world-written kinds | **Law** | law: outputs need inputs or workers; made resources need inputs; only land resources regrow; output per season ≤ inputs + workers × `outputMultiple[tier]` × wild food per worker; capacity ≤ `capacityCap[tier]`; one-off gains bounded; effects physical only; a ruling rejected by the validator, or failed or refused by the provider (M5, wave 2), `rejectionsToStall` times stalls its project with a site line and a wake ("the world could not rule on it"), and is never re-requested | `settlement-laws.ts` `kindBounds`, `rejectionsToStall`, `namesSocialThing`; `settlement-world.ts` `validateKind`, `validateRuling`; `settlement-economy.ts` `rejectRuling` |
| E18 | (new) Bodies and labor | **Law** (labour: residents, wave 2) | law (fallback for labour, H2): each household's hands go where its own `labour` plan says (targets: land resources it gathers, workplaces it owns or keeps; some / most / all of the hands still free, in order; hands it leaves free rest). Wave 3: a workplace is a standing place whose kind needs workers and makes something; an entry naming anything else (a store, a shelter, a made resource, an unknown id) is told to the household's voice once as a plain fact, and its hands go to the default (counted); each target shows what one worker there yields this season, and the household sees its food for the coming season. Wave 4: every land resource is a target wherever it grows (gathering reaches every zone), each target shows the hands the plan puts on it, and the food facts (held, gathered and made under the plan or the default, eaten, spoiled, left at the season's end, short by) come right after the household's stocks. With no usable plan, the labelled day-0 default: the places it runs get the workers their kind needs, every other hand gathers food; no gather-ahead cap; counted per household-season in `settlement.fallbacks.E18`. Bodies: one `food` per person per season; worker share by age. Water and sickness are not computed, so they are not surfaced as shortfalls | `settlement-laws.ts` `foodResource`, `foodShortfall`, `foodPerPerson`, `workerShare`, `labourDefault`; `settlement-economy.ts` `allocateLabour`, `labourProblem`, `isWorkplace`, `noticeLabour`; `settlement-needs.ts` `labourOptions`, `foodBalance` |
| E19 | (new) Stalled builds | **Law** | law: a stalled build records its reason on the site, wakes the sponsor, resumes when its household rules a new build of the same kind, and is abandoned after 2 untouched years | `settlement-laws.ts` `stallAbandonYears`; `settlement-economy.ts` `startProject`, `applyRuling`, `abandonStale` |
| E20 | (new) Run monitor | **Law** | law: yearly food per person and resource per person against sane bounds; a breach held 2 years asks the next world turn for a correction (versioned in `codexRevisions`); shortfall severities | `settlement-laws.ts` `monitorBounds`, `shortfallSeverity`; `settlement-economy.ts` `monitor`, `applyCorrections` |
| E21 | (new) Economy display and layout | **Plumbing** | plumbing: percentages, rounding, float tolerance, object-text cap for the cache, founding-camp layout, the year's last season | `settlement-laws.ts` `percentScale`, `percent`, `floorHundredths`, `tolerance`, `objectTextCap`, `campRing`, `lastSeason` |
| E22 | (new, wave 2) Treadmill monitor | **Law** | law: once a year (autumn) the monitor looks back `treadmillBounds.years` (2) years; if one verb on one kind (by the world's kind, else the object text) is more than 30% of physical initiatives (at least 6), or one resource blocks more than 50% of stalled builds (at least 4), it asks the next world turn for a physics correction (regrowth, gathering, upkeep, wear), with trigger `treadmill`, the kinds and the resources; versioned in `codexRevisions`, recorded in the scene input, asked once per metric per window; it never tells residents what to do | `settlement-laws.ts` `treadmillBounds`; `settlement-economy.ts` `treadmillFindings`, `treadmill`, `applyCorrections` |
| E23 | (new, wave 2) Founding conditions | World (law fallback) | law (fallback): a live run on a preset is founded by one world call at creation (`world_terrain` shape, profile `foundingInstructions`, view `foundingView`: the preset's description and layout, none of its numbers); the world writes land resources, regrowth, gathering, the founding camp kind and starting stocks, validated (`validateTerrain`) and recorded as `setup.terrainSpec`. When the world wrote none (scripted runs, a failed or invalid answer), the preset's numbers apply, counted once in `settlement.fallbacks.E23`. Whoever writes them, the camps' yearly upkeep of a resource may take at most 1/`foundingUpkeepCover` of its yearly regrowth, and the founding camp must relieve shelter | `settlement-laws.ts` `foundingUpkeepCover`; `settlement-terrain.ts` `terrains`, `foundingView`, `foundingFromWorld`, `upkeepProblems`; `apps/server/settlement.ts` `found` |
| E24 | (new, wave 2) Ruling cache key | **Plumbing** | plumbing: a ruling is reused by verb + normalized object + site exposure class + tier (repairs by kind and kind version, teaching by skill); only the kind's physical numbers come from the codex; odds are the world's per kind of site and are adjusted locally per build (W-A, M4) | `settlement-world.ts` `rulingKey`, `cachedVerbs` |
| E25 | (new, wave 2) Project and place lifecycle | **Plumbing** | plumbing: projects go awaiting_ruling → building → succeeded / partial / failed (or stalled, abandoned); places go planned → in_use ↔ damaged → abandoned; only standing places (in use or damaged) act | `settlement-economy.ts`, `settlement-actions.ts`, `settlement-compiler.ts`, `settlement-needs.ts` (branches listed by the tracker) |
| E26 | (new, wave 3) Founding survivability | **Law** | law: the land the founders arrive on is survivable with effort. A world-written founding must let the founding population (its people and E18 worker shares) feed itself for a year under the day-0 labour default (every worker gathers food from spring): the year's gathering (seasonal yields, zone pools and regrowth) at least `foundingSurvival.margin` (1.25) times what is eaten, and no season short after the starting stocks and spoilage. A founding that fails is refused with the reasons and re-asked once (`retries`), then the preset's numbers apply (the counted E23 fallback). It decides nothing anyone builds | `settlement-laws.ts` `foundingSurvival`; `settlement-terrain.ts` `survivalProblems`, `foundingPopulation`, `foundingView`, `foundingFromWorld`; `apps/server/settlement.ts` `found` |
| E27 | (new, wave 3) Skilled hands | **Law** (size; which skills count is the world's) | law: a running place's output rises by `skillOutput.perLevel` (0.1) for each level above 1 of the best skill its kind names (the world's `skills`) among the household that runs it, at most `skillOutput.cap` (0.3); teaching a skill is how residents raise it | `settlement-laws.ts` `skillOutput`; `settlement-economy.ts` `skillFactor`, `outputFactor`; `settlement-world.ts` `bestSkill` |
| E28 | (new, wave 3) Corrections address the breach | **Law** | law: the world's correction for a monitor request may change only the resources the request concerns (food per person: food; X per person: X; a treadmill: the resources it names) or kinds that make, take, cost or keep them up (or that it names), and must change a number; any other correction, or one with no request, is declined with the reason. The correction view carries facts about those resources (zone pools, regrowth, yield per worker, hands gathering, kinds that make or take them). Only breaches of the requested metric are marked corrected, each with the revisions that addressed it (`changed`) | `settlement-laws.ts` `correctionFields`; `settlement-economy.ts` `correctionResources`, `correctionProblem`, `applyCorrections`, `markCorrected`; `settlement-views.ts` `worldTurnView` |
| E29 | (new, wave 4) World rulings are repairable | **Law** (repair count; plumbing: version switch, stall-line cap) | law: the world-ruling provider shape (`civil_world_ruling_v4`) offers only the physical effect kinds the validator accepts (an enum) and describes targets, holdings, shelter capacity and costs as the validator reads them; a stock effect may name the sponsor's household (stock always goes there). A ruling the validator rejects is re-asked `rulingRepairs` (1) time in the next season scene with its exact problems and the rejected answer in the ruling view (`rejected`), counted in `settlement.counters.rulingRepairs`, before the rejection counts toward E17's stall; the stall reason and site line then name the problems (cut at `stallReasonCap`). A planned site abandoned before any work started (infeasible, folded into another site, stalled and left) is marked `neverStood`. Runs from profile v6 (`wave4ProfileVersion`) on | `settlement-laws.ts` `rulingRepairs`, `stallReasonCap`, `wave4ProfileVersion`; `contracts/settlement.ts` `worldRulingProviderSchema`, `effectProviderSchema`; `settlement-world.ts` `validateRuling`, `wave4Rulings`; `settlement-economy.ts` `rejectRuling`, `resolveRulings`, `applyRuling`, `abandonStale`; `settlement-views.ts` `rulingView` |
| E30 | (new, wave 5) Projects, places and histories agree | **Plumbing** | plumbing: an open project closes (status `abandoned`, a "Closed with the site" line) once its site is abandoned for any reason: a stalled one always (stalled work never resumes on an abandoned site), one still awaiting its ruling when the site never stood (a repair awaiting its ruling on a ruin stays open). A stall is told on the site it concerns, not only on planned sites ("Repair stalled: waiting on stone"); stalled work given up after E19's years on a standing place or a ruin leaves the place as it is, with a line, and makes no "abandoned site" moment; a site abandoned by E19 closes its other open projects at once, so it makes one moment. A repair that restores a ruin (a place that stood) brings it back into use (damaged below `wornBelowCondition`), with a "Restored from ruin" line. Only a site's own build abandons a planned site when ruled infeasible; any other infeasible project leaves a line. A repair must name a place that has stood (term check). Runs from profile v7 (`wave5ProfileVersion`) on | `settlement-laws.ts` `wave5ProfileVersion`; `settlement-world.ts` `wave5Consistency`; `settlement-economy.ts` `closesWithSite`, `closeOnSite`, `closeOrphanedProjects`, `stallText`, `linesStall`, `startProject`, `rejectRuling`, `applyRuling`, `finishProject`, `abandonStale`; `settlement-threads.ts` `cleanTerms` |
| E31 | (new, wave 5) Subsistence first | **Law** | law: before a household's labour plan (or E18's day-0 default) places its hands, enough of them go to its best food target (wild food in the first zone it gathers where food grows, or a food-making place it runs, whichever one worker makes more food at this season) to cover what its members eat over the next `subsistenceSeasons` (1) season, less the food it holds; the plan then places the remaining hands. It applies only when the plan alone would put fewer hands there, and is counted in `settlement.fallbacks.E31` when it does. People feed their children before hauling reeds; every hand beyond that is the residents' to place. The household sees it as a fact (`handsToFoodFirst`). Shortfalls in the household view are one line per kind with counts (stalled projects by reason, places short of inputs, worn places), food first when short, then by severity; facts only. Runs from profile v7 (`wave5ProfileVersion`) on | `settlement-laws.ts` `subsistenceSeasons`; `settlement-economy.ts` `allocateLabour`, `subsistenceReserve`, `allocateLabourV5`, `advanceSeason`; `settlement-views.ts` `residentView`; `settlement-needs.ts` `householdShortfalls`, `aggregated` |

## 2b. Ownership, upkeep and access

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| O1 | Owners = every builder's household | Residents (law fallback: sponsor's household) | law (fallback: silent build terms make the sponsor's household the owner, so household private property is the day-0 regime; reclassified in wave 2 from "moved", H3): the build terms' `owners` field; Law fallback (sponsor's household) when silent | `settlement-actions.ts` `ownershipFromTerms` (used by `execute` for a planned build); `settlement-laws.ts` `ownershipFallback` |
| O2 | Maintainer = the non-sponsor household; keeper = its builder | Residents | law (fallback: silent terms make the sponsor the keeper; reclassified in wave 2 from "moved", H3): the terms' `keeper` field (Law fallback: the sponsor); `finishProject` uses `ownershipFromTerms` | `settlement-actions.ts` `ownershipFromTerms`; `settlement-economy.ts` `finishProject` |
| O3 | Upkeep shortfall becomes a broken promise, −1 trust | Residents | moved: an upkeep shortfall writes a `lapsed` line and wakes the keeper and owners (kind `upkeep`); no trust change, no automatic broken promise | `settlement-economy.ts` `advanceSeason` |
| O4 | Owners may withdraw without limit | Residents | law (fallback: owners a compiled rule does not name keep full access; reclassified in wave 2 from "moved", H3): compiled access effects may limit owners too (Law fallback: owners not named keep full access); withdrawals go through `ruleAllows` | `settlement-compiler.ts` `ruleAllows`; `settlement-economy.ts` `canAccess` |
| O5 | Shortage withdrawals in household order | **Law** (seeded rotation) | law | `settlement-laws.ts` `seededRotation`; `settlement-economy.ts` `advanceSeason` (tagged `LAW O5`) |
| O6 | Field output split evenly among owners | Residents | law (fallback: silent terms split output evenly among owner households; reclassified in wave 2 from "moved", H3): the terms' `shares` (Law fallback: even split), stored on the place at finish and used to divide output | `settlement-actions.ts` `ownershipFromTerms`; `settlement-economy.ts` `finishProject`, `advanceSeason` |
| O7 | Rules can only say "X may take some/most/all of one store" | Residents + compiler | moved: plain-language rules, customs, agreements and institutions compile (one `rule_compile` world call) to who / what / how much / when / breach plus effects limited to stock moves, seats, access and teaching speed; in force only after every party accepts; enforced each season (`applyCompiledRules`); a breach wakes the parties when it begins (plumbing: a continuing breach is logged without waking them again) | `settlement-compiler.ts`; `contracts` Stream C section; `settlement.ts` `runSettlement`; `settlement-economy.ts` `advanceSeason` |

## 2c. What residents can say and do

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| A1 | Prompt example "build a raised grain store" | Removed | removed: profile `default` v2 describes the form of an action only, with no example objects (v1 archived verbatim as `default@1.json` for old runs) | `packages/scenarios/profiles/default.json` `residentInstructions`; `tests/settlement-agency.test.ts` scans every current profile |
| A2 | Too-small feedback lists verbs | Removed | removed: there is no engine-side too-small verdict and no engine re-ask (wave 2, M2); the world judges the five-year test in its ruling (an infeasible ruling with its reason wakes the sponsor), and the resident view always carries the household's own state (stocks, shelter, shortfalls, labour plan and targets) | `settlement-threads.ts` (no `tooSmallFeedback`); `settlement-views.ts` `residentView` `household` |
| A3 | Prompt says "four decision-making seats" | Written from the live seat count | removed: the profile says `{seats}`, filled from live state at call time | `settlement-profiles.ts` `residentInstructionsFor`, `seatPhrase`; `settlement-engine.ts` `instructions` |
| A4 | 19 fixed verbs | **Plumbing** | plumbing: the list is fixed; its order in each resident view is shuffled per call by the run seed and the call id (wave 2, M3), so no verb leads by construction (the provider JSON schema enum keeps the contract order) | `contracts/settlement.ts` `verbs`; `settlement-profiles.ts` `verbOrder`; `settlement-views.ts` `residentView` `verbs` |
| A5 | 10 fixed archetypes | World (the 10 stay as render families) | moved: kinds are open codex entries the world writes; the 10 stay only as the render-family list the viewer can draw (each kind names one). E16 counts distinct families as Law; nothing else decides by family | `contracts/settlement.ts` `archetypes` / `renderFamilies`; codex `KindEntry.renderFamily` |
| A6 | some / most / all | **Law** | law: a share is a fraction of a stock (offers, labour plans). L3 (wave 2): an offer no longer scales a build's capacity (`capacityFactor` removed) | `settlement-laws.ts` `shareFraction` (from contracts) |
| A7 | Too-small regex (errand words or any digit) | **Law** pre-filter, minus the digit test | removed (wave 2, M2): no errand-word regex; whether an action is too small is the world's ruling, with a reason, or nobody's | `settlement-laws.ts` (`tooSmallPattern`, `tooSmallExemptVerbs`, `repromptPerSeason` deleted); `settlement-threads.ts` |
| A8 | Keeper found by keeping words | Residents | moved: the terms' `keeper` field; the keeping words remain only for terms that predate the field (transitional, in the laws file) | `settlement-actions.ts` `execute`; `settlement-laws.ts` `legacyRoleWords` |
| A9 | Heir, successor and seat by regex; `/seat-[1-4]/` | Residents | moved: the terms' `heir` and `seat` fields decide in `seatRole`, `seatClaim` and `initialTier`; a live turn always carries them (the provider schema fills absent fields with null), so rules '4' never reads role words. `legacyRoleWords` (Plumbing) are read only for scripted terms written before the fields; rules '3' saves use the frozen engine | `settlement-actions.ts` `seatRole`; `settlement-threads.ts` `seatClaim`, `initialTier`; `settlement-laws.ts` `legacyRoleWords` |
| A10 | Skill relevance regex; +4 per level, capped at 12 | World (which skills) + **Law** (bonus size) | law (the regex is gone: each kind's `skills` names what counts) | `settlement-world.ts` `skillBonus`; `settlement-laws.ts` `skillBonusPerLevel`, `skillBonusCap` |
| A11 | Offer bonus +0 / +2 / +4 | Removed | removed (wave 2, L3): the size of an offer no longer moves the odds | — |
| A12 | Standing stance consents for residents under thrift | Removed | removed: no stance is recorded and nothing accepts on anyone's behalf; under thrift the governor may only defer a round (the `standingAccepts` stub and its import are gone) | `settlement-threads.ts` |
| A13 | Customs deduplicated by exact text | **Plumbing** | plumbing (kept; the same text again is now recorded as reaffirmed, not as a revision) | `settlement-actions.ts` `execute` |
| A14 | Every resident reasons at the same (low) effort | **Plumbing** (per-person variety) | plumbing (wave 2, L4): each resident's reasoning effort is drawn once by the run seed and their id from the profile's `residentVariety.efforts` (data; v4: low or medium; v5, wave 3: low only, since live medium-effort calls took 3-4 times as long, p50 10 s against 3 s, and made all 33 incomplete or timed-out resident calls) and recorded on the person (`agency.style`); runs whose profile has none stay at low | `settlement-people.ts` `residentEffort`, `varietyOf`; `settlement-threads.ts` `runRound`; `packages/agency/provider.ts` `effortMax`; `apps/server/settlement.ts` |
| A15 | (new, wave 3) A near-duplicate agreement or custom reaffirms the one in force | **Plumbing** | plumbing: a `form_agreement` or `found_custom` whose parties are the same households as an agreement or custom in force, with at least `reaffirmSimilarity` (0.6) of their content words in common (Jaccard), is recorded as reaffirming that rule (its parties joined, feedback naming it) instead of opening a thread for a new one; runs recorded from profile v5 (`wave3ProfileVersion`) on | `settlement-laws.ts` `reaffirmSimilarity`, `wave3ProfileVersion`; `settlement-threads.ts` `nearDuplicateRule`, `applyInitiative` |

## 2d. Governance and who gets to act

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| G1 | Exactly 4 seats | Residents (cap 12, plumbing) | moved: four at founding; residents add seats by a `take_role` with a new `seat` id agreed under the constitution's `seats` scope (K5; a household with no voice petitions under K6), or by a compiled governance rule (`seat_grant` / `seat_hold` / `seat_remove`) decided the same way; Plumbing cap 12 | `settlement-laws.ts` `seatCap`; `settlement-actions.ts` `seatRole`; `settlement-compiler.ts` `applySeat`, `validateCompile`; founder fork no longer parses the seat id (`apps/server/settlement.ts` `fork`) |
| G2 | Only seat holders take initiatives | **Law**: every adult gets a yearly initiative | law (new form): every adult gets a yearly review (from year 1, due in the first season, folded into any call that year, else a standalone call on the people line, capped at 600 a century); a seat holder initiates in any turn, anyone else once a year; any wake addressed to a person makes them callable | `settlement-threads.ts` `callable`, `reviewOwed`, `mayInitiate`, `businessItems`, `governBusiness`; `settlement-laws.ts` `yearlyReview`, `yearlyReviewSeason`, `peopleReviewCap`, `voicesCap`, `exemptCap`, `shortfallWakeSeasons` |
| G3 | Succession default: oldest adult of the household | **Law** fallback | law (fallback, counted): only while the constitution's `succession` is `hereditary` (day 0): the named heir, else the succession rule (engine default: the oldest adult of the household). Residents may make it `election`, `appointed` or `vacant` by constitutional change (2i); each succession counts G3, fired when the engine default picked the successor | `settlement-laws.ts` `successionDefaultText`, `dayZeroConstitution`; `settlement-people.ts` `successorFor`; `settlement-actions.ts` `succeed` (count) |
| G4 | Thread tiers chosen by fixed rules | **Plumbing** | plumbing | `settlement-threads.ts` `initialTier`; `settlement-laws.ts` `tierRank` |
| G5 | Round caps 1/3/5; 1 round per season; 4 reopens per era | **Plumbing** (up to 3 rounds a season for consequential and contested) | plumbing: routine threads 1 round a season, consequential and contested up to 3; at most 4 rounds a season (wave 2, wall clock: down from 6, so a season is one business round plus three thread rounds; the rest rides with the next season's first round) | `settlement-laws.ts` `roundCaps`, `reopenLimitPerEra`, `maxRoundsPerSeason`, `thriftConsequentialRounds`, `threadRoundsPerSeason`; `settlement-threads.ts` `threadDue` (`Thread.seasonRounds`) |
| G6 | Trust +1 / −1, ±5 clamp | **Law** | law | `settlement-laws.ts` `trustStep`, `trustLimit` |
| G7 | Claim conflicts pick the first claimant in seat order | **Law** (seeded order) | law: `claimOrder` (seeded by run seed and zone) orders competing claimants in `detectConflicts` | `settlement-actions.ts` `claimOrder`; `settlement-threads.ts` `detectConflicts` |
| G9 | (new, wave 2) Thread lifecycle | **Plumbing** | plumbing: threads go open → agreed / refused / parked (reopened by their conditions); only open threads take turns; an agreed thread executes its terms and becomes a promise; rule compiles go pending → shown → accepted / superseded | `settlement-threads.ts`, `settlement-compiler.ts`, `settlement-economy.ts` (reopen) |
| G10 | (new, wave 2) Seat bookkeeping | **Plumbing** | plumbing: a seat has at most one holder and a person at most one seat; seat ids are `seat-N`, sorted by number; vacant seats; the cap of 12 (G1). Who gets a seat is the constitution's (2i) | `settlement-actions.ts` `seatRole`; `settlement-compiler.ts` `applySeat`; `settlement-core.ts` `seatOrder` |

## 2e. People and generations

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| P1 | Mortality by age, × hunger, × 1.5 alone | **Law** base | law | `settlement-laws.ts` `mortality`, `carerMaxAge`, `causeAges` |
| P2 | Birth chance 25%, × hunger, × 0.35 crowded | **Law** base | law | `settlement-laws.ts` `birthChance` |
| P3 | Housing = 5 free camp places + dwellings at 2 to 8 | World | moved: shelter is the capacity of standing places whose codex kind relieves `shelter` (half when damaged); each household's founding camp is such a kind and wears without upkeep; crowding is a physical shortfall and feeds the P1/P2 modifiers | `settlement-economy.ts` `shelterCapacity`; `settlement-people.ts` `housing`; `settlement-needs.ts` `demographyFor` |
| P4 | Couples formed automatically | Residents | law (fallback: adults who chose nobody are auto-coupled, and the partner without a seat moves to the seat holder; reclassified in wave 2 from "moved", H3): a household forms when two people both ask (`partner` in the turn); the auto-couple is a Law fallback only for adults who chose nobody. Counted per birth (`countFallback` P4: fired when the parents are the auto-couple) | `settlement-people.ts` `askPartner`, `couple`, `yearEnd`; `settlement-laws.ts` `autoCouple` |
| P5 | Leaving 10% / 20% for seatless adults 16 to 40 | **Law** base | law (halved for someone with a role or an initiative this year) | `settlement-laws.ts` `departure` (`engagedFactor`) |
| P6 | Coming of age 16, 25-year eras, 4 seasons | **Plumbing** | plumbing | `contracts/settlement.ts`, re-exported by `settlement-laws.ts` |
| P7 | Names from 24 syllables; "Newcomer N" | Residents / world | law (fallback name only): parents name the child on the birth wake (`names` in the turn) within `namingWindowYears`; newcomers are Stream A's. Counted (`countFallback` P7: not fired when a parent names the child, fired when the window passes unnamed) | `settlement-people.ts` `nameChildren`, `syllables`, `yearEnd`; `settlement-laws.ts` `namingWindowYears`; `settlement-economy.ts` `applyEvent` |
| P8 | Newborns are blank | Residents (inherit with provenance) | law (fallback: a youth whose formation call is silent gets seeded draws from the parents and a teacher; reclassified in wave 2 from "moved", H3): at coming of age the youth's own call forms values, temperament and traits, citing parents or teachers (`formation`); Law fallback draws from the parents (and a teacher) with provenance in `influences`; household skills pass by apprenticeship at level 1. Counted per formation (`countFallback` P8) | `settlement-people.ts` `formPerson`, `shapersOf`; `settlement-laws.ts` `inheritance`, `apprenticeLevel` |
| P9 | Teaching: teacher's level − 1, instantly | World | moved: teaching is a project the world rules on once per skill (the ruling is cached per skill): how many seasons it takes and, in a `skill` effect, the level a learner reaches (a partial outcome reaches part of it); Law: never above the teacher's level; a compiled teaching-speed rule (a school) divides the seasons | `settlement-actions.ts` `execute`; `settlement-economy.ts` `startProject`, `finishProject`; `settlement-world.ts` `rulingKey`, `skillOf`; `settlement-compiler.ts` `teachingFactor` |

## 2f. World events

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| W1 | 8 event kinds; "most turns should be quiet" | World | moved: event kinds and hazard names are open strings with their own `reach`, `damage`, `effects`, `arrivals` and `trade`; ruling risks name any hazard; the quiet line is dropped (profile `default` v2 and later) | `contracts/settlement.ts` `eventSchema`; `settlement-economy.ts` `applyEvent` |
| W2 | Blight, drought, flood, rich seam, trader effects | World (within severity caps) | moved: effects come in the event; Law `severityCaps` bounds them | `settlement-economy.ts` `applyEvent`; `settlement-laws.ts` `severityCaps` |
| W3 | Flood takes household food; flood at home cuts forage ×0.7 | World | moved: an event's `resource` and `modifier` effects (by zone and resource) | `settlement-economy.ts` `applyEvent`, `factorFor` |
| W4 | Damage −(0.2 + 0.15 × severity); below 0.3 destroyed; holdings halved | World (size) + **Law** (threshold) | law: the event's `damage` × the kind's `vulnerability` (capped by severity); holdings lose the same fraction; the destroy threshold stays Law | `settlement-economy.ts` `applyEvent`; `settlement-laws.ts` `destroyBelowCondition`, `severityCaps` |
| W5 | Damage chance formula | **Law** (+ per-kind vulnerability from the world) | law: reach (`exposed` / `all` / `none`) from the event, vulnerability from the kind | `settlement-laws.ts` `damageChance` |
| W6 | Newcomers 2 + severity, aged 20/25/30, 4 food, least exposed zone, no seat | World + residents | moved: the world names the newcomers (name, age, skills), up to a severity cap; they arrive with nothing, no shelter and no zone (L2, wave 2: the world never places them); every seat holder is woken (`arrival`) with a neutral line, and residents decide where they settle and whether they get a voice | `settlement-economy.ts` `applyEvent` |
| W7 | Event budgets 5 / 12 / 25 a century; 1 a turn (2 harsh) | **Plumbing** | plumbing | `settlement-laws.ts` `eventBudget`, `eventsPerTurn` (`eventBudgets` in contracts) |
| W8 | Three hand-made terrains | World (presets stay) | moved: presets are data in the codex shape (`TerrainSpec`); a world-described terrain is written by one `world_terrain` call before the run (POST `/settlement/terrain`, instructions from the profile's `terrainInstructions`), validated, and recorded in `setup.terrainSpec`, so replay never calls; a prompt without its written terrain is refused | `settlement-terrain.ts`; `apps/server/settlement.ts` `describeTerrain` |

## 2g. What residents see

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| V1 | Views keep the last 24 places, 16 rules, first 16 households | **Plumbing**, re-ranked by relevance | plumbing: places and rules ranked by relevance (owned, inherited, kept, used, nearby; ties oldest first), households by own then seated; memory sizes in one place; a place keeps its last 60 history lines in state (`historyCap`; the journal keeps them all). Wave 2 (H4): the resident view shows only the kinds the person can see (`visibleKinds`, own household's first, capped at `viewCaps.kinds`), never the codex digest, and the labour targets (`labourOptions`, ids and names only); every list length in the view is a `viewCaps` entry | `settlement-laws.ts` `viewCaps`, `relevanceWeights`, `memoryCaps`, `turnCaps`, `historyCap`; `settlement-views.ts` `residentView` (`ranked`); `settlement-needs.ts` `visibleKinds`, `labourOptions` |
| V2 | The ruling view lists no kinds or economy | World (show the codex) | moved: ruling and world-turn views carry every resource, the most relevant `worldViewKinds` (32) kinds with their numbers (ranked by `kindRank`: named by the request, near or owned by those concerned, a shared word with the object, how many stand) and the ids of the rest, the terrain baseline, tier bounds, the monitor and any correction request; residents see `visibleKinds` only | `settlement-views.ts` `rulingView`, `worldTurnView`; `settlement-needs.ts` `codexForWorld`, `rankKinds`, `visibleKinds`; `settlement-laws.ts` `worldViewKinds`, `kindRank` |

## 2h. Budget and pacing

Plumbing on purpose. Envelopes, the governor, the reserve, the hard stop and the consequential cap per season live in
`packages/sim/settlement-budget.ts`. The review cadence, world-turn cadence and batch size are in `settlement-laws.ts`
(`reviewEvery`, `worldTurnEveryYears`, `maxBatchSeasons`). The 40 KB view cap is in `packages/agency/provider.ts`.

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| B1 | (new, wave 2) Budget, pacing and transport | **Plumbing** | plumbing: era envelopes, reserve, exempt pool, the per-season allowance and rationing classes, which pool pays for a turn, request and output sizes per call shape (including the 40 KB view cap), model prices, the scene limit | `settlement-budget.ts`; `settlement-threads.ts` (business classes, pools); `settlement-people.ts` (exempt turns); `packages/agency/provider.ts`; `contracts/settlement.ts` `settlementSceneLimit` |
| B2 | (new, wave 3) Transient provider retries | **Plumbing** | plumbing: a call whose connection dropped or timed out is retried up to `transientRetries` times, pausing the run meanwhile, before its turn is recorded as lost | `settlement-laws.ts` `transientRetries`; `apps/server/settlement.ts` |

## 2i. The constitution (H1, wave 2; Stream C)

The decision procedure itself is the residents' `settlement.constitution`. It changes only by a compiled rule of kind
`constitution` (any rule, custom, agreement or `other` act whose text the compiler reads as a change of procedure) that
passes under the current constitution's own `constitution` scope. Every field below starts as a labelled day-0 default
(`Constitution.defaults`), which is today's (rules-3) procedure. Each thread decision counts its fields with
`countFallback` (fired while the field is still a default). Changes may set who initiates, consent per scope (deciders:
parties / seats / households / adults / a group; threshold: all / majority / share / an office), who speaks for a
household, groups (councils), offices (a chief), petitions and succession. They can never touch trust or anyone's choices.

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| K1 | (new, wave 2) Who may take an initiative | Residents (constitution) | law (fallback: every adult; residents may restrict it to seat holders or a group, or open it to everyone) | `settlement-laws.ts` `dayZeroConstitution`; `settlement-core.ts` `canInitiate` (W-B's `mayInitiate` ANDs it) |
| K2 | (new, wave 2) A non-voice's initiative needs their household voice (the household-head veto) | Residents (constitution) | law (fallback: on; `initiate.householdConsent` turns it off) | `settlement-core.ts` `mustConsent`, `countDecision` |
| K3 | (new, wave 2) Consent for household, shared and rule decisions; unanimity; any decline refuses a routine thread | Residents (constitution) | law (fallback: every affected voice must accept; residents may set seats, households, all adults or a group as deciders, and all / majority / share / an office as threshold); majority = more than `majorityShare` of the deciders | `settlement-core.ts` `scopeOf`, `affectedVoices`, `decidersOf`, `votersOf`, `decides`, `declineStops`; `settlement-threads.ts` `consenting`, `resolveThread`, `callable`; `settlement-laws.ts` `majorityShare` |
| K4 | (new, wave 2) Who speaks for a household | Residents (constitution) | law (fallback: its seat holder, so a household without a seat has no voice; residents may choose the eldest adult, or every adult for themselves) | `settlement-core.ts` `voiceFor`, `householdVoice`, `voiceOf`, `order` |
| K5 | (new, wave 2) Who decides seats: creating, removing, filling, succession rules | Residents (constitution) | law (fallback: every seat holder) | `settlement-core.ts` `scopeOf`; `settlement-actions.ts` `seatRole`; `settlement-compiler.ts` `validateCompile` |
| K6 | (new, wave 2) A household with no voice may petition for one | Residents (constitution) | law (fallback: on, granted by a majority of seat holders, so one holder cannot lock arrivals out) | `settlement-laws.ts` `dayZeroConstitution`; `settlement-core.ts` `scopeOf` (`petition`); `settlement-actions.ts` `seatRole` |
| K7 | (new, wave 2) How the constitution itself changes | Residents (constitution) | law (fallback: every seat holder; the scope can itself be changed under its own procedure) | `settlement-compiler.ts` `validateCompile`, `checkConstitution`, `amendConstitution`, `confirmCompiled` |
| K8 | (new, wave 2) `other` went to the world for a physical ruling (M4) | Residents + compiler | plumbing (routing): `other` is not a physical verb; it opens a thread with the parties it names and, once agreed, is recorded as an agreement the compiler reads (stock, seat, access, teaching or constitutional effects only) | `contracts/settlement.ts` `physicalVerbs`, `ruleVerbs`; `settlement-actions.ts` `execute` |

## 2j. Founding data

Starting conditions, not engine rules. They decide who arrives and with what, never what happens next.

| # | Rule | Owner next | Status | Where now |
| --- | --- | --- | --- | --- |
| S1 | (new, wave 2) Default founders | Scenario / residents | law (fallback: when a setup names no founders, the four default founders, their values, skills and households apply; L1 found them centred on food) | `settlement.ts` `defaultFounders` (W-B) |
| S2 | (new, wave 2) Starter scenarios | The person creating a run | data: founders, stocks and starting relationships the person picks in the viewer (the divided-founders scenario seeds negative relationships, so its early conflict is a starting condition: read its politics gate with that in mind) | `packages/scenarios/settlement-scenarios.ts` |


## Counts

At the day-1 change (rules `'4'`), by primary owner:
- 25 to the world, 13 to the residents and 4 removed or rewritten. All 42 were still hardcoded.
- 13 Law and 7 Plumbing. These are kept on purpose.

After wave 1 and its integration (the live tally is printed by `tests/settlement-hardcode.test.ts`):
- hardcoded 0; moved 32; removed 5; law 21; plumbing 9 (rows counted by status; new rows E17 to E21 included).

The wave-1 count of "0 hardcoded, 21 law" was not honest. Seven "moved" rows still held a default that fired whenever agents were silent, and the tracker could not see decisions made by code structure: the decision procedure, labour allocation and the default ownership regime.

After wave 2 (the tracker now reads branches as well as literals; the live tally is printed by `tests/settlement-hardcode.test.ts`):
- **Rows:** hardcoded 0; moved 25; removed 7; law 16; law (fallback) 20; plumbing 16; data 1.
- The 20 fallbacks are E6, E11, E18, E23, O1, O2, O4, O6, G3, P4, P7, P8, S1 and K1 to K7. Each is a labelled day-0 default that residents or the world can override, and each counts how often it fires.
- **Structural branches** over verbs, tiers, statuses, render families, seats and roles in outcome code: 220. Of these, 209 are covered by an inventory row, 11 are listed as pure plumbing with a reason, and none are uncovered. Read-side files hold another 26, which aren't counted.
- **By row:** A4 (verb dispatch) 59, G9 (thread lifecycle) 25, E25 (project and place lifecycle) 21, G10 (seat bookkeeping) 17, B1 (pacing) 10, K1 to K8 (constitution) 18, and the rest spread across G2 to G7, E17 to E24, W4, W5, V1, P4, P5 and A10.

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


- **W-C (constitution, wave 2).**
  - New table 2i: K1 to K7 are law (fallback). Each is a field of `settlement.constitution` that residents change by a compiled `constitution` rule, which passes under the constitution's own K7 scope. Each is counted with `countFallback` whenever it decides a thread. K8 (`other` goes to a thread and the compiler, never to a world ruling) is plumbing routing.
  - G1: new seats are decided under the `seats` scope (K5) or by petition (K6). The fixed "every seat holder in a contested thread" check in `seatRole` is gone.
  - G3: succession is law (fallback) only while the constitution's `succession` is `hereditary`. It is counted in `succeed`.
  - New Law constants: `dayZeroConstitution`, `constitutionRows` and `majorityShare` (K3).
- **W-B (agency, prompts, views, wave 2).**
  - Behavior profile `default` v4 (v3 archived as `default@3.json`). No sentence names a default: owners, keeper and shares are "whatever the parties agree" (H3). The succession paragraph is gone, and succession is one item in the schema description (M3). The verbs are no longer in the instructions; each resident view lists them in a per-call seeded order (`verbOrder`, A4). Everything but thread replies is optional, the social message included. The labour field is described neutrally. A test keeps the instruction text per mechanism balanced (`tests/settlement-v4-agency.test.ts`).
  - Removed: A7 (the errand-word regex) and the engine re-ask (A2). The world judges the five-year test in its ruling (infeasible, with a reason), or nobody does (M2).
  - New row A14 (Plumbing, L4): a per-person reasoning effort, drawn by seed from profile data (`residentVariety`) and recorded on the person.
  - V1: the resident view uses `visibleKinds` and `labourOptions` (H4); all list lengths are `viewCaps` entries.
  - G5: `maxRoundsPerSeason` 6 to 4 (wall clock). Settlement provider concurrency 4 to 8 (`settlementConcurrency`, provider `maxParallel`).
  - Fallback tallies: P4, P7 (new Law `namingWindowYears`) and P8 now call `countFallback`.
  - Shape bump: `civil_resident_turn_v3` (the household `labour` plan); `settlementVersions.turn` '4'.

- **Stream G, wave 2 (tracker and gates).**
  - **The tracker reads more** (M1, `tests/evals/settlement-tracker.ts`).
    - It now scans every settlement module, the contracts, the provider and the starter scenarios. Contract strings are no longer exempt.
    - A tag covers one statement.
    - A structural audit lists every branch over verbs, tiers, statuses, families, seats and roles. Each must have a row or a plumbing reason. Code the tracker's owner may not edit is classified in `tests/evals/settlement-branch-allow.ts`.
  - **Reclassified as law (fallback)** (H3): E6, O1, O2, O4, O6, P4 and P8, which were "moved", plus E18 for its labour default.
    - New rows: E22 to E25, G9, G10, B1 (section 2h) and S1 and S2 (section 2j).
    - K1 to K8 (section 2i) are W-C's.
  - **Fallback counts** (H3): `settlement.fallbacks[row] = { fired, outcomes, byYear }`, written by `countFallback(world, row, fired)` in `settlement-core.ts`.
    - The study report prints fired / outcomes for each row.
    - A soft gate flags any row whose default decides more than 25% of the outcomes of its kind.
  - **Wave-1 live data, re-scored offline** with `node tests/evals/settlement-regate.ts --database <copy>`:
    - Both runs fail treadmill: repair|camp was 17 of 20 initiatives in one 2-year window, and 10 of 21 in the other.
    - Both runs fail noEcho: 15% and 29%. The codex echo is the coined "proper household camp" in one run, and copies of one household's succession custom in the other.
    - noPromptEcho fails on one run (15%).
    - Diversity of choices fails one run (5.2 effective clusters).
    - Politics fails: 0 of 2 seeds show opposition between households.
- **W3-economy (wave 3: labour, production, corrections, founding).**
  - New Law rows:
    - E26: founding survivability. The founders must be able to feed themselves for a year under the day-0 default, with a 1.25× margin and no short season. A founding that fails is re-asked once, then falls back to E23.
    - E27: skilled hands. A kind's world-named skills raise its workers' output by +10% a level above 1, capped at +30%.
    - E28: a monitor correction must touch the breached metric's resources or kinds, and must change a number.
  - Updated E18:
    - Only workplaces (kinds with workers and outputs) and land resources are labour targets.
    - Hands on anything else go to the counted default, and the household's voice is told once.
    - Targets show what one worker yields this season.
    - The household sees its food balance for the coming season.
  - Nothing new is hardcoded in engine code. Every number is a row in `settlement-laws.ts` or comes from the codex.
- **W3-gates (wave 3: wall clock, echo, duplicate agreements, population).**
  - New Plumbing row A15: a near-duplicate agreement or custom among the same households reaffirms the one in force (`reaffirmSimilarity` 0.6, from profile v5 via `wave3ProfileVersion`).
  - A14 data: profile v5 runs every resident at low effort, on the live latency and failure evidence.
  - B1 (transport): `maxParallel` is 16.
  - Gate thresholds live in `tests/evals/settlement-gates.ts` `gateThresholds` (test-side; the engine never reads them):
    - `duplicateSimilarity` 0.6 and `duplicateShare` 0.1, a soft gate.
    - `populationYears` 25 and `populationShare` 0.6, a hard gate.
    - `disasterSeverity` 3 and `disasterShare` 0.5, which decide when a loss counts as explained.
    - `starvingShortShare` 0.5, a report flag only.
- **W4-world (wave 4: repairable rulings, visible food, never-built sites).**
  - New Law row E29: world rulings are repairable. The provider shape is `civil_world_ruling_v4` (an effect-kind enum and validator-exact descriptions; `settlementVersions.ruling` '4'). A validator rejection is re-asked once with its problems (`rulingRepairs`, counted) before it counts toward the E17 stall. A stock effect may name the sponsor's household. Stall lines name the problems (`stallReasonCap`, plumbing). Never-built abandoned sites are marked `neverStood`. Switch: `wave4ProfileVersion` (6).
  - Behavior profile `default` v6 (v5 archived as `default@5.json`): only the world ruling instructions changed. They state the effect kinds and targets, that `holds` names resources and shelter is capacity, that costs name resources (work is labor), that a worked kind has per-season inputs, outputs and workers, and that a `rejected` answer must be repaired.
  - E18 (view only): labour targets list every land resource wherever it grows, with the hands the plan puts there; the food facts (`endsWith`, `shortBy`, whose plan) sit right after the stocks.
- **Wave 5 (consistency and subsistence; profile v7, `wave5ProfileVersion`; v6 archived as `default@6.json`, text unchanged).**
  - New Plumbing row E30: projects, places and their histories agree. Viewer QA on live run 25d found projects left "stalled" on abandoned sites, a wood store "abandoned" at 75% condition (repairs raised a ruin's condition, never its status), Bryn's camp falling into ruin after five agreed repairs with nothing in its history (each stalled for wood, reed and stone; stall lines went on planned sites only), an infeasible repair of a planned site abandoning it and stranding its own build, and two "abandoned site" moments for one site.
  - New Law row E31: subsistence first (counted). Live check 4 starved with 4 food per worker on offer while plans such as [reed most, food some] sent hands to materials for stalled builds. Shortfalls are aggregated one line per kind.
  - Read side (no row; ranking only, no outcome): era highlights rank threads by consequence (`settlement-history.ts` `threadConsequence`: a place that stood, a rule founded or reworded, seats, moves, claims, work done, households involved, opposition), keep one highlight per produced rule, place or project and one per rule per era, and no longer rank a place by how many threads touched it. The `ritual_death` beat needs the custom to name the dead or speak of death or mourning; the `trade_network` beat keeps the date and id of the trade that formed it.

