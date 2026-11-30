# civilAItion: plan v3, from a working engine to an agent-built society

*2026-11-30. Revised after an independent audit against `vision-transcript.md` and the code. The audit findings are cited as [A-H1], [A-§3] and so on, and section 11 lists each finding and how it was handled.*

The first priority is the one Swarit named: **take the hardcoding out**. Section 2 lists every rule in the settlement engine that decides an outcome, and says who owns it from now on. Section 8 describes the safeguards that stop "all tests pass, society hollow" from happening again. Where Swarit hasn't answered a question, the plan uses the recommended default, marked **[default]**. The open questions are listed in section 10.

---

## 1. Where things stand

**The build works mechanically.**
- 116 of 116 tests pass in about 2.7 minutes, and typecheck is clean.
- The offline grain-store scenario verifies its replay, and `npm run dev` opens the viewer on last night's runs.
- A fresh 10-year live run finished in 83 seconds for $0.16 (50 calls).

**Spend.** Testing has used about **$16.73 of $100**: phase 3 $6.75, the century study $5.58, the variants $4.23, today's smoke run $0.16. That leaves **$83.27**. A century costs $1.65 to $3 on gpt-5.4-mini.

**The societies are hollow.** Every live run built one thing.

| Run | End state |
| --- | --- |
| baseline study-1, year 50 | 11 places, all "Raised grain store", 9 stuck at "planned 0%" |
| variant study-2, year 50 | 19 places, all "Raised grain store", 12 stuck at "planned" |
| century seed 1, year 100 | top actions: 67 "repair terrace grain store", 45 "repair raised grain store", 24 "trade stone for the grain store" |
| smoke, year 10 | 3 places, all "Raised grain store" |

There are no homes, fields, workshops, halls or institutions that do anything. The old gates passed because they measured plumbing (traceability, cost, shortage), not society.

**Why it happened.** Each cause is listed in full in section 2.
1. **Prompt anchoring.** The only example in the resident instructions is "build a raised grain store" (`settlement-views.ts:11`). The too-small feedback hands residents a second menu of verbs (`settlement.ts:1121`).
2. **A fixed economy in which only stores and fields matter.**
   - Foraging alone feeds everyone.
   - Timber grows by 1 a year.
   - Stone, reeds, clay and tools are never produced on an ongoing basis. They arrive only as one-off ruling effects or trader and rich-seam events.
   - Non-food yields are ignored.
   - Every household gets 5 free places to live in a "camp shelter", so a home is never needed [A-H3].
3. **The ruling cache.** The first "store" ruling is reused for every later object in the store class, with the same cost, odds and effects [A-H1].
4. **Too little agency.**
   - Residents make 4 to 6 calls a year.
   - Only seat holders can take initiatives [A-H5].
   - Children are born with no values, temperament or skills [A-H4].
   - Heirs' views drop founder-era places once a settlement grows [A-H12].
   - Generation 4 falls to 10.7% of generation 1's decisions.

**Smaller defects.**
- Stalled builds become ghost "planned" places, and residents re-propose copies instead of resuming them.
- No-op rule "changes" are recorded as changes. One store logged the same access rule 4 times.
- The grain-store transcript repeats lines.
- The viewer opens a legacy save first.
- A study run during `npm run dev` hits "database is locked".

---

## 2. Every hardcoded rule, and who owns it next

Each row gets one owner:
- **World**: the world agent decides it once per new kind of thing, and the engine applies it each season.
- **Residents**: the agents decide it through their actions or their agreement's terms.
- **Law**: a deliberate, fixed rule of the world, kept in one file with a reason.
- **Plumbing**: clock, budget or replay mechanics that decide no social or physical outcome.

### 2a. Economy and production

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| E1 | Exactly 6 stocks (food, timber, stone, reeds, clay, tools) | `contracts/settlement.ts` `stocks` | **World**: an open resource list seeded from the terrain |
| E2 | Foraging 0.8 / 1.3 / 1.5 / 0.4 food per member per season, never depleting | `settlement.ts:24` | **World**: the terrain codex sets wild yield, which depletes with population |
| E3 | Field harvest curve 0.5 / 1 / 2 / 0 | `settlement.ts:27` | **World**: the field kind's codex entry |
| E4 | Timber +1 per household per year; nothing else regrows | `settlement.ts:1449` | **World**: zone resources with regrowth |
| E5 | Food kept before spoiling = 2 × members + 2 | `settlement.ts:26` | **World**: spoilage per resource |
| E6 | Starting stocks 8 / 6 / 2 / 3 / 2 / 1; a new household starts with 2 food | `settlement.ts:64, 865` | **Scenario setting**, else written by the world at founding; the movers' **terms** decide what a new household takes |
| E7 | Upkeep = 1 timber a year for any place, paid automatically | `settlement.ts:1486-1490` | **World** sets the cost per kind; **residents'** keeper terms decide who pays |
| E8 | Wear = 1% + 0.4% × exposure per season | same | **World**, per kind |
| E9 | Repair restores +60% / +30% | `settlement.ts:~1290` | **World**: the repair ruling's condition effect |
| E10 | Only field (food yield) and store (food holdings) have effects; other yields are ignored | `settlement.ts:1297, 1306, 1444` | **World**: every kind's codex entry lists inputs, outputs, labor, capacity and the physical shortfall it relieves |
| E11 | A store holds food by default, and surplus is auto-deposited | `depositSurplus`, `settlement.ts:1301` | **World** says what a place can hold; **residents'** terms say who deposits |
| E12 | Trade is a one-off ruling with no counterparty | `settlement.ts:705` | **Residents** set terms with a counterparty (a household, newcomers or a trader); **world** says what outsiders want and offer |
| E13 | A field defaults to yield = capacity / 2 | `settlement.ts:1306` | **World** (codex entry) |
| E14 | An unmatched build becomes a "workshop" | `settlement.ts:713` | **World** names the kind (existing or new) |
| E15 | **Ruling cache keyed by keyword class**: one ruling governs every object in the class; the world's own `objectClass` is ignored | `settlement-world.ts:9-44`, `settlement.ts:1208-1243` | **World** returns the kind id. The cache is keyed by kind id plus normalized object text. Explore, trade and other one-off stock effects are never cached [A-H1]. |
| E16 | **Tech tier = number of standing places / 4**, capped at 3 | `settlement-world.ts:34-37` | **Law**, redefined: tier comes from distinct render families and skills reached, not building count [A-H2] |

### 2b. Ownership, upkeep and access

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| O1 | Owners = every builder's household | `settlement.ts:717` | **Residents**: the build terms name the owners. **Law** fallback when the terms are silent: the sponsor's household. |
| O2 | Maintainer = the non-sponsor household; keeper = that household's builder | `settlement.ts:1284` | **Residents**: an explicit keeper field in the terms |
| O3 | Upkeep shortfall automatically becomes a "broken promise" with −1 trust | `settlement.ts:1517-1520` | **Residents**: the shortfall wakes the parties, who decide whether a promise was broken |
| O4 | Owners may withdraw without limit | `settlement.ts:1419` | **Residents**: access terms cover owners too |
| O5 | Shortage withdrawals go first come, first served, in household order | `settlement.ts:1452` | **Law**: a seeded rotation instead of a fixed order [A-H13] |
| O6 | Field output is split evenly among owners | `settlement.ts:1446` | **Residents**: shares in the build terms, with an even split only when the terms are silent |
| O7 | Rules can only say "household X may take some/most/all of one store each season" | `canAccess` | **Residents + compiler**. See section 3c. |

### 2c. What residents can say and do

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| A1 | Prompt example "build a raised grain store" | `settlement-views.ts:11` | **Removed** |
| A2 | Too-small feedback lists "build, set a rule, form an agreement, teach, claim land" | `settlement.ts:1121` | **Removed**: the feedback states the five-year test only [A-H11] |
| A3 | Prompt says "four decision-making seats" | `settlement-views.ts:10` | Written from the live seat count |
| A4 | 19 fixed verbs | `contracts` | **Plumbing** (build, rule, agree, role, teach, move). `other` and `found_institution` are compiled by the world. |
| A5 | 10 fixed archetypes | `contracts` | **World**: open kinds. The 10 stay only as **render families** for the viewer. |
| A6 | "some / most / all" for actions | `contracts` | **Law**: coarse actions are Swarit's rule. Rules get richer terms through the compiler. |
| A7 | Too-small regex (errand words or any digit) | `settlement.ts:362` | **Law** pre-filter, minus the digit test. The world can also return "too small". |
| A8 | Keeper found by the words keeper / tend / upkeep / steward | settlement-people | **Residents**: explicit field |
| A9 | Heir, successor and seat detected by regex; `/seat-[1-4]/` | `settlement.ts:393, 423, 919-920` | **Residents**: explicit fields, open seat ids [A-H10] |
| A10 | Skill relevance regex; +4 per level, capped at 12 | `skillBonus` | **World** names the skills that matter; the bonus size is **Law** |
| A11 | Offer bonus +0 / +2 / +4 | same | **Law** |
| A12 | **Standing stance**: one accept of a verb becomes a standing yes, and thrift then closes later threads with that verb on the resident's behalf | `settlement.ts:195-201, 477, 586, 602, 1103-1108` | **Removed.** Thrift may only defer a thread, never consent for anyone [A-H6]. |
| A13 | Customs deduplicated by exact text | `settlement.ts:745` | **Plumbing** (kept, harmless) |

### 2d. Governance and who gets to act

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| G1 | Exactly 4 seats | `contracts` `seatIds` | **Residents** [default]: seats are granted by a contested thread or by the residents' own governance rule. **Plumbing** cap of 12 for cost. |
| G2 | **Only seat holders take initiatives**; others only reply as voices (100 a century) or speak once at 16 | `settlement.ts:283-290, 500` | **Law**: every adult gets an initiative turn once a year (yearly review), from a "people" budget line. Households may also decide by their own rules who speaks for them [A-H5]. |
| G3 | Succession default: the oldest adult of the household | `successionDefaultText` | **Law** fallback, overridable by residents (unchanged) |
| G4 | Thread tiers chosen by fixed rules | judgment call 7 | **Plumbing**; any party can escalate |
| G5 | Round caps 1 / 3 / 5; **1 round per season**; 4 reopens per era | `contracts`, `thread.lastRound` | **Plumbing**, but consequential and contested threads may run up to 3 rounds inside one season, so a dispute settles "in the same afternoon" as the vision says. Routine threads stay at 1. [A-§2] |
| G6 | Trust +1 warm / −1 cold, ±5 clamp | `settlement.ts:529` | **Law** (small, and residents set the tone) |
| G7 | Claim conflicts pick the first claimant in seat order | `settlement.ts:1021-1025` | **Law**: seeded order instead [A-H13] |

### 2e. People and generations

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| P1 | Mortality table by age, × hunger, × 1.5 when alone | `settlement-people.ts:26-28` | **Law** base. Codex places that relieve shortfalls (shelter, water, care) lower it. |
| P2 | Birth chance 25%, × hunger, × 0.35 when crowded | `settlement-people.ts:37` | **Law** base with codex modifiers |
| P3 | **Housing = 5 free camp places + each dwelling clamped to 2 to 8** | `settlement-people.ts:32-36` | **World**: shelter is a physical shortfall. The camp shelter is a codex kind that wears out, and its capacity comes from the world [A-H3]. |
| P4 | Couples formed automatically (unrelated pair aged 18 to 45 in one household) | `couple()` | **Residents**: a household-forming action, with the law as fallback |
| P5 | Leaving: 10% / 20% a year for seatless adults aged 16 to 40 | `settlement-people.ts:187` | **Law** base, lowered for people with a role or an initiative this year |
| P6 | Coming of age at 16, 25-year eras, 4 seasons | `contracts` | **Plumbing** |
| P7 | Names from 24 syllables; newcomers named "Newcomer 1, 2…" | `settlement-people.ts:39`, `settlement.ts:1393` | **Residents** name children (on the birth wake); **world** names newcomers |
| P8 | **Newborns are blank**: no values, temperament or skills inherited | `settlement-people.ts:167`, `newPerson` | **Residents**: at coming of age, the parents' and teachers' recorded influence plus one cheap call forms the youth's values and temperament, with provenance ("values from Ari; fairness learned from Bryn"). Household skills pass by apprenticeship at level 1. [A-H4] |
| P9 | Teaching: learner gets the teacher's level − 1, instantly | `settlement.ts:769` | **World** sets time and level; schools (institutions) change it |

### 2f. World events

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| W1 | 8 event kinds; the world-turn prompt says "most turns should be quiet" | `contracts`, `settlement-views.ts:18` | **World**: open-ended events. The quiet bias is replaced by the hazard budget alone. |
| W2 | Blight ×0.3 for 2 seasons, drought ×0.5 for 4, flood ×0 for 1, rich seam +2 stone × severity to all, trader +1 tool to all | `settlement.ts:1380-1384` | **World**: effects come in the event, bounded by severity caps (Law) |
| W3 | A flood takes owners' household food; a flood at home cuts foraging to ×0.7 | `settlement.ts:1374-1379, 1442` | **World** |
| W4 | Damage −(0.2 + 0.15 × severity); below 0.3 destroyed; holdings halved | `settlement.ts:1366-1368` | **World** sets per-kind vulnerability; the destroy threshold is **Law** |
| W5 | Damage chance = severity × exposure × 10 × (1.6 − condition); fire exposure fixed at 2; drought and blight never damage places | `damageChance` | **Law** formula (keeps the maintained-store-on-high-ground behavior the vision wants), with per-kind vulnerability from the **world** |
| W6 | Newcomers: 2 + severity people aged 20 / 25 / 30, 4 food, least-exposed zone, never a seat | `settlement.ts:1389-1395` | **World** describes who arrives; **residents** decide where they settle and whether they get a voice |
| W7 | Event budgets 5 / 12 / 25 per century; 1 per turn (2 harsh) | `contracts` | **Plumbing** (player's hazard setting) |
| W8 | Three hand-made terrains | `settlement-terrain.ts` | Presets stay, plus a **world**-generated terrain from a one-line description |

### 2g. What residents see

| # | Hardcoded today | Where | Owner next |
| --- | --- | --- | --- |
| V1 | Views keep the **last** 24 places, 16 rules and the first 16 households (recency) | `settlement-views.ts:52-60` | **Plumbing**, re-ranked by relevance (owned, inherited, kept, used, nearby) so founder-era places stay visible to heirs [A-H12] |
| V2 | The world-ruling view lists no existing kinds or economy | `settlement-views.ts:72-85` | It shows the codex, so the world can reuse or extend it |

### 2h. Budget and pacing (Plumbing on purpose)

Envelopes, the governor, the reserve, the hard stop, the review cadence and the 40 KB view cap all stay fixed. Their sizes change (section 6).

**Totals: 62 rules, counted by primary owner.**
- 25 to the **world**.
- 13 to the **residents**.
- 13 stay **Law**: E16, O5, A6, A7, A11, G2, G3, G6, G7, P1, P2, P5 and W5.
- 7 stay **Plumbing**: A4, A13, G4, G5, P6, W7 and V1, plus the budget machinery.
- 4 are removed or rewritten: A1, A2, A3 and A12.

Every Law row gets a one-line justification in `docs/hardcoded-rules.md`.

---

## 3. The core change: a world codex

Swarit wants the agents to architect the society, and the world agent to decide physics and add spice. Calling the world every season would cost too much. Instead the world writes the rules once per new thing, and the engine applies them every season for free.

### 3a. Codex entries (world-written, validated, stored in run state, replayed exactly)
- **Resource**: name, which zones have it, regrowth per season, spoilage.
- **Kind** (a type of place):
  - Its render family, one of the 10.
  - Build cost, labor, seasons, upkeep and wear.
  - Capacity, and the resources it can hold.
  - Per-season inputs and outputs.
  - The **physical shortfall** it relieves (food, shelter, water, materials, wear, sickness).
  - Its vulnerability to each hazard.
- **Technique**: what it unlocks, and which kinds or skills it improves.
- **Compiled rule or institution**: section 3c.
- **Event**: physical effects within severity caps.

### 3b. Flow, and the checks that keep the world honest
1. A resident proposes "build a smokehouse". The world ruling returns the ruling plus an existing kind id or a new kind entry. The validator checks it:
   - Effects are physical only (unchanged).
   - **Conservation**: outputs need inputs or labor. Only land resources regrow.
   - **Bounds relative to the terrain baseline**: no kind may out-produce a set multiple of wild yield per worker at the current tier.
   - A tier cap.
2. Later smokehouses reuse the kind with no world call. The roll and the odds adjusted for skills and site still differ per build.
3. Each season the engine runs every place's inputs and outputs, gathering from zones, spoilage and upkeep. It costs no calls.
4. **A run monitor** tracks food per person, resource totals and drift. If they leave sane bounds (a famine nobody caused, or runaway surplus), it calls a world **correction** turn that revises the offending kind's numbers, versioned and visible [A-§3].
5. **Shortfalls drive action, without a menu.** Each household's view lists its *physical* shortfalls only: hungry seasons, crowding against shelter capacity, missing inputs for a stalled build, worn places. It never suggests what to build, and has no worship or gathering "needs" [A-§2]. There is no diversity nudge line.
6. Every codex entry cites the action that created it and appears in a viewer panel, "How this world works".

### 3c. Rules and institutions
Residents write rules, customs and institutions in plain language. One world call compiles each into a small checkable form: who, what, how much, when, and what happens on a breach. **The compiled form is shown to the thread's parties, who must accept it before it takes effect** [A-§3].

Compiled effects may move stocks (a tithe), grant or hold a seat (a council), change access, or change teaching speed (a school). They may **never** change trust or anyone's choices. A festival is a recorded event, and people react to it themselves.

---

## 4. Resident agency

- **Neutral prompts.** No object examples anywhere: resident instructions, feedback, the world-turn prompt or scenario text. Each view carries the codex digest, the household's shortfalls, what it inherited, and its open matters. If the model produces vague actions, the fallback is to **re-prompt with the household's own shortfalls**, never an example list [A-§3].
- **Stalled builds resolve.**
  - A stalled build shows on the map as a marked site, with the reason in its history.
  - A new build of the same kind by the same household resumes the old one.
  - Sites untouched for 2 years become abandoned.
- **Everyone can act** (G2). Every adult gets a yearly review and can take one initiative. Heirs get an **inheritance review** in their first year. A shortfall that lasts 2 or more seasons wakes the household.
- **Children inherit** values, temperament and skills from parents and teachers (P8). This is the main fix for the quiet generation 4.
- **Faster disputes**: up to 3 rounds per season for consequential and contested threads (G5).
- **Change one founder** becomes a full founder swap, not just a trait edit [A-§2].
- **Model choice [default].** The world agent (rulings, codex, compiler, events) moves to a stronger model, since it now defines physics and is only about 10% of calls. Residents stay on mini. One A/B run puts residents on the stronger model too, and compares diversity and story per dollar.

---

## 4b. Distinct agents, and behavior you can tune (Swarit's answer to Q5)

**Agents genuinely act differently.**
- Each resident's view leads with *their own* values, temperament, memories, grudges and promises. The shared instructions are kept short and neutral, so the persona carries more weight than the common text.
- Each initiative includes a one-line "why", which must cite one of the resident's own values, memories or relationships. The engine records which one.
- Temperament has teeth. A short set of behavior traits per person (for example risk appetite, how readily they trust, attachment to tradition, appetite for leadership, generosity) is written into their view as a description, never as a number the model is told to obey. Children form theirs from parents and teachers (P8). A run therefore holds a real mix of people, and that mix shifts by generation.

**Tunable later, without touching code.** All prompts, persona templates, trait descriptions and the world agent's style move out of TypeScript strings into versioned **behavior profiles** (data files):
- A run records the exact profile version it used, so replay and comparison stay exact.
- A scenario can swap a profile, for example "more communal residents", "a harsher world", or "elders hold more sway".
- A **tuning study** command runs the same seeds under two profiles and reports how the society diverged: kinds, rules, institutions, who held power, and conflict counts. This is the tool for learning how a prompt change shifts how the society develops.
- The no-prompt-echo gate and the hardcoded-rules test also run against every profile, so a tuned profile can't quietly re-anchor the agents.

## 4c. Interesting behaviors to watch for (detected, never scripted)

These are the stories that make a run worth jumping back into. The engine **never tells agents to do them**, and they never appear in prompts. They are:
- **detected** from the records afterwards, with no model calls;
- tagged as **story beats** for the timeline, moments and narrator;
- used as the play-test rubric.

The world agent may create *conditions* that make them possible (scarcity, strangers arriving, a disaster), but never the outcome.

**Politics.** Detected from thread parties, votes, seats and rules.
- **Factions and coalitions**: households that consistently side together against others.
- **Concentration of power**: one household holding several seats, keeping several places, or controlling the main stores.
- **Succession fights**: a contested seat, a passed-over heir, a rule rewritten to favor one line.
- **Reform or revolt**: an inherited rule overturned by the next generation, especially against its authors' heirs.
- **Governance invented**: a council, an elder, a vote, or a leader role created by the residents themselves.

**Invention and economy.**
- New kinds the codex had never seen.
- **Specialization**: households living mostly off one craft.
- **Inequality**: the gap between the richest and poorest households over time.
- **Trade networks** with outsiders.

**Culture.**
- Customs and institutions that outlive their founders.
- Rituals around death or coming of age.
- Naming children after founders.
- Places kept for meaning rather than use, like a shrine or a grave.

**Memory across generations.**
- **Feuds** an heir inherits and keeps or ends.
- **Broken promises remembered** decades later.
- **Debts and favors** repaid by the next generation.

**Survival and collapse.**
- Famines and how the settlement shared, or failed to share, during them.
- Abandonment of a district.
- **Schism**: a group moving away to found a rival settlement.
- Recovery after a disaster.

**Uncategorized behaviors.**
- A detector flags anything the others don't recognize: a rare verb, a kind with no precedent, or a rule unlike others.
- These get surfaced as "unusual" beats for a person to look at. New detectors come from what shows up there.

**Gate (soft, across seeds):** 3 to 5 seeds together show at least 6 distinct beat types, and at least one run has a political beat (a faction, power concentration, a succession fight or reform). No single run is required to show any particular beat, because forcing one would be scripting.

## 5. Viewer and scenarios (the play surface the vision describes)

- **Year-50 snapshot.**
  - Render families get variation from the codex description.
  - Buildings weather with condition.
  - Stalled sites are marked.
  - **People** are on the map, aged per year.
  - A **generation diff** shows what changed since the last era.
- **Moments**: every codex kind, institution and open-ended event maps to a moment template, so new things still get their short animation [A-§2].
- **Streaming**: watch a run as it generates [default].
- **Panels**: "How this world works" (codex) and still-hardcoded laws (read-only).
- Fixes: open the newest settlement run by default, and raise a paused run's cap from the UI.
- **Scenarios**:
  - A custom scenario editor covering founders, terrain (preset or world-described), hazard, horizon, models and dollar cap.
  - Own-key setup: the key goes in once, is stored locally and is never exported.
  - The three curated starters are recorded after the final gate.

---

## 6. Budget

**Per run.** The engine's envelopes are resized explicitly, since they currently cap a century at $18 no matter what the plan wants [A-§3]. Per century, at a $20 default allocation:

| Envelope | Amount |
| --- | --- |
| Four era envelopes | $4.25 each, $17 total |
| Crisis reserve | $2 |
| Exempt pool (succession, coming of age, narrator) | $1 |
| **Hard stop** | **$25** |

| Item | Today | Target |
| --- | --- | --- |
| Resident calls per year | 4 to 6 | 12 to 20 |
| World calls per century | 50 to 60 | 110 to 170 |
| Cost per century | $1.65 to $3 | $10 to $18 |

**Wall clock, corrected [A-§3].** Rounds are sequential, so 1,200 to 2,000 resident calls is roughly 300 to 500 rounds at 6 to 10 seconds each, which is **30 to 80 minutes**. Two levers bring it down:
- Batch each resident's business into fewer, fuller calls, with yearly reviews folded into any call already happening that season.
- Run several threads' rounds in one batch.

The target is **≤ 45 minutes a century**, streamed so it can be watched as it goes. The 25-minute target is dropped as infeasible.

**Testing spend, re-added [A-§3].** About $83.27 is left.

| Step | Runs | Cap | Expected |
| --- | --- | --- | --- |
| Inspected live run per stream (section 8.5), streams A to E | 5 × 10 to 25 years | $2 each, $10 | $6 |
| Diversity check after A + B | 2 seeds × 25 years | $6 | $4 |
| World-model A/B | 2 seeds × 25 years | $8 | $6 |
| Final gate: two centuries | 2 × 100 years | $40 ($20 each) | $30 to $36 |
| **Total** | | **$64** | **about $46 to $52** |

That leaves about $31 to $37 expected, or $19 in the worst case.

**The three curated starters (about $15 to $18 each, $45 to $54) do not fit in the remaining budget.** They need a budget increase or a later decision. They are not part of this plan's spend.

---

## 7. Work plan (parallel streams)

**Day 1, one short shared change.** Agree the codex and view types. Create `packages/sim/settlement-laws.ts`, which every Law row moves into. Bump the engine to `rules: '4'`. `rules: '3'` saves keep replaying on the old code path.

Then streams A to E run in parallel, in separate worktrees or sessions. Stream F starts when A, B and C pass their offline tests.

| Stream | Scope (inventory rows) | Offline test |
| --- | --- | --- |
| **A. Codex and economy** | E1 to E16, P3, W1 to W6, W8, V2, the monitor and corrections | A fixture smokehouse and smithy produce over 10 years; an over-bound kind is rejected; a cached kind still rolls per build |
| **B. Agency and prompts** | A1 to A3, A7 to A9, A12, G2, G5, P4, P7, P8, V1, shortfall views, stall lifecycle, founder swap, behavior traits, prompts moved into versioned behavior profiles, tuning-study command | Chatty fixtures: no ghosts; heirs act; a youth's values cite their parents |
| **C. Rules, institutions, governance** | O1 to O7, G1, G7, compiler with party acceptance | A tithe moves stocks after acceptance; a council grants a fifth seat; a compiled trust effect is rejected |
| **D. Viewer and scenarios** | Section 5 | Playwright on a fixture run: at least 4 render families, people on the map, a moment for a codex kind |
| **G. Story beats** | §4c detectors, beat tags for timeline, moments and narrator, unusual-behavior flag | Fixture runs produce a faction beat and a feud beat; no detector text reaches any prompt |
| **E. Bug fixes** | Duplicate transcript lines, no-op rule changes, the database lock | Unit tests |
| **F. Live tuning** | Section 6 runs; tune bounds and shortfall thresholds | n/a |

---

## 8. Safeguards: how this plan avoids last night's mistakes

1. **One home for laws.** Every fixed outcome rule lives in `settlement-laws.ts`, mirrored in `docs/hardcoded-rules.md` with a reason for each. A test **bans numeric literals, regex literals and string-keyword matching in outcome code outside that file**. That closes the gap a grep for constants would leave, and renaming a constant can't dodge it [A-§3].
2. **No example objects in any prompt or feedback string.** A test scans all instruction and feedback strings for concrete objects. There's no rotating example list.
3. **Hard FAIL gates in the study runner.** A failing gate fails the run.
   - **Diversity**: by year 50, at least 4 render families and at least 6 kinds that differ in the shortfall they relieve or their inputs and outputs (not just their names). No kind is above 35% of standing places, and no verb above 35% of initiatives [A-§3].
   - **Resident production**: at least 3 non-food outputs from **resident-built** places in era 2 (land regrowth doesn't count).
   - **No silent stalls**: no place stays planned for more than 2 years without a stall line.
   - **Agency, not spend**: at least 50% of resident calls change state (the existing usefulness tally); initiatives per living adult per generation stay at least 70% of generation 1's.
   - **Institutions matter**: at least one compiled rule or institution other than store access changes stocks, seats or access.
   - **Divergence**: pairwise distance on kinds, rules and institutions across seeds is at least 0.4. A founder swap moves the society more than two baselines differ.
   - **Distinct agents**: in each run, residents' action mixes (verbs × kinds × parties) differ pairwise by at least 0.3 on average. At least 80% of initiatives cite one of the resident's own values or memories. Two residents with different temperaments facing the same shortfall choose differently in at least half of comparable cases.
   - **No prompt echo**: fail if more than 5% of resident initiatives reuse a phrase of 3 or more words from any prompt, feedback, codex text or scenario string. This catches anchoring on anything the model is shown, not just examples.
   - **Economy sane**: food per person and resource totals stay inside monitor bounds, or a correction fired and fixed them.
4. **An independent audit before any building.** Done once (section 11). It repeats after streams A to C land, with the same brief: hunt for code that decides outcomes the agents should own.
5. **Inspected live runs.** Every stream ends with a cheap live run, and someone reads its output:
   - the list of places and kinds
   - the top 20 actions
   - two threads
   - one inheritance
   - the year-25 map screenshot

   A short "what the agents actually did" note goes in the checkpoint report. A stream isn't done until that note shows the intended behavior.
6. **Honest hardcoding report at every checkpoint.** Each update to Swarit says:
   - which rows moved
   - the current count of Law and Plumbing rows
   - anything newly hardcoded, and why

---

## 9. What stays the same

- Society-scale actions only.
- The world agent never makes social decisions.
- Threads stay tiered and converging.
- Causes are stored, and replay never calls the model.
- Forks and variants keep working.
- Runs are local-first with the player's own key.

---

## 10. Open questions (defaults in use until answered)

1. **What should the extra budget buy?** Default: a stronger world model, a yearly initiative for every adult, and seats that grow.
2. **Seats:** fixed at four, or growing? Default: residents decide, capped at 12.
3. **Should the world agent own the economy through the codex?** Default: yes.
4. **Technology progression?** Default: yes, only through what residents build or teach, with the tier set by variety rather than count.
5. **What makes a run interesting to you?** *Answered:* agents that genuinely act differently from one another, and, later, the ability to tune prompts and behavior to change how the society develops. Also: politics and other interesting behaviors, detected rather than scripted. See §4b, §4c and the gates in §8.3.
6. **Player intervention during a run?** Default: fork only.
7. **Buildings:** archetype meshes, or variation from descriptions? Default: render families with variation.
8. **Streaming?** Default: yes.
9. **Demography:** births and deaths as Law base rates with codex modifiers? Default: yes.
10. **The 10 render families as the one fixed visual list?** Default: yes.
11. **Budget:** the curated starters need about $45 to $54 more than this plan's testing budget leaves. Raise the testing cap, or record them later?

---

## 11. Audit log (independent review, 2026-11-30)

| Finding | Severity | Handled in |
| --- | --- | --- |
| H1: ruling cache is a hidden economy | High | E15, §3b |
| H2: tech tier rewards building copies | High | E16 |
| H3: free housing makes homes pointless | High | P3 |
| H4: children born blank | High | P8, §4 |
| H5: only seat holders initiate | High | G2 |
| H6: standing stance consents on residents' behalf | Medium | A12 (removed) |
| H7: ownership, keeper, upkeep, access automatic | Medium | O1 to O6 |
| H8: assorted engine defaults | Medium | E6, E13, E14, A13 |
| H9: event constants | Medium | W3 to W6 |
| H10: succession and seat regexes | Medium | A9 |
| H11: prompt steering beyond the one example | Medium | A2, A3, W1 |
| H12: recency-capped views hide inheritance | Med-high | V1 |
| H13: seat-order tie-breaks | Low | O5, G7 |
| Conversation speed (one round per season) | Med-high | G5 |
| Moments for new kinds; people and diff on the map | Medium | §5 |
| Change-one-founder too narrow | Medium | §4 |
| Custom scenarios and own key missing | Low-med | §5 |
| Shortfall menu would re-anchor | Medium | §3b.5, §4 |
| Gates gameable (names, regrowth, spend) | High | §8.3 |
| Literal grep too weak | Medium | §8.1 |
| Rotating examples re-anchor | Medium | §4, §8.2 |
| No aggregate economy check | Medium | §3b.4 |
| Compiler lets the world change trust | Medium | §3c |
| Budget arithmetic and envelopes | Medium | §6 |
| Wall-clock target infeasible | Medium | §6 |
| Replay with mid-batch codex entries | Low | Day-1 change: codex entries are applied at scene end, in a fixed order |
| Play test not measurable | Low | §8.3, divergence gate |
