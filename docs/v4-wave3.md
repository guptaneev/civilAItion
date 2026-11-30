# settlement-v4 wave 3: what the post-wave-2 live runs showed

Two seeds ran for about 25 years on gpt-5.4-mini, costing $5.91. The data is in `/private/tmp/claude-501/-Users-neevgupta-Projects-civilizAItion/74719189-8fdc-4089-b8a4-3a2f6b11b14d/scratchpad/live25b.sqlite` (with `.log` and `.json` beside it). The ground rules in `docs/v4-streams.md` still apply.

## Better than before
- **Resident choices vary more.** Initiatives fell into 16 effective clusters, against 5 before.
- **Agents differ from each other.** Temperament matters in 89% of comparable cases, and initiatives cite the resident's own values 97% of the time.
- **Social behaviour emerged.** There were land-sharing agreements, a schism, power concentration and contested claims.

## The society starves, and the cause is in the engine
- **Shortages.** One run was short of food in 97% of years, the other in 100%. Food per person fell to 0.08–0.22, and run 1 collapsed to households of 1, 1, 0 and 1 people.
- **No food producers.** The world wrote no kind that produces anything. Every kind has `outputs: []` (camps, stores, shelters), so the only food is wild gathering.
- **Labour went to stores.** Residents set labour plans like `[{target: food, share: some}, {target: place:28:1 (a food store), share: most}]`. Working at a store produces nothing, but `labourOptions` lists places as targets without saying what working there yields. The residents sent most of their hands to idle buildings and starved.
- **Corrections hit the wrong thing.** The monitor fired 24 breaches with "corrected: true", but the world revised the wrong things: the food store's kind and the reeds resource. "Food per person" breaches got corrections that never touched food production.
- **Founding fell back to presets.** The founding call never ran in studies, because the study runner bypassed `found()`; that is fixed now. Every run used the preset numbers (E23 fallback).
- **Teaching was broken.** Every teaching ruling was rejected, because the validator refused the `skill` effect that targets a learner. That is fixed now (`settlement-world.ts`) and needs a regression test.
- **The wall clock is far too slow.** A century takes 73–113 minutes, against a target of 45 or less. Residents now run at low or medium reasoning effort (A14), and a batch is only as fast as its slowest call.
- **The echo gates misfire.** They counted "winter food store" × 39 as *prompt* echo, when residents were naming an existing place they were repairing or using.
- **Agreements duplicate.** About 4 near-identical "Joss and Dara keep using the grove-edge together" agreements appeared. Most agreements compile to "empty": they are vague and leave nothing to enforce.

## Principles (unchanged)
The world decides physics, and residents decide social life and work. The engine only applies their decisions. Laws are fixed, labelled and justified. A "law of the world" may guarantee that the place the founders arrive at is survivable with effort, the way real places are. It may not decide what anyone builds.
