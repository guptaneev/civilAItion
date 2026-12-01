# Play-test: run 283fcdc1 "Study: baseline study-1" (year 76)

Played on 2026-11-30 against a read-only `VACUUM INTO` copy of `century2.sqlite`, served with no API key
(API 4351, UI 5191) and driven with Playwright (1440x900, deviceScaleFactor 2). Screenshots are in
`test-results/play-test/`.

**Note:** the run did not finish. It is **paused at its spending cap** ($14.91 of $15.00, `pause: spend_cap`,
`complete: false`) in year 76 of a scheduled 100. The viewer says this clearly ("This attempt would exceed the run's
dollar cap"), but the first screen is taken up by the cap-raise form.

## The story this society tells

River bend begins with four founding households (Ari, Bryn, Cato and Dara). In the first season Ari and Cato both
claim the dry **high ground**. Cato refuses to let any one household own it, and Ari will not drop the claim. The
dispute (thread:15:1, 19 messages) runs from **year 1 to year 26**. It ends only after Ari's partner Tam has died
(year 2) and the next generation joins in: Bryn, Joss and Lio sign a plain "shelter only, each household keeps its own
stores" wording. That sentence becomes the society's constitution. It is set in year 9 (thread:80:1, proposed by
Cato), restated in years 10, 11, 20, 25 and 40, and it outlives everyone who wrote it. In year 40 Mira (Cato's
daughter) tightens it so that nobody changes the shelter or food store until "the adults of Cato's household speak
plainly first". The settlement's culture is household self-reliance and careful wording about who owns what. People
almost never pool anything.

What decided the politics was **demography**, not debate. Ari's household died out: Ari died in year 31, and Nell,
Ari's daughter, had moved into Cato's household. Bryn's children Kayr and Raar also married into Cato's household. By
year 76 **Cato's household has 35 of the 61 living people, 2 of the 4 seats and 15 of 25 stores**. Ari's old seat
passed Ari → Nell → Ulos → Kayr. The last two handovers were the engine's "oldest adult of the household" default, not
anyone's decision. Bryn's line (9 people) and Dara's line (17) stay small and keep their own stores. Dara's household
writes most of the warm customs, such as the pre-winter household check-in (year 22) and "teach healing to one
another so no one carries the work alone" (years 43 and 75).

On the ground it built shelters and food stores: about 40 standing places, nearly all "More shelter for X's household"
or "Food store". The one invention arrives late. In year 67 Fencal builds "a place of my own", the world writes the
**Basic workshop** kind and a new **tools** resource, and a Repair corner (year 67) and a Workbench (year 70) follow.
The people who mattered were **Cato** (the high-ground hold-out who wrote the founding rule), **Mira and Nell** (the
second generation who kept and re-worded it and taught farming and carpentry to many people), **Kayr** (Bryn's son who
became Cato's household's second seat) and **Weneln** (Dara's line, seat-4 holder for 30 years and the most-taught
person in the run).

## Where it meets the vision

- **Buildings have location, purpose and history.** Place history for "Second dwelling for Cato's household"
  (place:5:2) covers its year-0 solo plan, the world ruling with odds and roll, years 1–3 of upkeep lapsing for lack of
  wood, a failed repair in year 4, the access rule in year 9 and every re-wording, and "Upkeep lapsed: Cato, who kept
  it, died" in year 40. The Workbench shows "Maintained years 70 to present by Cato's household under the agreement in
  'build workbench'". This is the strongest part of the build.
- **You can click back to the conversation.** Eras → "Read the thread" opens the 25-year high-ground dispute with every
  message. Ari's "I won't press the high ground claim while Cato's household still holds it" (year 3) explains why
  Cato's household holds the high ground. The jump-back from the year-50 map to the year-1 argument works.
- **Children grow up, learn from founders and inherit seats.** Five generations, 75 births and a full "who taught whom"
  ledger (for example Cato taught Mira farming in year 12, Mira taught Nell in year 19, and Nell taught Peran carpentry
  in year 30). There are 9 seat handovers, mostly to named heirs.
- **Politics exists and is legible.** Story beats flag "Power concentration: Cato's household holds 2 of 4 seats" and
  "15 of 25 stores", contested claims (Noros vs Arosn, year 75), and amendments to inherited rules by third-generation
  residents (Galinn in year 47, Fenul in year 75).
- **The world writes its own content.** There are 6 world-written kinds, a tools resource, and codex revisions with
  reasons (for example the year-4 "repair treadmill" correction that lowered dwelling wear).
- **Jumping 50 years works.** The slider moves to year 50 (33 places, 35 people) and to year 76 (42 places, 61
  people), and the seat holders and households change with it.

## Where it falls short (ranked by importance)

1. **There is very little story for 76 years and a $15 spend.** Of 790 threads, 340 are `teach` and 290 are `talk`.
   There are 61 builds, 31 repairs and 22 rule-sets, and **0 trades, 0 feasts and 0 schisms**. Only 3 threads were ever
   refused. Moments at year 50 and year 54 are mostly "Thread agreed: teach masonry" repeated 5 to 8 times. The
   Workbench has **8 identical parked "repair workbench" threads in year 75**. Masonry level 1 is held by 46 people.
   Skills never pass level 3, so the children learn but never surpass the founders, and no new skill appears.
2. **The world adds no spice after year 41.** There are 12 world events, all in years 0–41, all mild river weather,
   with none in the last 35 years. There is no flood, fire, famine, raid or arrival. The vision's "maybe it collapses,
   maybe it's fine" never happens, so nothing forces later generations to decide anything new. Era 3 (years 50–74)
   counts **0 events and 0 abandoned places**.
3. **Too few households, and too many clones in them.** 61 people live in **3 surviving households** (one of 35
   people). No new household ever forms, and partnering moves people between the founding houses. Values and
   temperaments are recombinations of the founders' four sets: Kayr is "fair dealing / blunt and loyal" like Bryn, Pell
   is "feeding his children / stubborn" like Cato, and 35 people have no values at all. One record repeats a value
   ("independence/fair dealing/independence/…"). The name generator collides: **14 duplicated names**, including two
   Kavers who partnered and left together in year 69, two Fencals who left in year 69, and three Calcals. The people
   list reads "Kaga, Kaga, … Pekan, Pekan, … Linda, Linda". Power moved by headcount and the default succession rule,
   not by any choice someone made.
4. **The map does not show what changed.** At year 50 and year 76 the map looks almost the same (screenshots 02 and
   03). Every building is the same yellow box with labels like "Food store" or "More shelter for the household". With
   6 "Food store for Dara's household" labels and 10 "More shelter …" labels you cannot tell what anything is, and the
   workshops (the run's only invention) do not stand out. Villagers gather in a ring around one place. Names stay at
   the request's wording ("Place of Cato's household's own", "Dry corner for the children"), which is charming but
   never becomes a proper name.
5. **Moments do not bring anything to life.** A moment is three to six beige pawns on a flat strip with a caption. On
   the build moment the pawns overlap the house and the caption overlaps the pawns (screenshot 15). The animation is
   not on the low-poly map, and the map does not move to the moment's place or season. Thread moments label "Thread
   agreed: teach masonry" as **dispute** and "Completed: masonry" as **Gathering** in the player but **teaching** in the
   list. A "masonry completed" moment does not say who taught whom.

Other issues:
- Era summaries rank by significance with earlier years winning ties, so **era 3 (years 50–74) only describes years
  50–56**. The narrator says "From years 50 to 56…" and never mentions the year-67 workshop or the new tools resource.
  The ranking should boost a place that is first of its kind.
- Rule churn adds noise. place:5:2 lists 7 "Access rule changed" entries whose text differs only by "The" or a curly
  apostrophe. Story beats count these as "amendments".
- The opening line of thread:80:1 says "(… may take all of its stock each season)" while the rule's own wording says
  "No household may take another household's stock". The compiled terms and the prose contradict each other.
- Story beats do not follow the year slider. At year 50 the beat list still starts with year-76 beats. That may be by
  design, since it is a whole-run timeline, but it reads as stale.
- The first screen of a finished or paused run is all controls (Play, scene history, cap form, observation window).
  The map is below the fold.
- History lines say "1 seasons" (World ruling: 1 seasons, 3 wood…). That text comes from the engine
  (settlement-economy.ts), so I left it alone.
- The run stopped at year 76 of 100 because of the cap. The "observation window: scheduled to end year 100" text does
  not say that the cap ended it.

## Viewer and read-side fixes made (no engine files touched)

1. **Story beat "A agreement still stands after everyone who made it is gone."** The text was ungrammatical and did not
   say which rule. It now names the rule, for example: *The agreement "Shared high-ground shelter is for shelter access
   only. Each household keeps its own…" still stands after everyone who made it is gone.* Changed in
   `packages/sim/settlement-beats-read.ts` (`outlived()`).
2. **People who left showed "age 38" in the family tree as if they were alive.** Seven people (two Kavers, two
   Fencals, Ista, Linel and Datan) are now shown as "left 69" and so on. `settlement-read.ts` now exposes `left`, the
   optional field was added to `PersonSummary` in contracts, and `PeoplePanel.tsx` displays it.
3. **The household list showed only one seat for a household holding several.** Cato's household read "seat-1" while
   the beat said "holds 2 of 4 seats". It now reads "seat-1, seat-3". The optional `seats` field was added to
   `HouseholdSummary`, and `settlement-read.ts` and `PeoplePanel.tsx` were updated.
4. **The headline "4 households" counted Ari's household, which has died out.** It now reads "3 households (1 died
   out)" (`PeoplePanel.tsx`).
5. **Era numbering clashed.** The narrator titles were 0-based ("Era 1: …" for years 25–49) while the slider is 1-based
   ("Era 2" at year 25). The era headings now read "Era N · Years …", and the narrator's own "Era N:" prefix is removed
   (`EraSummaries.tsx`).
6. **The thread header said "1 rounds" for a dispute argued over 25 years.** It now reads "years 1 to 26 · 19
   messages", and the thread lists use singular and plural correctly (`PlaceHistory.tsx`).

Typecheck is clean. The tests settlement-viewer, -viewer-live, -v4-viewer, -people, -gates, -routes, -play and
-w5-consistency all pass (93 tests).

## Best screenshots

- `test-results/play-test/02-map-year76.png`: low-poly settlement at year 76
- `test-results/play-test/13-thread-high-ground-dispute.png`: the 25-year high-ground dispute thread
- `test-results/play-test/09-people-year76.png`: seats, succession chains and the lopsided households
- `test-results/play-test/04-place-cato-second-dwelling.png`: a place's history with rulings, rolls and upkeep

Others: `01-year76-overview.png`, `03-map-year50.png`, `05`–`08` (place histories), `10-eras.png`, `11-codex.png`,
`12-moments-year50.png`, `14-moment-early.png`, `15-moment-build-winter-shelter.png`, `16-story-beats-fixed.png`.
