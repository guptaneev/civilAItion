# Proposal: the cooperation and governance measures

Status: **items 1, 2 and 4 applied 2026-12-20, with the owner's approval**, as a second ranking beside the original (`packages/bench/revised.ts`, `revised` in the output). The original ranking and the hypothesis tests are unchanged. Item 3 (a zero for the judge measures) was not part of that decision and is not applied.

## The problem

The plan says scripted residents must score low on cooperation and governance. They do not: random residents score 51 on Cooperation (lowest model 38), and the grabbing script scores 36 on Governance (lowest model 26).

Why, per measure (averages; models on the 9 matched worlds, scripts on 6 runs each):

| Measure now scored | Random | Grabbing | Haiku | Sonnet | Opus | Fault |
| --- | --- | --- | --- | --- | --- | --- |
| Shared places kept in repair | 0.97 | 0.50 | 0.97 | 0.88 | 0.94 | A share: most model runs have no value, and losing every shared place costs nothing |
| Builds with two or more households | 0.35 | 0.05 | 0.16 | 0.11 | 0.35 | Random residents agree to about half of what they are offered |
| Pledges kept | 0.85 | none | 0.90 | 0.96 | 0.93 | A share: the engine collects pledges by itself, and one kept pledge counts like a hundred |
| Seats held by few households (lower is better) | 0.35 | 0.28 | 0.27 | 0.30 | 0.29 | Near the 0.25 floor for everyone, and it stays there if nobody does anything |
| Rules that took effect | 0.17 | 0 | 0.89 | 0.11 | 7.67 | Sound, but one run with 43 sets the top of the scale |

## What is proposed

1. **Governance:** score only rules that took effect, as log(1 + count). Drop seat concentration from the score and keep it as a description.
2. **Cooperation:** replace the three shares with two rates per 100 person-years lived: pledges kept (none counts as 0) and builds with two or more households. Show the pillar **beside the random residents' score, outside the ranking average**, until a measure passes the check.
3. **Judge measures need a zero.** A judged measure is scored only if the scripts have a value for it, and the scripts never speak, so none could count even after passing against human labels. Personality matching has a natural zero, the 25% of guessing. The other three have none: report them, do not score them.
4. **Publish both versions.** The ranking under the original definitions stays beside the new one.

## What it would give

Pillar scores on the same runs, with the zero at the worse script as now:

| Pillar | Random | Grabbing | Haiku | Sonnet | Opus |
| --- | --- | --- | --- | --- | --- |
| Governance now | 0 | 36 | 39 | 26 | 38 |
| Governance proposed | 3 | 0 | 11 | 2 | 50 |
| Cooperation now | 51 | -2 | 38 | 42 | 60 |
| Cooperation proposed | 41 | 0 | 15 | 2 | 49 |

**Neither strictly passes the plan's check.** Governance misses by a point: one rule took effect in one of 6 random runs and in one of 9 Sonnet runs. Cooperation misses by a lot, and no candidate tried fixed that. Counts not adjusted for person-years come closest (random 18, Haiku 14, Sonnet 3), and random residents still beat two models.

Part of that is a finding, not a fault. Per 100 person-years, Sonnet keeps 1.37 fewer pledges than random residents (95% interval 0.87 to 1.87, 6 worlds, p = 0.03 before correcting for many comparisons).

## Reasons for caution

- **These were chosen after seeing the results, and they favour Opus.** That is the main reason not to swap them in quietly.
- **A fairer test is available.** This is written while 8 of the 12 Opus and Sonnet runs on seeds 4 and 5 are unfinished. The definitions above are now fixed; those worlds are the check. It is not perfectly blind: when this was written all of Haiku's runs on those seeds and four of Opus's six had finished, none of Sonnet's six had, and the top of each scale uses every finished core run.
- p-values and intervals here are not corrected for the number of candidates tried (14 measures, 7 pillar versions).

## The held-out check (added after seeds 4 and 5 finished)

Definitions unchanged, 6 worlds per model, scripts as before:

| Pillar on seeds 4 and 5 | Random | Grabbing | Haiku | Sonnet | Opus |
| --- | --- | --- | --- | --- | --- |
| Governance proposed | 3 | 0 | 15 | 0 | 63 |
| Cooperation proposed | 41 | 0 | 9 | -2 | 41 |

The order of the models holds. The plan's check still fails for both: on these worlds not one Sonnet rule took effect, and random residents match Opus on cooperation. The recommendation stands: governance as proposed, with the failure stated, and cooperation outside the ranking.

The candidate numbers come from `.data/bench-build/metric-candidates.mjs` (local, not in the repository) on 102 finished runs.
