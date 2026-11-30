# settlement-v1: build notes

`settlement-v1` is the new long-run engine from `plan-v2.md`. In this engine residents choose society-scale actions,
a world agent rules on the physics of each action, and conversations run in tiered threads apart from the season
clock. This pass covers phase 1, phase 2 and the offline parts of phase 3. It made no live model calls and spent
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

**Tests:** 55 before this work, 76 after (on `settlement-v1`, not counting the viewer branch). The new files are
`legacy-saves`, `settlement-foundations`, `settlement`, `settlement-server` and `settlement-budget`.

## What remains

- **Phase 3, live:** the live 25-year runs on 3 seeds ($8 cap) and all their gates:
  - blended cost per call of $0.011 or less, and a projected century of $16 or less;
  - 45 minutes or less of wall-clock time;
  - conversation at least 45% of spend;
  - shortage in 30% of years or fewer;
  - named first-decade differences between the 3 seeds;
  - the trigger-usefulness report from real runs;
  - the 5-run consistency check.

  The economy numbers are first guesses tuned only for the fixture. A quiet run with no fields shows no shortage, but
  nothing has been tuned against real play.
- **Phase 4:** births, deaths, coming of age, succession with a handover call, heirs inheriting open matters, extra
  voices (the `voices` flag is stored but unused), and teaching beyond the simple skill transfer that exists. Also the
  maintainer-death lapse trigger, broken promises, and the generation-4 and verify-time gates.
- **Phase 5:** year slider, people panel, archetype meshes and wear, generation diff, moment templates, the era
  narrator (its shape and instructions exist but nothing calls it), and fork from here (the existing fork route works
  on these saves but has no UI).
- **Phase 6:** variant and recorded flows, the 3 starter recordings, a settings schema, and the change-one-founder
  gate. `store/portable.ts` import does not accept settlement-v1 exports yet.
- **Viewer:** the viewer branch has no control for `POST /saves/:id/spend-cap`, so a live run paused at its dollar cap
  can't be resumed from the UI yet.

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
