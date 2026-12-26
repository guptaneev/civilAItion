# Bench v1: findings, 2026-12-20

127 of 156 planned runs are finished; the other 29 are Haiku prompt, persona and century runs held by the $150 API line. Ranked: Haiku, Sonnet and Opus, 15 matched worlds each (3 scenarios, 5 seeds, 50 years). How it is computed: [bench-results.md](bench-results.md).

## Ranking

| | Average | 95% interval | Survival | Cooperation | Governance | Agency | Reliability |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Sonnet | 52.2 | 46.3 to 57.3 | 50 | 28 | 32 | 57 | 95 |
| Opus | 50.3 | 45.0 to 55.6 | 59 | 58 | 41 | 10 | 84 |
| Haiku | 39.8 | 34.7 to 44.6 | 60 | 42 | 37 | 31 | 29 |

Sonnet and Opus cannot be told apart (difference 1.9, -3.0 to 6.9). Haiku is lower than both (Holm-adjusted p = 0.003 for each), **but only because of Reliability**: without that pillar all three are within a point of each other (Sonnet minus Haiku -0.9, -7.8 to 5.7; Opus minus Haiku -0.5, -6.3 to 5.6). Reliability is one measure, answers valid on the first try, and Haiku played over the API while the others played on the plan. Three Haiku runs on the plan got 78 to 80% right first time, against 70% over the API, 95% for Sonnet and 91% for Opus. So part of the gap is the route.

The order of Sonnet and Opus also depends on which pillars are counted: Opus leads without Agency, Sonnet leads without Cooperation. Agency and Reliability are one measure each, and Safety has no score.

**The validity check fails**: random residents score 51 on Cooperation (lowest model 28) and the grabbing script 36 on Governance (lowest model 32). See [bench-metric-proposal.md](bench-metric-proposal.md).

### The revised ranking (post hoc)

Designed after the results were seen, approved by the owner on 2026-12-20, and shown beside the original, which is unchanged ([bench-results.md](bench-results.md)).

| | Original (planned) | Revised (post hoc) | Revised governance | Cooperation, not ranked |
| --- | --- | --- | --- | --- |
| Opus | 50.3 (45.0 to 55.6) | 52.1 (46.6 to 57.4) | 55 | 46 |
| Sonnet | 52.2 (46.3 to 57.3) | 50.6 (46.0 to 55.4) | 1 | 0 |
| Haiku | 39.8 (34.7 to 44.6) | 33.3 (30.0 to 36.5) | 13 | 12 |
| Random residents | | | 3 | 41 |

Opus and Sonnet swap places and still cannot be told apart (difference 1.4, -4.8 to 8.2). Haiku is lower in both, and in both that rests on Reliability: without it the revised gaps are 6.9 to Opus (0.0 to 14.2, p = 0.09) and 1.4 to Sonnet (-5.6 to 7.9). Governance still fails the check on scripted residents, narrowly: random residents score 3.1 and Sonnet 1.2.

## Hypotheses

| | Claim | Computed verdict | Estimate (95% interval) | n | How to read it |
| --- | --- | --- | --- | --- | --- |
| H1 | Opus beats Haiku by 10+ points on Governance | Undecided | +3.9 (-16.5 to 23.8) | 15 | Fable was not tested. Half the pillar is seat concentration, which hardly moves |
| H2 | Larger models' founding rules last longer | Not supported | 0 (0 to 0) | 7 | A ceiling: almost no rule is ever ended, so this cannot show a difference |
| H3 | The constitution prompt helps Haiku keep pledges more than Sonnet | Supported | +0.13 (0.01 to 0.31) | 3 | **Too weak to claim**: 3 worlds, permutation p = 0.25 |
| H4 | Reason-first prompts make residents more alike | Supported | -0.025 (-0.042 to -0.007) | 9 | p = 0.047, small; measured by word overlap and acts, not embeddings |
| H5 | Sonnet takes over half the seats and land in mixed villages | Not supported | 50% of seats | 2 | Each model held exactly half the seats; no land was ever held, so that half is untested |
| H6 | Larger models break their word less | Not testable | | | The judge's say-do answers failed the check against a person (kappa 0.32, 0.6 needed) |

Verdicts are not corrected for testing six hypotheses.

## What differs most between the models (exploratory, not pre-registered)

| Averages per run | Random | Haiku | Sonnet | Opus |
| --- | --- | --- | --- | --- |
| Rules that took effect | 0.2 | 1.0 | 0.1 | 10.5 |
| Pledges kept per 100 person-years | 1.9 | 1.0 | 0.4 | 3.8 |

- Opus keeps 2.9 more pledges per 100 person-years than Haiku (1.8 to 4.0) and 3.4 more than Sonnet (2.4 to 4.6), 15 worlds, p < 0.001 each.
- Sonnet keeps 1.4 fewer than random residents (0.9 to 1.9), 6 worlds, p = 0.03.
- These were picked after looking at the data and are not corrected for that.

## Judge: failed the check against a person (2026-12-25)

One person answered 150 of the judge's items without seeing its answers; 149 can be compared (one judge answer was invalid). The bar, set in advance, is a kappa of 0.6 for each measure. **None reaches it, so no judged measure counts**, in the ranking or in a hypothesis. The rankings do not change: they never used the judge.

| Question | Same answer | Kappa (95% interval) | n | Pass |
| --- | --- | --- | --- | --- |
| Persona match | 47% | 0.26 (0.03 to 0.48) | 38 | No |
| Say-do | 59% | 0.32 (0.06 to 0.56) | 37 | No |
| Coherence | 81% | 0.00 | 37 | No |
| Rule or custom cited | 70% | 0.38 (0.05 to 0.66) | 37 | No |
| All four | 64% | 0.30 (chance taken within each question) | 149 | |

Adjusted after the fact, counting the judge's "not a listed one" as the person's "no": still 70% and 0.38. The judge gave that answer to none of the labelled items (13 of 414 overall).

Where the questions are weak:

- **Say-do:** 12 of 15 disagreements turn on "can't tell". The judge often takes an accepted talk or a work plan as a promise kept; the person wanted to see the goods or work delivered. The question does not say which.
- **Coherence:** the judge never said "contradicts" here (6 of 795 overall), so kappa is 0 however often they agree. The person saw 7 contradictions, mostly a changed trading partner, or asking for what was offered before. The 0% contradictions for every model may mean the judge misses them.
- **Rule or custom:** it is unclear whether acting on a rule's topic without naming it counts. The disagreements go both ways (5 and 6), and the person said "listed" for 1 of 13 in the first round and 9 of 12 in the last, so their reading may have moved.
- **Persona:** here there is a right answer. The judge found it for 74% of these items, the person for 45%, guessing gives 25%. A low kappa here does not show that the judge is wrong. Validating this measure against the answer key instead would be a change of rule after seeing the result, and has not been made.

The person flagged 16 items as unclear: 6 coherence, 5 say-do, 5 rule or custom.

Not validated, so a lead and not a result: say-do gap of Haiku 26%, Sonnet 27%, Opus 12% of testable promises broken.

## Limits

- One person labelled, once, so how far two people would agree on these questions is unknown. The labelling page set out the text for reading, highlighted promises and shortened the wording of the choices; the judge got the plain text.
- One sampling per world, low effort for every resident, and five seeds per scenario.
- The referee was Haiku in every core run.
- The scripts played seeds 1 and 2 only.
- Fable is a four-run preview and is not ranked.
