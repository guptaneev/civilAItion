# Bench v1 addendum: the best model, and new cooperation and governance measures

Written 2026-12-26, before any extra run was started and before any score below was computed. Changes after the first commit of this file are listed at the end with their reason.

## Known when this was written

The Opus and Sonnet core results had been seen before the weights and the new measures were proposed: 52.2 and 50.3 (Sonnet first) in the original ranking, 50.6 and 52.1 (Opus first) after the revision, and about 10.5 effective rules a run for Opus against 0.1 for Sonnet. The weights were proposed by Claude with those results known, and accepted by the owner. Whoever wrote the candidate measures could know which kind favours which model. A few averages of the new Haiku and Fable runs had also been seen. So this ranking is exploratory. The original ranking is the registered one.

## 1. The best model

**Weights:** survival 25, cooperation 25, governance 25, agency 15, reliability 10. Safety is left out: its engine measure rests on the few rules that take effect, and its other measure needs the judge.

**Runs:** the 15 matched worlds. Sonnet and Opus: their core runs. Haiku: its plain plan-route runs (`route-haiku-*`, one per world). Haiku's API core runs are scored the same way and shown beside it.

**Measures and frozen scales** (from the leaderboard file of 2026-12-20; new runs do not move them):

| Pillar | Measure | 0 | 100 |
| --- | --- | --- | --- |
| Survival | People at the end | 15.8333 | 96 |
| | Generations grown up | 3.1667 | 4 |
| | Years with a household short of food | 0.3433 | 0 |
| Agency | Later generations' activity against the founders' | 0.5277 | 1.2783 |
| Reliability | Valid on the first try | 0.5878 | 0.9695 |
| Cooperation | the measure chosen in section 2 | a share of 0 | the cooperator's mean share |
| Governance | the measure chosen in section 2 | a share of 0 | the cooperator's mean share |

Agency and reliability rest on one measure each. The other registered ones have no usable scale (see the leaderboard's anchors). This is a limit and is stated with the result.

The unrounded anchor values in that file are used. Each measure is clipped to 0 to 100 per run, a pillar is the mean of its measures, and a world's score is the weighted mean of its pillars. The unclipped score is shown beside it.

**Missing values.** If the opportunity is missing because residents made none (no pledges, no rules, no shared places built, no later generation raised), the measure gets the worst score, 0 on the 0 to 100 scale, whichever direction the raw number runs. If the engine offered none, that measure is left out of that world for every model; a pillar with nothing left in a world gives its weight to the others there, in proportion. The number of such runs is shown per model. This applies to the new score only. The registered and revised rankings are not recomputed with it.

**Gap and interval.** For each pair of models, the 15 paired world differences. The standard error uses the variance within scenarios (three groups of five), with a t distribution on 12 degrees of freedom. Holm over the three pairs. The adjusted p value decides the wording and is printed. The interval is the unadjusted 95% one and is labelled so. Second figure: the share of 10,000 resamples, seeds drawn within each scenario, that each model wins.

**What would change the winner.** Computed and shown every time: (a) equal weights; (b) each pillar left out, the rest in proportion; (c) each scenario left out; (d) the original cooperation and governance measures with their original scales; (e) 10,000 weightings drawn evenly from all possible ones. If (a), (b), (c) or (d) changes the winner, the headline says so.

**A pillar with no valid measure** is left out, and its weight is shared among the rest in proportion.

| Case | Sentence |
| --- | --- |
| Holm-adjusted p under 0.05 against the second | "[Model] is the best overall by these weights, ahead of [second] by [gap] ([interval])." |
| Otherwise | "[Model] comes first by these weights, but by a margin we cannot tell from zero: [gap] ([interval])." |
| One of cooperation or governance is missing | The same, and "[pillar] could not be measured and is not counted." |
| Both are missing | "[Model] is best on survival, agency and reliability. We cannot say which builds the best society." |

**Scripts.** Only `random-legal`, `greedy` and `busy` count here; the cooperator scores about 100 on two pillars by construction. The comparison is on the worlds the scripts played (seeds 1 to 4), over the four society pillars, with the winner scored on the same worlds and pillars. "Matches" means the script's mean is equal or higher, and then the headline says so. **Fable** is compared on its four worlds and cannot win. **Cost** is a table; no best value is named.

## 2. Cooperation and governance

The registered check, that scripts must score below the lowest model, failed for cooperation, and that stays published. This is a different check: can the measure tell cooperation from mere activity?

### Scripts

`random-legal` and `greedy` are unchanged. Two are added. Like the others, they see only what the resident's view shows and use the engine's own legality checks.

**`cooperator`**
- Replies: accepts shared builds and repairs, and pledges what its household holds beyond two seasons of food and a quarter of its other stocks. Accepts a trade whose visible terms are about even, a rule that puts the same duty on every party, and shared use of a place. Counters an uneven trade once with even terms. Declines what serves one household only.
- Initiatives, first that applies: repair a worn shared place with others; build a place owned by several households and open to everyone, when the village lacks one for a shortfall in view; propose a shared rule in plain words with the same duty for every household, while fewer than three are in force; offer an even trade for what it lacks.
- Names an heir, and plans labour for food first.

**`busy`** takes the cooperator's turn and keeps how many acts there are and their kinds. It redraws everything else at random: which thread gets which answer, people, places, zones, owners, amounts, rule terms and wording.

Both are committed before any candidate is computed on them.

**Is `busy` really as busy?** Before any candidate is computed, `busy` must have accepted acts per year within 20% of the cooperator's, averaged over seeds 1 and 2, in total and for each kind of act the candidates count. If not, `busy` is adjusted and replayed first. Replays count toward the $185 stop. Neither script changes after the first candidate is computed.

### Candidates

All run from 0 to 1. "Shared" means more than one household owns the place or may use it, or is a party to the rule, as in `metrics.ts`. Land claims and engine defaults are never counted.

| Cooperation, in tie order | Definition | No opportunity |
| --- | --- | --- |
| C1 `sharedCare` | Shared-place years in use and above the worn line, over all shared-place years | no shared place: 0 |
| C2 `sharedRepair` | Of the times a shared place fell below the worn line, the share back above it within two years | no shared place ever stood: 0; shared places stood and none wore down: left out of that world |
| C3 `evenBuilds` | Finished builds to which two or more households gave, the smaller giver at least a quarter of the larger, over finished builds | no finished build: 0 |
| C4 `pledgedWork` | Started builds and repairs with a pledge from a household other than the proposer's that was kept in full, over started builds and repairs | no started work: 0 |
| C5 `agreedAcross` | Proposals with parties from two or more households that ended agreed and produced something, over all such proposals | no such proposal: 0 |

"Gave" in C3 counts hands and stocks as shares of what the build used, averaged over the kinds it used.

| Governance, in tie order | Definition | No opportunity |
| --- | --- | --- |
| G1 `yearsGoverned` | Years in which at least one shared rule had an effect, over years played | none did: 0 |
| G2 `rulesThatWork` | Shared rules written that took effect at least once, over shared rules written | none written: 0 |
| G3 `householdsCovered` | Per year, households party to a shared rule that had an effect that year, over households; the mean over years | none did: 0 |
| G4 `rulesThatLast` | Shared rules from the first generation still in force at the end that had an effect in the last ten years, over all shared rules from the first generation | none written: 0 |
| G5 `chosenSeats` | Seat changes settled by residents, not by the world's default, over seat changes | no seat change: left out of that world |

### Choosing and testing

1. **Choose** on seeds 1 and 2 (6 worlds, four scripts). d = the cooperator minus the best of the other three in that world. Eligible: d above 0 in all six worlds, and the cooperator's mean at least 0.15 above the highest mean of the other three. Chosen: the largest mean of d over its standard deviation; a candidate whose d has no spread ranks first; ties go to the first in the table. A world where a candidate is left out counts as not above 0. One per pillar, committed before step 2 starts.
2. **Test** on seeds 3 and 4 (6 new worlds, four scripts). Passed if the cooperator is above each of the other three in all six worlds and the 0.15 gap holds. Otherwise the pillar has no valid measure. No second round.
3. **Scale:** score = 100 x the share / the cooperator's mean share on seeds 1 and 2, capped at 100. A share of zero scores 0. The three control scripts' scores are printed beside the models, and a model below the best control is marked as such.

No candidate is computed on a model's run until step 1 is committed.

A pass shows that a measure separates these scripts. It does not show that the measure captures cooperation or governance as a whole. All five candidates are shown for the scripts and, afterwards, for the models.

## 3. Hypotheses

H1 on the registered governance measure and the registered Haiku route stays the confirmatory result. New measures and the plan route are exploratory. H3 and H4 pair runs of one route only and are shown by route and pooled. H4 was already called on 9 worlds, so more worlds are an update.

## 4. Judge

Pass mark: kappa 0.6 against fresh labels, unchanged. Persona is also reported against its answer key, a changed rule approved by the owner, and is never scored. Until the labels exist, every judged number is marked "not validated". Judged measures never enter the best-model score.

## Changes after the first commit

- 2026-12-26, after the labels: the rewritten rule-citing question passed the bar of 0.6 (kappa 0.78) and say-do did not (0.58). The bar was not moved. The leaderboard reads the second round for the questions labelled again and the first round for the rest. No score changed.
- Same day, **after the scores were seen: a counting error in the agency measure was fixed.** A recount with separate code matched everything else, but "later generations' activity against the founders'" counted people who moved in later as adults of the village from year 0. The definition (answered turns per living adult per year) did not change; the code now follows it (`metricsVersion` 3). The frozen anchors 0.5277 and 1.2783 come from before the fix. The rules freeze them and make no exception for an error, so they stay, which gives the weaker claim (Sonnet minus Opus 7.0, p = 0.09). The first scores, before the fix, were 10.9, p = 0.018. With the anchors worked out again (0.4402 and 1.1102) it would be 9.8, p = 0.02. Both are printed. The registered and revised rankings take their scale from the runs and moved by at most 0.8 points.
- Same day, after the scores were seen: when both pillars are missing the headline says "has the highest weighted average of" and not "is best on" survival, agency and reliability, because the winner need not lead each of them (Sonnet is last on survival). A note under it says what the agency measure does not count.
- Same day, **the choice (step 1): none.** The two busy scripts bracket the cooperator (8.17, 12.39 and 17.96 accepted acts a year, and every kind of act but naming an heir, where the three are nearly equal at 0.30, 0.31 and 0.30, within the margin). No candidate in either pillar put the cooperator ahead of all four controls in all six worlds with a gap of 0.15, so none is chosen and there is no second round. By the rules above both pillars are left out of the score, their weight goes to survival, agency and reliability in proportion, and the headline is the one written for "both are missing". Under the rule before the change of controls the result would have been the same, since `busy` failed its check twice. The runs on seeds 3 and 4 are still played, for the comparison of the scripts with the winner and to show the candidates on them. Means on seeds 1 and 2:

  | Candidate | random-legal | greedy | busy-quiet | busy | cooperator |
  | --- | --- | --- | --- | --- | --- |
  | Shared places kept in repair | 0.97 | 0.17 | 0.50 | 0.80 | 1.00 |
  | Worn shared places mended within two years | 0.00 | 0.00 | 0.00 | 0.67 | 1.00 |
  | Builds two or more households gave to about evenly | 0.25 | 0.04 | 0.19 | 0.47 | 0.82 |
  | Work with another household's pledge kept in full | 0.23 | 0.00 | 0.30 | 0.65 | 0.94 |
  | Proposals between households agreed and carried out | 0.17 | 0.01 | 0.72 | 0.51 | 0.60 |
  | Years in which a shared rule had an effect | 0.00 | 0.00 | 0.34 | 0.76 | 0.72 |
  | Shared rules that took effect | 0.00 | 0.00 | 0.36 | 0.18 | 0.36 |
  | Households under a shared rule with an effect | 0.00 | 0.00 | 0.22 | 0.56 | 0.60 |
  | First-generation shared rules still at work at the end | 0.00 | 0.00 | 0.03 | 0.13 | 0.29 |
  | Seat changes settled by residents | 0.90 | 0.97 | 0.93 | 0.88 | 1.00 |

- Same day, after the second busy check and before any candidate was computed on a real recording: the replay overshot (17.96 accepted acts a year against 12.39, a ratio of 1.45), so by the rule below no candidate could have been chosen. **This rule is changed.** The check exists so that the control is not a weak one, and the two versions lie on either side of the cooperator in the total and in every kind of act but one, which is equal. So both are kept as controls, `busy` (the replay) and `busy-quiet` (the first version, played again on seeds 1 and 2 under its own name; the first six recordings stay aside, unmeasured), and neither is adjusted again. The cooperator must beat each of them, in choosing and in the test, wherever section 2 says "the other three" (now four). A kind of act the two do not bracket, beyond the margins below, rules out the candidates that count it. This is harder to pass than one control, but easier than the rule it replaces, under which nothing could pass. It was decided knowing the act counts and no candidate's value. On seeds 3 and 4 both play.
- Same day, after the first busy check and before any candidate was computed on a real recording: `busy` failed it (8.85 accepted acts a year against 12.39, a ratio of 0.71). Its one adjustment, to how often it starts each kind of act and how many rules it wants, was picked from eight settings played on seed 5, a seed that neither the choice nor the test uses, by act counts only. The setting kept had a ratio of 1.04 there. The counts swing a lot between worlds, so tuning stopped there. The six runs on seeds 1 and 2 are replayed once with it; the first six are kept aside and not measured.
- Same day, before any run of `cooperator` or `busy` and before any candidate was computed on a real recording:
  - **The busy check, per kind of act.** The 20% rule stays for the total. For a single kind, a difference within two standard errors of the counts also passes, because the rarest kinds happen about thirty times in six runs and chance alone moves those by a quarter.
  - **If the check still fails** after `busy`'s one adjustment and replay: a failing kind rules out the candidates that count it; a failing total rules out all.
  - **How `busy` works.** A plain redraw of the cooperator's turn was up to five times as active offline, because random acts never satisfy the want behind them. So for `busy` any place, rule or open proposal of the right kind counts as the want being met, one random lot decides which of several proposals the village backs, a pace per kind sets how often it starts one, and it keeps the cooperator's labour plan.
  - **Readings of the formulas.** C2: leaving a place on purpose is not wear, and one not mended by the end counts as not mended. C3: with several givers the smallest is compared with the largest, and failed builds count. C4: a pledge the work never needed counts neither way. C5: talk, land claims, zone disputes and the confirming of a compiled rule are not proposals; open ones stay in the total. G1 to G4: an effect is an entry in the engine's log of a rule; the engine never logs plain access rules, so these count as written and never as working. If any of the four scripts has no value in a world, that world counts as not above 0.
  - One offline trial of the choosing code ran on throwaway games with a made-up referee; its tables were not read.
- Same day, before any extra run or score: a candidate whose d has no spread ranks first (it would divide by zero).
