# settlement-v1: build notes

`settlement-v1` is the new long-run engine from `plan-v2.md`. In this engine residents choose society-scale actions,
a world agent rules on the physics of each action, and conversations run in tiered threads apart from the season
clock. The first pass covered phase 1, phase 2 and the offline parts of phase 3; the second covers phase 4, the phase 5 and 6
backends, the study runner and the narrator call path, all offline. It made no live model calls and spent
nothing. Every test uses scripted agents or a fake OpenAI transport.

Legacy engines (emergent, chronicle, founders `society: 'v3'`) are unchanged. `tests/legacy-saves.test.ts` replays a
founders v3 save that was recorded at commit `2d4fe74`, before this work began, and checks that its scenes, states and
final hash still match.

## Run the grain-store scenario

```sh
npm run scenario:grain-store          # readable report
npm run scenario:grain-store -- --json
```

The scenario uses seed `grain-3` and runs for 8 years. Its founders are edited: Ari, Bryn, Cato, and Ilse, who replaces
the default fourth founder Dara and has different values and skills. It plays offline in under half a second and
verifies its replay. The report walks back from the raised grain store:

- year 0: Ari proposes the store with Bryn (a routine thread). Bryn accepts, and the build starts with an owners-only
  access rule. The world ruling gives 70% success; the roll is a success.
- year 0: Cato and Ilse both claim the river meadow. The conflicting claims become one consequential claim thread,
  Ilse counters with a split, and Cato accepts.
- year 2: Cato asks for access to the store. Ari counters and Bryn declines over three rounds, so the thread parks with
  reopen conditions.
- year 4: a flood (a world turn within the event budget) damages Cato's low field, while the store on high ground is
  untouched. Cato's withdrawal from the store is denied, which reopens the parked thread. Ari and Bryn accept, and the
  access rule changes "after a shortage".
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
- **Thrift mode.** It starts when an era has spent 80% of what it has.
  - Routine threads close with no call when a party's standing stance already agrees.
  - Consequential threads cap at 2 rounds.
  - Strategic reviews move to every 4 years.
  - The server reads thrift from the ledger and records it in the scene input, so replay is exact.
- **Pause and resume.** A live run pauses at a budget boundary, keeping already-paid results in the frontier, and
  resumes after the cap is raised.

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
`settlement-study`.

## What remains

- **The live gate runs** above. None has been run; no model was called in this pass and nothing was spent. The
  economy, demography rates and the fixture agents' behavior are untuned against real play.
- **The three recorded starters.** They need live runs of the starter scenarios, exported with `record:settlement`.
- **Viewer.** The viewer branch (`settlement-v1-viewer`) is merged separately by main.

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
24. **Fixture seed.** The scenario seed `grain-3` was chosen so the rolls give the intended beats. The story is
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
