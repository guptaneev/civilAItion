# settlement-v4 wave 2: why it exists and who does what

The ground rules from `docs/v4-streams.md` still apply.
- No commits, branch switches, worktrees, stashes or checkouts.
- No live calls, and don't read `.env`.
- Edit only the files you own. Use Edit on shared files, within your own section.
- Use `npm run test:settlement:fast` for the fast loop.
- Write cross-stream requests to `docs/v4-requests.md` under a "Wave 2" heading.

## What the first live runs showed

Two seeds ran for 20 to 25 years on gpt-5.4-mini and spent $5.91. The database is at `/private/tmp/claude-501/-Users-neevgupta-Projects-civilizAItion/74719189-8fdc-4089-b8a4-3a2f6b11b14d/scratchpad/live25.sqlite`, and the report at `live25.log` and `live25.json` in the same folder.

**The societies are still hollow. A new attractor replaced the grain store:**
- **Only 2 kinds were ever written**: a founding camp, plus one household workshop or a "proper household camp".
- **Abandoned builds**: 53 and 109 projects abandoned, almost all "waiting on reeds".
- **Camp repair dominates**: "repair our household camp" × 46, and "repair founding camp of X" many more times. The founding camp needs reeds for upkeep, reeds barely regrow, and the camp wears out, so it becomes a treadmill.
- **Food shortages**: 53% of years in one run. Food is capped by the engine's "gather 2 seasons ahead, spread the other hands evenly" labour law (E18).
- **Succession customs everywhere**: one run has around 12 near-duplicate "when a seat holder's line may be unclear, they say who follows" customs. This echoes the long succession paragraph in the resident prompt. The prompt-echo gate failed on "a seat holder" × 22 and "holder dies with" × 10.
- **Passed gates**: callRate 18 a year, citations 94%, distinct mixes, agencyChanges 82%.
- **Failed gates**: wallClock (43 to 55 min a century), shortage, temperamentMatters (49%) and noPromptEcho.

## The re-audit (independent, read-only) found the "0 hardcoded" claim misleading

**High**
- **H1. The political constitution is fixed in code.**
  - The household head has a veto: a non-seat adult's initiative needs their own seat holder's consent (`settlement-threads.ts:~226`), and `voiceOf` lets the seat holder answer for the household.
  - Unanimity is required, and any decline refuses a routine thread (`settlement-threads.ts:~470`).
  - A new seat needs every seat holder to accept (`settlement-actions.ts:~393`).
  - Seats are hereditary by default, through the oldest adult (`settlement-people.ts:~70`), and the succession kinds are templated with three options.
  - Arrival households have no seat and no path to a voice.
  - Nothing can change the decision procedure itself.
- **H2. The engine decides labour allocation** (E18, `settlement-economy.ts:~672`).
  - Food gathering is capped at 2 seasons ahead, and the remaining hands are spread evenly, so materials pile up while food stays short.
  - Water and sickness shortfalls are never computed (`settlement-needs.ts`).
- **H3. Several "moved" rows are really fallbacks the prompt invites.**
  - E6, O1, O2, O4, O6, P4 and P8 are tagged `// LAW` in code but counted as moved.
  - The prompt says to "leave these null… the world's default then applies", which makes household private property the default regime.
  - The real Law count is about 28, not 21.
- **H4. The codex is a menu.**
  - Residents see every kind's name, what it relieves and what it makes.
  - The echo gate counts only founding kind names, so copying a coined name is invisible to it.

**Medium**
- **M1. The tracker's blind spots.**
  - It doesn't scan `settlement-core.ts`, `settlement.ts`, `settlement-terrain.ts`, `settlement-views.ts`, contracts or `provider.ts`.
  - It skips strings that appear in contracts, which hides verb-gated policy.
  - Tag spans are huge: `// LAW O5` and `// LAW E11` cover about 200 lines of `advanceSeason`.
- **M2. The too-small regex** (`gather|collect|step|walk`) blocks "build a gathering hall" and "stone steps".
- **M3. Prompt anchoring.**
  - The 19 verbs are listed with "build" first.
  - The detailed succession paragraph is the only governance mechanism spelled out.
  - The social message reads as mandatory, and trust saturates at ±5.
- **M4. Social acts and the cache.**
  - `other` is a physical verb, so social acts go to the world for a ruling and dead-end.
  - Rulings are cached by object text, so odds and seasons from the first site are reused everywhere.
- **M5. Codex views grow without limit.** About 45 kinds would break the 40 KB cap.
  - A failed ruling leaves the project at `awaiting_ruling`, re-requested every scene: paid calls in a loop with no stall line.
- **M6. The gates can be gamed or are wrong.**
  - Diversity and production count world-written kinds, so the world can pass them by writing variants.
  - The production gate and the 35% verb cap fail healthy pastoral or governance societies.
  - `governance_invented` fires on any `take_role`.
  - `power_concentration` fires by default.
  - `institutionsMatter` passes on a single tithe.

**Low**
- **L1.** Default and starter founder values centre on food. The divided-founders scenario scripts the conflict the beats then "detect".
- **L2.** Newcomers are placed by the event's zone or a seeded zone, and the wake text frames them as needing charity.
- **L3.** Small fixed incentives: offering "all" adds 4 odds points and ×1.1 capacity, and the fixed relievers water and sickness lower mortality.
- **L4.** Every resident uses the same model at low reasoning effort, so expect weak per-agent difference.

## Principles for the fixes

- **Who decides.** Residents decide everything social, including who works on what and how decisions get made. The world agent decides physics, including the founding conditions. The engine only applies their decisions.
- **Fallbacks.** Any fallback that remains is a **labelled day-0 default** that residents can change, is listed as Law in the inventory, and counts how often it fires.
- **Treadmills.** No founding condition may create a treadmill. If one action type exceeds 30% of initiatives for 2 years, the monitor asks the world for a physics correction; it never tells the residents what to do.

## Stream assignments (run in parallel)

| Stream | Owns | Findings to fix |
| --- | --- | --- |
| **W-A, economy** | `settlement-economy.ts`, `settlement-world.ts`, `settlement-needs.ts`, `settlement-terrain.ts`, `rulingView`/`worldTurnView`/`terrainView`, contracts Stream A section | H2 (engine side), M4 cache, M5, L2, L3, the treadmill monitor, and world-written founding conditions for presets as well |
| **W-B, agency and prompts** | `settlement-threads.ts` (except the consent and voice procedure, which is W-C's), `settlement-people.ts` (except succession, which is W-C's), `settlement-views.ts` `residentView`, profiles, `settlement.ts` default founders, contracts Stream B section | H3 prompt side, H4 views, M2, M3, labour-plan turn field and view, L1 default founders, L4, wall-clock batching |
| **W-C, constitution** | `settlement-actions.ts`, `settlement-compiler.ts`, `settlement-core.ts` (`voiceOf` / `order`), consent resolution in `settlement-threads.ts` (`consenting`, `resolveThread`, `callable` initiative gate), succession in `settlement-people.ts` (`successorFor`), contracts Stream C section | H1, M4 (`other` goes to the compiler or a thread, not the world) |
| **W-G, tracker and gates** | `tests/settlement-hardcode.test.ts`, `tests/evals/settlement-gates.ts`, `tests/evals/settlement-lint.ts`, `settlement-beats.ts`, `docs/hardcoded-rules.md`, contracts Stream G section | M1, M6, H3 inventory reclassification, fallback-fire metrics, H4 echo counting coined kind names, a new treadmill gate |

## Agreed interfaces (stubs go in first, within your first minutes)

- **Labour (W-A defines in contracts, W-B wires up).**
  - The household type gets `labour?: { target: string; share: 'some'|'most'|'all' }[]`. A target is a resource id or a place id.
  - The resident-turn field `labour` sets the plan for the resident's own household when they hold its voice.
  - W-A's season engine allocates workers by the plan. When no plan exists, a labelled day-0 default applies (Law, counted).
  - W-A exports `labourOptions(world, house)` for the view, listing targets only: the resources available in the household's zones and the places it keeps. There are no recommendations.
- **Constitution (W-C defines in contracts).**
  - `settlement.constitution`: `{ consent: { scope: …; threshold: 'all'|'majority'|… }; voices: …; seats: …; succession: free text plus compiled form }`.
  - It changes through a compiled rule of kind `constitution`, which needs the consent the current constitution requires.
  - Day 0 is today's behaviour, labelled as a default.
  - W-C exports `mustConsent(world, terms)`, `decides(world, thread)`, `canInitiate(world, person)` and `voiceFor(world, person)`. W-B calls these and never re-implements them.
- **Fallback counter (W-G defines; all streams call).** Every Law fallback firing calls `countFallback(draft, rowId)` (`settlement-core.ts` helper; W-C owns `core` and adds it first), which records into `settlement.fallbacks[rowId]`.
- **Visible places (W-A provides, W-B uses).** `visibleKinds(world, person)` returns kinds that stand in or near the person's zones, or that the person or their household built or uses. It replaces the full codex digest in resident views.
