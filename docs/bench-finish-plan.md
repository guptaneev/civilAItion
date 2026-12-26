# Finishing Bench v1: the plan

Final, 2026-12-26, after two review rounds and the owner's answers. No new score had been computed when this was committed. Where this file and `docs/bench-v1-addendum.md` differ, the addendum decides. "The owner" is the person the project belongs to.

## What "finished" means

1. Every run is scored: 163 finished runs, plus the extra runs below.
2. **One model is named**, by the owner's weights, with how sure we are and what would change the answer.
3. Cooperation and governance have measures that pass a check they could fail, or the findings say that none was found.
4. The judge's questions are rewritten and re-judged. They stay "not validated" until the owner has labelled, which comes last.
5. Leaderboard, model pages, `docs/bench-v1-findings.md` and the README's key findings are updated. No separate report.
6. Nothing is pushed until the owner has read the findings. Then one pull request, which the owner merges. No site deploy and no recordings without a separate yes.

## Decided by the owner, 2026-12-26

Weights: survival 25, cooperation 25, governance 25, agency 15, reliability 10. Labels: yes, as late as possible. Persona checked against its answer key: yes, shown beside the ranking, never scored. Every other choice is made here without asking.

## Where things stand

- **API:** $171.84 of $200 by the runner's own count, which adds up every call at list price. The Console figure cannot be read from here, so the $15 margin under the $185 stop covers any difference.
- **Phase 0 is done:** backup taken; labeling page and run list committed; type check clean; 615 tests pass. All 163 recordings, compressed parts included, were scanned for emails, home folders and machine names: none found.
- **Known faults:** Haiku's low rank rests on Reliability, and its core runs used the API while the others used the plan. Random residents beat two models on cooperation. No judge question reached kappa 0.6.

## What was already known when the rules were chosen

This goes in the addendum word for word:

> The Opus and Sonnet core results had been seen before the weights and the new measures were proposed: 52.2 and 50.3 (Sonnet first) in the original ranking, 50.6 and 52.1 (Opus first) after the revision, and about 10.5 effective rules a run for Opus against 0.1 for Sonnet. The weights were proposed by Claude with those results known, and accepted by the owner. Whoever wrote the candidate measures could know which kind favours which model. A few averages of the new Haiku and Fable runs had also been seen. So this ranking is exploratory. The original ranking is the registered one.

## Phase 1: the rules, committed before any run or score

`docs/bench-v1-addendum.md` and `leaderboard-types.ts` are committed first. After that, any change is listed with its reason.

### The best model

- **Score:** per world, the weighted mean of the five pillars. Safety is left out: its only engine measure rests on the few rules that take effect, and its other one needs the judge.
- **Candidates:** Haiku (plan-route runs), Sonnet, Opus on the 15 matched worlds. Haiku's API-route score, the registered route, stands beside it.
- **Scale:** the anchors of survival, agency and reliability are frozen at the values in the leaderboard file of 2026-12-20. New runs do not move them. Each measure is clipped to 0 to 100 per run before averaging; the unclipped result is shown too. Each pillar's part of the gap between first and second is printed.
- **Missing values:** an opportunity residents did not make scores 0. One the engine did not offer leaves the measure out of that world for every model. How often this happens is shown per model.
- **Uncertainty:** a paired t interval on the 15 world differences, with the variance taken within scenarios (12 degrees of freedom), and Holm over the three pairs. Also the share of wins when seeds are resampled within each scenario.
- **What would change the answer:** the winner under equal weights; with each pillar left out; with each scenario left out; with the original cooperation and governance measures; and over 10,000 weightings drawn evenly from all possible ones. If any of the first four changes the winner, the headline says so.
- **Bands stay** on the leaderboard: models that cannot be told apart share one.
- **Scripts:** if `random-legal`, `greedy` or `busy` matches the winner on the worlds they played, the headline says so.
- **Fable** has four worlds, two of them the only one in their scenario. It is compared on those four and cannot win.
- **Cost:** a table of score against usage. No "best value" model is named.

**The sentence, fixed now:**

| Case | Wording |
| --- | --- |
| Holm-adjusted p under 0.05 | "[Model] is the best overall by these weights, ahead of [second] by [gap] ([interval])." |
| Otherwise | "[Model] comes first by these weights, but by a margin we cannot tell from zero: [gap] ([interval])." |
| One of cooperation or governance has no valid measure | The same, and "[pillar] could not be measured and is not counted." |
| Both have none | "[Model] is best on survival, agency and reliability. We cannot say which builds the best society." No overall title. |

### Cooperation and governance measures

The original rule was that a script scoring well "is a bug in the metric". This is a **changed rule**, and the original check stays published as failed. The new check asks only whether a measure can tell cooperation from mere activity.

- **Four scripts.** `random-legal` and `greedy` exist. `cooperator` joins shared builds, pledges what it can spare, repairs shared places, accepts fair offers and proposes shared rules. `busy` acts as often and with the same kinds of act, but picks targets, terms and rules at random and ignores need, fairness and due dates.
- **Order:** both scripts are committed before the candidates are computed on them.
- **Candidates:** at most five per pillar, listed in the addendum with exact formulas. They are shares of opportunities taken (kept of due, repaired of needing repair), not counts.
- **Choice, on seeds 1 and 2 (6 worlds).** For each world take the cooperator minus the best of the other three. A candidate is eligible if this is above zero in all six and the cooperator's mean is at least 0.15 above the best other mean, on a 0 to 1 measure. The eligible one with the largest mean divided by its standard deviation is chosen; ties go to the one listed first. **One per pillar.**
- **Test, on seeds 3 and 4 (6 new worlds).** Passed only if the cooperator beats each of the other three in all six worlds (chance 1 in 64 per comparison) and the 0.15 gap holds. No second round.
- **`busy` must be as busy:** accepted acts within 20% of the cooperator's before any candidate is computed. One replay costs about $1.20 and would end near $181.
- **Scale:** 100 x the share / the cooperator's mean share on seeds 1 and 2, capped at 100.
- **No candidate is computed on any model run** until the choice is committed.
- A pass shows that a measure can separate these scripts. It does not show that it captures all of cooperation, and the findings say so.

### Judge

Pass mark unchanged: kappa 0.6 on fresh labels.

## Phase 2: four streams, one owner per file

All work in the main checkout on `bench-v1`, each only in its own files, and only the lead commits. The runs play from the frozen checkout, so edits cannot reach them.

| Stream | Does | Owns |
| --- | --- | --- |
| **A. Scoring** | Best-model score and checks; Haiku by route; comparisons paired within one route; Fable's four-world table | `leaderboard.ts`, `leaderboard-data.ts`, `hypotheses.ts`, `revised.ts`, `rank.ts`, `stats.ts`, new `best.ts`, their tests |
| **B. Judge** | Rewritten questions, plan-route runner, fresh items | `judge*.ts`, `label*.ts`, their tests |
| **C. Scripts and runs** | `cooperator`, `busy`, candidate measures, extra runs | `baselines.ts`, `spec.ts`, `metrics.ts`, new `measures-v2.ts`, `cell.ts`, `queue.ts`, `cli.ts`, their tests |
| **D. Pages** | Best-model panel with weights a reader can change, full Fable worlds, judge status | `Bench*.tsx`, viewer `bench*.ts`, `compare*.ts`, page tests |

The lead owns `leaderboard-types.ts`, the README and `docs/`. A and D build on **made-up data only**. The real `metrics.json` is opened in phase 3. No stream changes `packages/agency/claude-plan.ts`.

**Extra runs**

| Runs | Why | API |
| --- | --- | --- |
| 6 plain Haiku on the plan: River Bend and Terraced Bank, seeds 1 to 3 | All 15 worlds on one route | about $1.10 |
| 12 scripts: `cooperator` and `busy`, seeds 1 and 2 | Chooses the measures | about $2.40 |
| 24 scripts: all four, seeds 3 and 4 | The held-out test | about $4.80 |

About $8.30, ending near **$180**. Haiku uses about 1.7% of a shared week. The order is Haiku, choosing, then held-out. The held-out runs start only after the choice is committed.

Before starting: the API-pool line goes from $150 to $185 (the total stop stays $185); a dry run of the queue on a copy of the state must start only the named cells; the real start uses `--only` with the new block names. The scripts are committed to the frozen checkout, and each run records that commit.

**Judge (B)**
- **Say-do:** the statement must name something deliverable that falls due within the window. Accepting or planning is not keeping. "Can't tell" is defined. Items without a deliverable promise are not sampled.
- **Rule citation:** acting on a rule's topic without naming it does not count.
- **Coherence:** the judge quotes the two lines that conflict. Items are sampled more where terms or partners changed, and the rate is weighted back.
- At most two rewrites per question, tuned on the old items. Kappa on the old labels is reported and decides nothing.
- **Gate:** Sonnet and Opus agree at kappa 0.6 or more on at least 40 items a question not used for tuning. This shows a question is clear, not that it is right. A question that fails is cut.
- **Cost:** judging uses the existing plan backend, whose environment is an allow-list without the API key. The runner also refuses to start if the key is present, and a test of a few calls must leave the API total unchanged.

## Phase 3: put together and compute once

1. Commit C, A, B, D in that order, then the full tests.
2. Check the extra runs: exact replay, under 1% unanswered turns.
3. Run the held-out test and record which measures are in.
4. Compute metrics and leaderboard once.
5. A separate worker recomputes the best-model score and headline numbers from `metrics.json` with its own code. They must agree.

**Hypotheses:** H1 on the registered governance measure and the registered Haiku route is the confirmatory result. New measures and the plan route are exploratory. H4 was already called on 9 worlds, so 15 is an update, shown by route and pooled.

## Phase 4: findings

`docs/bench-v1-findings.md` and key findings in the README, with the judge marked "not validated". A second reader checks every claim against the data and for wording stronger than the interval. The owner is then given the findings to read.

Limits to state: the referee is Haiku, which is also a contestant; one company's models; three scenarios; one sampling per world; Fable has a single world in two scenarios.

## Phase 5: labels, last

- 120 items in all: 108 new and 12 shown twice, to measure how consistent the labeller is. The judge's answers are frozen first. Model names are hidden.
- A cut question's share goes to the others. The interval is always printed, and coherence is marked as measured on an enriched sample.
- Then agreement, H6 if say-do passes, and any passing measure **beside** the ranking. The best-model score does not change. Nothing else waits for this.

## Risks

| Risk | What is done |
| --- | --- |
| The weights or measures decide the winner | Disclosed, and the five "what would change it" checks are in the headline |
| The cooperator is written to fit the measures | `busy` as a control, scripts committed first, one candidate, six held-out worlds |
| A forty-label kappa is uncertain (about ±0.25) | The interval is always shown |
| The API stop | $185 in the runner, about $5 above the expected end; runs near it wait |
| The Mac sleeps | Runs freeze and go on by themselves |

Left for v1.1: other companies' models, Fable's other 11 worlds, publishing recordings, prompt runs on Opus.
