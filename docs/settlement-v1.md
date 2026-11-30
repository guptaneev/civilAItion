# settlement-v1: build notes

`settlement-v1` is the new long-run engine from `plan-v2.md`. In this engine residents choose society-scale actions,
a world agent rules on the physics of each action, and conversations run in tiered threads apart from the season
clock. The first pass covered phase 1, phase 2 and the offline parts of phase 3; the second covers phase 4, the phase 5 and 6
backends, the study runner and the narrator call path, all offline. The third pass (after the live phase 3 runs) adds the
pacing governor, converging conversation rounds and the lease and resume fix; see "Pacing and convergence" below. It made no live model calls and spent
nothing. Every test uses scripted agents or a fake OpenAI transport.

Legacy engines (emergent, chronicle, founders `society: 'v3'`) are unchanged. `tests/legacy-saves.test.ts` replays a
founders v3 save that was recorded at commit `2d4fe74`, before this work began, and checks that its scenes, states and
final hash still match.

## Run the grain-store scenario

```sh
npm run scenario:grain-store          # readable report
npm run scenario:grain-store -- --json
```

The scenario uses seed `grain-14` and runs for 8 years. Its founders are edited: Ari, Bryn, Cato, and Ilse, who replaces
the default fourth founder Dara and has different values and skills. It plays offline in under half a second and
verifies its replay. The report walks back from the raised grain store:

- year 0: Ari proposes the store with Bryn (a routine thread). Bryn accepts, and the build starts with an owners-only
  access rule. The world ruling gives 70% success; the roll is a success.
- year 0: Cato and Ilse both claim the river meadow. The conflicting claims become one consequential claim thread,
  Ilse counters with a split, and Cato accepts.
- year 2: Cato asks for access to the store. Ari counters and Bryn declines over three rounds (one a season, summer to
  winter), so the thread parks with reopen conditions.
- year 4: a flood (a world turn within the event budget) damages Cato's low field, while the store on high ground is
  untouched. Cato's withdrawal from the store is denied, which reopens the parked thread. Cato counters with new terms
  (repaid from the next harvest); the next season Ari and Bryn accept, and the access rule changes "after a shortage".
- year 6: Cato repairs the field.

To play the same scenario in the app, create a save with `engine: 'settlement-v1'`, `mode: 'scripted'` and
`settlement.script: 'grain-store'`. Routes are listed in `docs/settlement-v1-api.md`.

## What was built

**Phase 1, foundations**
- Contracts in `packages/contracts/settlement.ts`: open-ended `PersonId`, `Seat`, `FounderProfile`,
  `SettlementSetup`, and the records Person, Household, Place (with `HistoryLine`), Thread, SettlementRule,
  SettlementProject, events and ruling templates. The file also holds the route payload types shared with the viewer.
- Registers `people`, `households`, `places`, `threads`, `settlementRules`, `settlementProjects`, `settlementEvents` and
  `rulingTemplates`, understood by `difference()`, `reduce()` and `worldHash`, plus a `settlement` scalar for the clock,
  seats, zones and counters. Legacy worlds never carry these, so their hashes are unchanged.
- Provider shapes `resident_turn`, `world_ruling`, `world_turn` and `narrator`, each with a 40 KB input cap and
  `max_output_tokens` set to a visible budget plus a reasoning budget.
- A per-model rate table, with the model chosen per call and stored per purpose on the run.
- Reasoning tokens and a spend bucket recorded in the ledger.
- A per-run dollar cap checked in `Store.reserve()`, and `world` and `narrator` counted in the non-resident allowance.
- Reservations for the new shapes estimate tokens at bytes / 3.5.

**Phase 2, one grain store** (`packages/sim/settlement*.ts`)
- **Founders.** Founder profiles become people, households and seats. The default founders are served at
  `GET /settlement/founders` for the editor. The viewer side was built separately on `settlement-v1-viewer`.
- **Turn contract.** A turn carries replies to every open thread, at most one initiative, up to three messages (a topic
  opens a thread), one social message, and a private note.
  - The social message moves trust and reaches the recipient at their next turn without waking them.
  - An action needs a verb, an object and people. Zone, place, offer and rule terms are optional, and the only
    granularity is some, most or all.
  - Too-small actions get logged feedback at no extra call.
- **Threads.**
  - Tiers are routine, consequential and contested, with round caps of 1, 3 and 5. A counter or a new party escalates a
    thread, and a contested thread continues only while its terms change.
  - A thread is charged one turn per party per round.
  - Parked threads carry reopen conditions (raised, withdrawal denied, damage, shortage) and show up as open matters in
    each party's view. A thread can reopen at most 4 times per era.
  - Conflicting claims become one claim thread among the claimants.
- **World rulings.**
  - A physical-effects validator rejects any effect that would change an agreement, rule or role, that targets a
    person, or that is not one of the physical kinds.
  - Rulings are cached as templates in run state, keyed on (verb, object class, exposure class, hazard, tech tier). The
    engine adjusts the odds locally for skills, offers and condition, then makes a seeded roll.
- **Places.** Each place has a position on the terrain plane, an archetype, owners, builders, maintainers (with their
  agreement), an access rule, holdings and yields. Its history records odds and rolls, for example "70% success,
  rolled success". Seasons apply production, perishable household food, deposits, rule-checked withdrawals (denials
  are recorded), wear and upkeep.
- **World turns.** A world turn comes every 2 years plus at era boundaries. Event budgets per century are calm 5,
  normal 12 and harsh 25, scaled to the horizon, with one event per turn (two under harsh). Each event rolls against
  the exposure and condition of every place.
- **Server.**
  - Scripted saves play from fixture scripts. Live saves call the provider for every request of a scene in parallel
    from one frozen snapshot, at concurrency 4 for this engine.
  - Routes: `/saves/:id/places` (at a scene or year), `/saves/:id/places/:place` (history, maintenance, linked threads
    ranked by locally computed significance), `/saves/:id/threads/:thread` (full transcript rebuilt from the journal),
    and `POST /saves/:id/spend-cap`.

**Phase 3, offline parts**
- **Season batches.** Up to 8 quiet seasons run in one scene, stopping when someone has business, a world turn is due,
  or a ruling needs a call. A quiet century takes 103 scenes and verifies in about 0.4 s offline.
- **Triggers.** Triggers fire on completion, failure, damage, denied withdrawal, a shortage starting, an infeasible
  ruling, a stalled project and a rejected ruling. A tally records, for each trigger kind, how often it called a
  resident and how often that turn changed state. Broken-promise, maintainer-death and succession triggers are defined
  but wait for phase 4 people.
- **Parallel rounds.** All views come from the frozen snapshot, and round N+1 sees round N. A test records a peak of 3
  to 4 calls in flight.
- **Dollar envelopes** (`packages/sim/settlement-budget.ts`): $3.50 per 25-year era, flat; carry forward; borrowing up
  to 25% of the next era; a $3 crisis reserve capped at $0.75 per crisis; a $1 exempt pool; the hard stop at the run's
  dollar cap.
- **Thrift mode.** It starts when an era has spent 80% of what it has (or the pacing governor finds the envelope spent).
  - Routine threads close with no call when a party's standing stance already agrees.
  - Consequential threads cap at 2 rounds.
  - Strategic reviews move to every 4 years.
  - The server reads thrift from the ledger and records it in the scene input, so replay is exact.
- **Pause and resume.** A live run pauses only at its hard dollar stop, keeping already-paid results in the frontier,
  and resumes after the cap is raised. (Since the third pass a spent envelope no longer pauses; see below.)

**Tests (first pass):** 55 before that work, 76 after (on `settlement-v1`, not counting the viewer branch). The new files were
`legacy-saves`, `settlement-foundations`, `settlement`, `settlement-server` and `settlement-budget`.

**Phase 4, people and generations** (`packages/sim/settlement-people.ts`, offline)
- **Demography (engine rules).** Once a year:
  - People turning 16 come of age. Their seat holder is woken, and the youth gets one turn of their own from the
    exempt allowance.
  - Deaths follow age, the household's short seasons that year, and care (no carer for the very young or old).
  - Births go to an unrelated couple aged 18 to 45 who share a household. The chance falls with hunger and when the
    household has outgrown its housing (a camp shelter for about five, plus the dwellings it owns).
  - Young adults without a seat may leave under hunger or crowding.
  - Every person records a generation.
- **Succession (resident decisions).**
  - A seat passes to the heir its holder names: `hand_over_role` with "heir", or the new `handover` field of the turn
    contract.
  - A holder whose death is rolled is marked dying and gets one last exempt call to hand over, then dies at the end of
    that round.
  - The heir receives the handover (message, promises, values, open matters) as a recorded "Handover of seat-N"
    thread, inherits every open and parked thread of the outgoing holder, and is woken to decide for themselves.
  - `hand_over_role` with "seat" hands the seat over while the holder is alive. `take_role` with "seat" fills an
    empty seat (a contested thread among all seats). `refuse_role` with "heir" declines being named.
- **The one default.** When no living heir is named, `rule:succession` applies. It is a world fact (`engineDefault`)
  that starts as "the oldest adult of the holder's household". Residents change it with `set_rule` and rule kind
  `succession` (no place), which is a contested thread among all seats:
  - `owners`: the holder's household;
  - `everyone`: the seat stays empty until the seats agree;
  - `named`: the listed households.
- **Keepers and lapses.** The builder from the maintaining household becomes the place's keeper (`maintainers[].person`).
  - A keeper's death or departure ends the upkeep, writes a lapse line, and fires `maintainer_death` for the owners
    and the household.
  - A role action with a place and a keeping word ("keeper", "tend", "upkeep", "steward") makes that person the
    keeper.
  - A household that agreed to maintain someone else's place and cannot pay upkeep breaks a promise. This fires
    `broken_promise`, marks the promise broken in its structured memory, and lowers the owners' trust.
- **Households.**
  - `move_household` can move a household, join another household (rule households), or start a new household for
    someone without a seat.
  - A household with nobody left leaves its places ownerless. All seats are woken (`inheritance`), and `claim` with
    the place id takes one.
- **Extra voices** (the `voices` flag, default on). Adults without a seat who are named in a consequential or
  contested thread become parties and get turns, up to 100 a century (`settlement.voices`). Past the cap, their seat
  holder answers. Voices reply only; they take no initiatives.
- **Teaching** is unchanged in kind: a named skill with a level and its teacher, which rulings read. The people panel
  and views now show teachers.
- **Structured memory and fixed views.**
  - Memory holds promises (with kept or broken), the handover received, trust (the top 8 living people in the view),
    notes, events, feedback and inbox, each capped.
  - The view adds seats and heirs, the succession rule, parents and children, household members' skills and roles,
    and place keepers.
  - Lists are capped (16 households, 12 members, 24 places, 8 threads), so a late-century view stays far under 40 KB.
- **Counters.** Decisions by era and by generation, demography totals, shortage years, and exempt and voice usage.

**Phase 5 backend (read side).** All read routes assemble their answers locally (`packages/sim/settlement-read.ts`):
- `GET /saves/:id/people`, `/eras`, `/moments`, `/moments/index`, `/fork-options`.
- `POST /saves/:id/forks/settlement`. See `docs/settlement-v1-api.md`.
- Events carry a `moment` tag (build, repair, damage, flood, abandon, gathering, dispute, succession, arrival,
  departure, birth, death, teaching). A moment gathers its places (before and after), its people, and the recorded
  lines of its thread.
- Fork changes (founder trait, hazard, project outcome, thread result) are recorded in the fork's first scene input,
  so forks replay exactly.
- **Era narrator** (`settlement.narrator`, off by default). One call per completed era, at the first season of the next
  era or at the horizon, from the exempt pool. Its input is the locally assembled era records with their ids. A
  narration that cites an unknown record is dropped. Scripted runs use `fixtureNarrator`.

**Phase 6 backend**
- **Settings.** `SettlementSetup` now covers founders, hazard, horizon, model per purpose, terrain, dollar cap, voices,
  narrator and scenario.
  - Horizons run 1 to 300 years. Above 100 is extended, and the default hard stop scales to $25 per century, capped
    at $100.
  - Terrains (`packages/sim/settlement-terrain.ts`) are `river-bend` (the original zones), `terraced-bank` and
    `open-plain`.
- **Starter scenarios** (`packages/scenarios/settlement-scenarios.ts`, `GET /settlement/scenarios`): "Riverbank",
  "Terraced bank" (one strong craft per founder) and "Divided founders" (two want land held in common, two want it
  divided, with poor starting trust).
  - They set starting conditions only. Nothing is pre-built, no rule is pre-set, and there are no scripted agents.
  - `changeOneFounder` makes the variant setups.
- **Recorded no-key flow.** `npm run record:settlement -- --save <id> --as <name>` exports a finished run to
  `packages/scenarios/recordings/`. The server replays and imports every recording at start as a `recorded` run, which
  no-key installations list. `store/portable.ts` `importSettlement` accepts settlement-v1 exports.
- **Pause reasons.** `frontier.pause` names why a live run stopped: `spend_cap`, `envelope`, `request_cap`,
  `provider` or `viewer`.

**Study runner** (`tests/evals/settlement-study.ts`, `npm run eval:settlement`). It runs N seeds for Y years, with
repeats and an optional change-one-founder variant per seed.
- `--max-dollars` is required. It is split into equal per-run hard stops, enforced in `Store.reserve()`, so the
  total cannot exceed it.
- It is offline by default, using the fake transport and generic fixture agents. It calls the model only with
  `--live` and `OPENAI_API_KEY`.
- The report includes every phase 3 and 4 gate (projected century ≤ $16 target, ≤ $25 hard) and the phase 6 variant
  distance gate.
- The generation gate compares generation 4 with generation 1 when a fourth generation has decided anything, and
  otherwise the last era with the first.

Live gate commands (run on the Mac; each states its total cap):

```sh
# Phase 3: 3 seeds x 25 years, $8 total ($2.67 per run)
npm run eval:settlement -- --live --seeds 3 --years 25 --max-dollars 8 --output .data/study-phase3.json
# Phase 3 consistency check: one seed, 5 repeats, 25 years
npm run eval:settlement -- --live --seed-list river-1 --repeats 5 --years 25 --max-dollars 15
# Phase 4: 2 seeds x 100 years, $35 total ($17.50 per run)
npm run eval:settlement -- --live --seeds 2 --years 100 --max-dollars 35 --narrator --output .data/study-phase4.json
# Phase 5 play test: 3 seeds x 100 years, $54 total ($18 per run); open the runs in the viewer afterwards
npm run eval:settlement -- --live --seeds 3 --years 100 --max-dollars 54 --narrator --database .data/settlements.sqlite
# Phase 6: 2 baselines + 2 change-one-founder variants (seat 3), 50 years, $36 total ($9 per run)
npm run eval:settlement -- --live --seeds 2 --years 50 --variant-seat 3 --max-dollars 36 --database .data/settlements.sqlite
```

**Tests:** 81 before this pass, 96 after. The new files are `settlement-people`, `settlement-routes` and
`settlement-study`. The third pass took the suite from 107 to 116, adding `settlement-pacing` and `settlement-century`.
The century file takes about 6.5 minutes and runs in parallel with the rest.

## Pacing and convergence (third pass)

The live phase 3 runs (3 seeds × 25 years on gpt-5.4-mini, $2.67 each) showed a fine cost per call ($0.0044) but about
64 calls a year against the plan's 13, 99.5% of it resident turns, 93% of wakes from threads, and a usefulness tally
that scored 96% of thread wakes as useful. Envelopes paced nothing, runs hit their caps around year 9, and one stopped
at year 8.75 on the 10-second step lease. This pass fixes both. Residents still decide what to talk about and do; the
changes only decide *when* turns happen and when a thread has run its course.

**Converging rounds** (`packages/sim/settlement.ts`, engine rules, scripted and live alike)
- A thread earns another round only when its last round changed its terms: a counter with different terms, which may
  add a party. A new fact (damage, a shortage, a denied withdrawal) reopens a parked thread as before.
- Saying something, or countering with terms already proposed earlier, earns no round. A repeated counter is kept as a
  message and the resident gets feedback. Countering with the terms currently on the table counts as accepting them.
- After a round, parties who answered have given their position. Only parties not yet asked about the current terms
  are still awaited. A non-author's decline no longer sends the thread back to its author; it parks (reopenable), and
  the author can raise it again at their next turn.
- Each thread gets at most one round a season (`thread.lastRound`). A three-round consequential thread spans three
  seasons. Views show `awaitingYou` only for threads due this season.
- Conversation threads (a message with a topic, no terms) and social messages wake no one. Their recipients answer at
  their next call for any other reason, which costs nothing extra. One call still handles all of a resident's
  business: deferred items and conversations ride along with any call that happens anyway.
- **Usefulness tally.** A wake counts as useful only if the turn changed state beyond messages. For thread wakes, that
  means the resident's counter became a new revision or their accept completed an agreement. For other wakes, it can
  also be an initiative taken up, or an heir named.

**Pacing governor** (`seasonAllowance` and `nextGovernor` in `packages/sim/settlement-budget.ts`, `governBusiness` in
`packages/sim/settlement.ts`)
- Each season the server computes an allowance of resident calls. It spreads the era's remaining dollars over the
  era's remaining seasons, at the measured cost per resident call (all of the run's spend divided by its resident
  calls, so world calls are paid for too; $0.006 before the first call).
  - The allowance never exceeds twice the era's even pace, so dollars left late in an era cannot all go to one season.
  - When the run's hard stop is below its allocation (small study caps), it also paces against 95% of what is left
    under the stop, over the run's remaining seasons.
  - Unused allowance carries one season forward, capped at one season's allowance, so a busy season can borrow from a
    quiet one.
- The allowance is recorded in the scene's budget note (`input.budget.allowance`, `exhausted`) and fixed for the
  season, so replay is exact. Scripted runs carry no note and are unpaced; the convergence rules still apply to them.
- Priority business always gets its call: contested threads, succession, handovers, the dying holder's last turn,
  coming of age, the founding turns, and crisis wakes (shortage, denied withdrawal, damage caused by an event).
- When the season's business needs more calls than are left, the governor sheds in this order:
  1. Routine thread rounds wait for the next season.
  2. Consequential thread rounds are capped at 2 a season.
  3. Strategic reviews off the four-year cadence are skipped.
  4. The remaining trigger wakes are deferred. Wakes persist, so they come up at the resident's next call.
- An exhausted era envelope means very thrifty: only priority business is called, and reviews are skipped. A call the
  envelope (with borrowing, reserve, exempt pool and headroom) still cannot pay for is recorded as skipped, and the
  scene goes ahead without it. **Only the hard dollar stop pauses a run.**
- Counters live in `settlement.governor`: allowance (mean, min, max), deferrals (counted once per thread or wake per
  season), thrift seasons, rationed seasons, very thrifty seasons, and reviews moved to the four-year cadence.

**The stall**
- `Simulation` renews a settlement step's lease every second while its calls are in flight, so a slow scene no longer
  pauses at 10 seconds. A viewer's pause or disconnect still removes the lease and stops the scene.
- A queued call refused because the lease was lost is reported as a `viewer` pause, not a provider fault.
- The study runner resumes a run paused for `viewer` reasons at once, and resumes `provider` or `request_cap` pauses
  with backoff (up to 12 tries). The frontier and the ledger's prior attempts keep every received result, so no paid
  call is resent; the report counts duplicate bindings to prove it. A study run ends only at its horizon or its hard
  dollar stop. Settlement runs have no collapse state.

**Study runner**
- `--database` defaults to `.data/settlements.sqlite`, so the threads of a study run can be opened in the viewer
  afterwards. Programmatic callers (tests) still default to memory.
- The report adds the per-year call rate (all calls and resident calls), the governor's numbers, each era's spend
  against what it could spend (`envelopes`), spend by pool, and a century projection at $0.0044 a call
  (`--project-at` changes the rate). It also adds a call-rate gate (15 to 25 resident calls a year).
- The generation and late-cost gates print NOT MEASURED when a run did not reach the eras they compare, instead of PASS.
- `--chatty` runs offline with the live-like fake residents (`chattyResident` in
  `tests/fixtures/settlement-study-agents.ts`), charged about $0.0044 a call.

**Offline measurements** (chatty fake residents, which reproduce the phase 3 pathologies: they restate positions,
repeat counters, open conversation threads and send social messages every turn, and propose shared undertakings on
two turns in three)
- **Before this pass** (old engine, 25 years): 91 calls a year. Thread wakes were scored useful 773 out of 773 times.
- **After, 100 years** (`tests/settlement-century.test.ts`):
  - 2,553 calls, which is 25.5 a year (24.9 resident). That is $11.23 at $0.0044 a call.
  - Every era stayed within its envelope, nothing came from headroom, and there were no pauses.
  - The governor averaged 13.5 calls a season of allowance. It made 30 deferrals and rationed 14 seasons out of 294
    paced, so the cut came from convergence, not starvation.
  - Thread wakes were scored useful 526 out of 2,298 times (23%).
- **After, 50 years with $5 hard stops** (the variant study's caps, 2 baselines + 2 variants): every run reached year
  50 for $3.20 to $3.54. Here the hard-stop pacing binds: 76 to 99 deferrals, and 13.7 to 15.3 resident calls a year.
  A $5 cap for 50 years leaves less than the envelopes would allow.
- The engine's own wall clock offline is about 6.4 minutes a century (full-state scenes). Live time is dominated by
  call latency. Phase 3 took 6 to 11 minutes for about 1,600 calls, so about 2,500 calls a century projects to roughly
  10 to 17 minutes plus engine time.

**Journal performance.** `Journal.emit` used to deep-clone the whole world and diff every register entry for each
event, which made a century of chatty play take tens of minutes and run out of memory. Drafts now copy registers
lazily: an entry is cloned the first time a draft reads it, and untouched entries are skipped by identity in the diff.
The recorded changes, hashes and replays are byte-identical, and the legacy save replay still matches. Closed threads
keep only their last message in snapshots (parked ones keep 6), because transcripts are rebuilt from the journal.

## Live results (2026-11-30, on the Mac, gpt-5.4-mini)

Both studies ran with the pacing pass applied. Total live spend for the whole build is about $16.56 out of the $100
testing budget: $6.75 for phase 3 and $9.81 for these two studies.

**Century, 2 seeds x 100 years, narrator on, $40 cap.** $5.58 for 1,208 calls. Both runs reached year 100 and all
4 eras were narrated.

| Run | Calls | Resident calls/yr | Cost | Min/century | Short years | Traced | Verify |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| baseline 1 | 563 | 4.93 | $2.61 | 17.8 | 0% | 100% | 8.3 s |
| baseline 2 | 645 | 5.76 | $2.97 | 22.2 | 5% | 100% | 14.3 s |

**Change one founder, 2 baselines + 2 variants (seat 3) x 50 years, $20 cap.** $4.23 for 1,049 calls. All four
runs reached year 50. Variants differed from baselines more than baselines differed from each other (distance 0.741
against 0.456), so the change-one-founder gate passes.

Gates, both studies: blended cost per call ($0.0040 to $0.0046), projected century ($1.62 to $2.97 against $16),
wall clock (13 to 22 minutes a century), conversation share (95 to 97% of spend), shortage (0 to 5% of years),
first-decade differences between seeds, late call cost, trace to decision (100% of places and rules) and verify
(1.5 to 14.3 s) all pass.

Two gates fail:

- **callRate.** Residents make 3.8 to 5.8 calls a year against a 15 to 25 target. The governor never deferred,
  thrifted or rationed, so the budget is not the limit: residents simply have less to talk about than the target
  assumed. Runs use about $2 to $3 of a $16 century allowance, so there is room to wake residents more often (more
  trigger kinds, or a lower bar for opening threads) if the society should feel busier.
- **generation4.** Generation 4 makes at least 70% as many decisions as generation 1 in 3 of 6 runs. Century seed 1
  falls to 10.7%, and two 50-year runs sit at 64.5% and 79.7% (one passes). The later generations defer to standing
  rules and talk less. Fixing it means giving heirs their own reasons to revisit inherited rules (succession and
  coming-of-age wakes already exist but are useful only about half the time).

Trigger usefulness in the century runs: founding, ruling and damage wakes were always useful; threads 42%, reviews
39%, stalled 56%, infeasible 21%.

The two studies cannot share a database file: running both at once against `.data/settlements.sqlite` fails with
"database is locked", so pass `--database` for the second one.

## What remains

- **The two failing gates above** (call rate and generation-4 activity). Both are about how often residents choose to
  act, not about cost or correctness.
- **The three recorded starters.** They need live runs of the starter scenarios, exported with `record:settlement`.
- **Viewer.** The viewer branch (`settlement-v1-viewer`) is merged separately by main.
- **Raise a paused run's cap from the UI.** Still API only.

## Judgment calls

1. **Register names.** `World.rules` and `World.projects` already hold legacy data, so the new registers are
   `settlementRules` and `settlementProjects` (plus `settlementEvents` and `rulingTemplates`).
2. **Legacy fields.** Settlement worlds keep the legacy `World` fields empty, with `actors: {}`, so all existing
   plumbing (store, scenes, replay, forks, export) works unchanged.
3. **Founder data.** Founder profiles live on `Run.settlement` and become people records. State keeps only settings
   (years, hazard, voices, script), so the `settlement` scalar that is diffed on each event stays small.
4. **Messages.** Threads keep their last 12 messages in state for views; the full transcript is rebuilt from journal
   events. This reconciles "messages are journal entries" with views that need recent talk.
5. **Seats.** Until extra voices arrive (phase 4), a household's seat holder answers for its other members. Thread
   parties are seat holders.
6. **Shares.** some / most / all mean 25% / 60% / 100%. An access rule lets a household take that share of a store's
   holdings each season; owners are unlimited.
7. **Tiers.**
   - Routine is the default.
   - Consequential applies to rule changes, shared places, someone else's place, claims, counters and added parties.
   - Contested applies to succession or heir roles, and to rule or ownership changes on a place whose owner is dead.
8. **Round endings.**
   - A thread is agreed when every living party has accepted the latest revision.
   - It is refused when the author of that revision declines, or when anyone declines a routine thread.
   - Otherwise it parks when its cap is reached or a round changes nothing.
   - A talk thread with no terms closes as agreed unless someone declined.
9. **Reopening.** Replying to a parked thread reopens it ("raised"), and the other parties answer next round.
   Conditions come from the thread: raised; withdrawal denied and damage for each of its places; shortage for each
   party's household. A shortage does not reopen a thread that already waits on a denied withdrawal.
10. **Conflicts.** Two or more households claiming the same zone, or building where there are too few free slots,
    produce one claim thread. Revision 1 is the first claimant in seat order.
11. **Solo actions.** An action with no affected parties skips consent. Whether it is within the resident's means is
    not knowable until the world names a cost, so a shortfall stalls the project and wakes the sponsor.
12. **Too-small test.** It is a local heuristic: errand words or any digit in the object of a physical verb. Social
    verbs are exempt.
13. **Validator design.**
    - The provider schema keeps effect kinds open on purpose, so the validator in the engine is what enforces
      physics-only effects. That holds for live, scripted and recorded rulings alike.
    - A failing ruling is rejected whole and never cached. It is retried the next season; a second rejection stalls
      the project.
14. **Cache and odds.**
    - **Key.** The object class comes from a local keyword table. Exposure class is sheltered, mild or exposed. Tech
      tier is the number of standing places / 4, capped at 3.
    - **One call per key.** Projects with the same key share one call per scene.
    - **Local adjustment.** Skills move up to 12 points into success, an offer adds 0 to 4, and repairs lose up to 10
      for poor condition. Capacity scales 0.9, 1 or 1.1 with the offer.
15. **Economy.** Forage per person per season is 0.8, 1.3, 1.5 and 0.4 (spring to winter), with field harvest
    multipliers of 0.5, 1, 2 and 0. A household keeps at most 2 × members + 2 food; the rest goes to stores it owns or
    spoils.
    - A flood carries off the stored harvest of households whose fields it damages. This is how the fixture's "poor
      harvest" happens.
    - A shortage wakes the household's seat holder only when it starts, not every short season.
16. **Damage and maintenance.**
    - Damage chance is severity × exposure × 10 × (1.6 − condition) percent, capped at 95. High ground (exposure 0) is
      immune to floods.
    - Maintainers: when several households build, a household other than the sponsor's maintains; otherwise the
      sponsor's does, under the build thread. Upkeep costs 1 timber a year, and a lapse is recorded in the history.
17. **World-turn schedule.** World turns fall in year 0, every even year, and odd era boundaries. That is 52 per century
    rather than the plan's 54, because coincident boundaries merge.
18. **Clock and limits.** `world.minute` counts seasons (year × 4 + season), the horizon is years × 4, and the scene
    limit is 9,000. The API's revision validation was raised to match.
19. **Ledger columns.** The new `reasoning` and `bucket` columns are added without bumping `user_version`, so the
    database still opens in older builds.
20. **Legacy shapes.** They keep their 16 KB cap and old reservation formula, so legacy behavior is identical. A
    per-call lane gives settlement calls concurrency 4 while the legacy default stays 2.
21. **Installation allowance.** Creating a live run whose cap exceeds the remaining installation allowance opens a new
    allowance period that covers it. A new period also resets the installation request count.
22. **Budget.**
    - **Headroom.** The default hard stop is $25 (raised from $20). The $7 between the $18 allocation and the hard stop is an overshoot margin, not spendable. Raising a run's cap above
      $25 makes the excess available once the envelope, borrowing and reserve are empty, and that is how a paused run
      resumes.
    - **Crisis calls.** These are resident turns for contested threads, and world turns while a household is short.
    - **Exempt calls.** Turns whose reasons mention succession or an heir.
    - **Overshoot.** The planner checks an estimate before each call. Parallel calls can overshoot an envelope slightly;
      the hard stop is still enforced in `reserve()`.
23. **Thrift.**
    - A party's standing stance on a verb is their last accept or decline on that verb; proposing an action counts as
      agreeing to its verb.
    - Season batches stop after at most 8 seasons.
24. **Fixture seed.** The scenario seed (`grain-3`, now `grain-14` after one-round-a-season moved scene numbers) was chosen so the rolls give the intended beats. The story is
    sensitive to rolls, and rolls follow record ids, which include scene numbers. Batching changed those, so the seed
    moved from `grain-2`.
25. **Read routes.** `?year=` resolves to the last scene at or before that year. A place's linked threads are ranked by
    rounds, parties, tier, reopenings, charge, and whether the thread built the place or set its rule.
26. **Smaller rules.** Teaching gives the learner max(own level, teacher's level − 1, 1). A newcomers event adds a
    household without a seat.

27. **Hard stop.** The default per-run hard stop is $25 (Swarit raised it from $20). The envelope plan is unchanged,
    so $7 sits above the $18 allocation as an overshoot margin. It is not spendable by default, so early eras cannot
    eat into later generations' share; raising the cap above $25 releases it.
28. **Consent with extra voices.** A thread waits on living seat holders, anyone who has answered, and adults whose
    voice can still be called. When the voice cap is spent, or the flag is off, a named adult's seat holder answers
    for them. A round with no calls settles threads that wait only on people who cannot be called.
29. **Extra voices scope.** The plan limits voices to threads "about inheritance, a rule, or a place they use". The
    engine gives a voice to any adult named in a consequential or contested thread's terms. The tier already
    captures rules, shared places and successions.
30. **Who may initiate.** Seat holders, plus a youth on their coming-of-age turn. Extra voices only reply. An action
    proposed by someone without a seat also needs their seat holder's consent, except moving out.
31. **Seat words.** Role actions are free text, so "heir" and "seat" in the object (and an optional seat id) mark a
    seat action, and keeping words mark upkeep. The words are listed in the resident instructions.
32. **Demography numbers.** Yearly mortality is 3% under 1, 1% under 5, 0.4% under 50, 1.2% under 60, 3% under 70,
    8% under 80 and 20% above. Hunger raises it by up to 2.4 times for the young and old and 1.2 times otherwise, and
    having no carer raises it 1.5 times. Births run 25% a year per couple, times 0.3 to 0.7 with hunger and 0.35 when
    crowded. Departures take 20% of young adults under heavy hunger and 10% under crowding. These are first guesses;
    none of them was tuned to make a story happen.
33. **Last turns.** A dying holder's last call, and a youth's coming-of-age call, draw on an exempt allowance of 50 a
    century (counted in `settlement.exempt`). Past it, a holder dies without a last call; their latest handover words
    still pass on.
34. **Narration timing.** The narrator for era N runs in the first season scene of era N + 1. A run with the narrator
    on gets one extra scene at the horizon for the last era.
35. **Fork at scene 0.** A founder or hazard change at scene 0 also updates `Run.settlement`, so the setup shows the
    edited founder. The change itself still applies in scene 1.
36. **Study caps.** `--max-dollars` is split evenly into per-run hard stops. A run that reaches its stop pauses and is
    reported with its partial years; projections scale from the years it reached.

37. **Governor classes.** Founding turns count as priority, because without them a run whose cap is below its
    allocation would never start. Damage counts as a crisis only when an event caused it; wear-down damage is a
    trigger wake.
38. **Allowance unit.** The allowance counts resident calls, priced at all spend over resident calls. World rulings
    and world turns are not rationed (they are 0.5% of spend) but are paid for inside that price.
39. **Consequential cap.** Two consequential thread rounds a season once the allowance is short. It is a first guess,
    like the demography numbers.
40. **Inbox.** A turn now clears only the inbox messages it saw in the snapshot. Before, a message delivered earlier
    in the same round was wiped before it was read.
41. **Rule change text.** "After a shortage" now also applies when the place saw a denied withdrawal in the past year,
    since a converged dispute can settle a season after the shortage itself.
42. **Version.** `settlementVersions.rules` was `3` for this pass. Saves recorded with the earlier rules replay under the old
    pacing and will not verify against this engine. Since settlement-v4 day 1 the live engine is rules `4`, and
    rules `3` saves replay through the frozen copy in `packages/sim/settlement-r3/`. `packages/sim/settlement-engine.ts`
    dispatches on `settlement.versions.rules`. See `docs/hardcoded-rules.md` for the module split and the laws file.

## Hardcoding kept, and why

- **Four seats.** The plan fixes four decision-making seats. Who holds them, how they pass and whether they stay
  empty are resident decisions.
- **The succession default** (`rule:succession`). Someone has to hold a seat when no heir is named. It is recorded as
  a world fact and residents can replace it.
- **Default keeper.** When several households build, a household other than the sponsor's keeps the place (the first
  pass's rule). Otherwise the sponsor's household keeps it. Residents can reassign it with a keeping role. This
  default could become "the sponsor's household" if a live run shows the other-household default skewing stories.
- **Demography and economy constants** (forage, harvest, upkeep timber, mortality, births). These are physics and
  bookkeeping.
- **Keyword tables** for object classes, the five-year test, and seat and keeper words. They classify free text; they
  decide nothing.
- **Fixtures.** The grain-store script and the generic study agents exist only for tests. No engine rule was tuned
  for them. The grain-store story still plays identically, because births and deaths in its 8 years do not touch its
  beats.

## Problems found in the plan

- The plan names the new registers `rules` and `projects`, which collide with existing `World` fields (see judgment
  call 1).
- "54 world turns per century" double-counts era boundaries that fall on even years; the schedule gives 52.
- Raising the 2,400-scene limit also needs the server's revision validation changed, because the route schemas
  hard-code it.
- Applying the 40 KB cap and the bytes / 3.5 reservation globally, as written, would change legacy behavior, so they
  are limited to the new shapes.
- "Solo actions within the resident's own means" cannot be checked before the world names the cost (judgment call 11).
- "Messages are journal entries, not copied into every snapshot" conflicts with views that must show recent thread talk
  (judgment call 4).
- Thrift's "standing stance" is undefined (judgment call 23). So are "settlement-threatening event" for the crisis
  reserve and how raising the cap refills an exhausted envelope (judgment call 22).
- Flood exposure alone rarely produces the denied withdrawal the vision describes. The economy needs perishable food
  and an explicit harvest loss to make the year-13 story possible (judgment call 15). Phase 3 tuning should revisit
  this with real play.
- Opening a new allowance period to raise the installation cap also resets the installation request count, which the
  plan doesn't mention.
- "Parked threads are inherited by heirs" and the maintainer-death trigger depend on phase 4's people model. They
  cannot meet the phase 3 trigger list on their own.
- Phase 3's live gate allows $8 for 3 seeds x 25 years, but the plan's own estimate is $3.50 to $4 per 25 years, or
  $10.50 to $12 for three. Each run gets $2.67 under the study's even split, so runs may pause before year 25. The
  report then projects from the years reached.
- "Generation 4 makes ≥ 70% as many decisions as generation 1" cannot be measured in one century if generation 4 is
  barely adult by year 100. The report falls back to the last era against the first.
- An extended horizon with flat per-era envelopes ($3.50 x 12 for 300 years, plus a scaled reserve) needs a hard stop
  far above $25. The default stop scales with the horizon, capped at the $100 installation maximum.
- "Births and deaths tied to food, housing and care" leaves open who forms a couple. Here couples must share a
  household, so marriage-like moves are a resident decision (joining a household).
