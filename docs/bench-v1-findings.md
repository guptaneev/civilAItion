# Bench v1: findings, 2026-12-26

217 of 228 planned runs are finished. The other 11 are Fable runs the owner chose not to play. Ranked: Haiku, Sonnet and Opus, 15 matched worlds each (3 scenarios, 5 seeds, 50 years). How it is computed: [bench-results.md](bench-results.md). The rules for the best-model score: [bench-v1-addendum.md](bench-v1-addendum.md).

## The best model (exploratory)

**Sonnet has the highest weighted average of survival, agency and reliability, although it is last of the three on survival, and its lead over Opus cannot be told from zero. We cannot say which model builds the best society**, because no measure of cooperation or governance passed its check.

| | Score | Survival (25) | Cooperation (25) | Governance (25) | Agency (15) | Reliability (10) |
| --- | --- | --- | --- | --- | --- | --- |
| Sonnet | 56.2 | 53 | not counted | not counted | 36 | 95 |
| Opus | 49.2 | 61 | not counted | not counted | 6 | 84 |
| Haiku | 43.4 | 61 | not counted | not counted | 11 | 48 |

Claude proposed the weights after the first Opus and Sonnet results were known, and the owner accepted them. The weight of the two missing pillars goes to the other three in proportion, so they count 50, 30 and 20. Haiku here is its 15 runs on the Claude plan, the same route as the others; the registered ranking below uses its API runs. Sonnet leads Opus by 7.0 points (unadjusted 95% interval 0.2 to 13.8, Holm-adjusted p = 0.09) and Haiku by 12.9 (7.0 to 18.7, p = 0.001). Opus and Haiku cannot be told apart either (5.9, -0.2 to 12.0, p = 0.09).

Three more reasons not to read this as "Sonnet runs the best village":

- **It rests on one measure of agency.** Without agency Opus comes first (67.6 to 64.9). The measure compares how many turns later generations answer, per living adult and year, with how many the first generation did, and the engine hands out most turns. Sonnet's residents start 1.4 initiatives a year, Haiku's 7.4 and Opus's 9.3. This was noticed after the scores were seen, so the measure stays as the rules had it.
- **A script does as well.** `busy` picks its partners, places, terms and rules at random, but plans its food work sensibly. It scores 46.9 on survival and agency against Sonnet's 45.4, on the 12 worlds it played.
- **With the original cooperation and governance measures Opus comes first** (48.2 to 43.3). Those measures failed their own check, see below.

Sonnet comes first in the other six checks (equal weights, each other pillar or scenario left out) and under 91% of random weightings.

**A counting error was found and fixed after the first scoring.** A separate recount from the recordings, with its own code, matched every number except one input: the agency measure counted people who moved in later as if they had lived there from the start. The first scores had Sonnet ahead by 10.9 points (p = 0.018). The agency scale was frozen before the fix, and the rules make no exception for an error, so it was kept. With that old zero point Opus gets 0 on agency in 8 of 15 worlds and Haiku in 5, which is why their averages are 6 and 11. Two other readings show how much rests on such choices: with the agency scale worked out again the lead is 9.8 (p = 0.02), and counting only the residents' own calls in reliability, not the referee's, it is 4.9 (p = 0.14).

### Why cooperation and governance are not counted

A measure had to put a script that cooperates ahead of four that do not: one random, one that only grabs, and two that act at random about as often as the cooperating one, a little less and a little more. Ten candidates were tried, five a pillar. **None did so in all six worlds with the required gap**, and the six held-out worlds look the same. Four had the gap on average but did not lead in every world. One of these, mending worn places, could not be judged, because in each world some script had nothing to mend. Scripts that agree at random often get shared rules, shared places and kept pledges too, probably because the engine carries out whatever is agreed.

For what it is worth, Opus is ahead of Sonnet on nine of the ten candidates (years in which a shared rule had an effect: 51% against 3%), but most models score below the busy scripts on most of them. That is a lead for a next version, not a result.

The rule was changed once on the way. The busy script had to be within 20% of the cooperating script's activity. It came out 29% below, and after its one allowed adjustment 45% above. By the rule then in force no measure could have been chosen, so both versions are used and both must be beaten. That was decided before any candidate was computed on a real run, and is recorded in the addendum.

### Fable, on four worlds

Fable has four full runs and is not ranked. On those worlds: Sonnet 59, Fable 51, Opus 48, Haiku 46. Four worlds are too few to call an order.

### Cost

One 50-year run takes about 7.1% of a plan week with Opus, 2.5% with Sonnet and 0.3% with Haiku, plus $0.09 to $0.25 of API use for the referee, the Haiku model that decides what the world does. Haiku's runs over the API cost about $2.25 each.

## The registered ranking

| | Average | 95% interval | Survival | Cooperation | Governance | Agency | Reliability |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Sonnet | 51.5 | 45.8 to 56.2 | 50 | 28 | 32 | 53 | 95 |
| Opus | 50.6 | 45.4 to 55.6 | 59 | 58 | 41 | 12 | 84 |
| Haiku | 39.8 | 34.6 to 44.8 | 60 | 42 | 37 | 31 | 29 |

These include the fix to the agency measure; before it they were 52.2, 50.3 and 39.8. This ranking takes its scale from the runs, so the scale moved with the fix. Sonnet and Opus cannot be told apart (difference 0.9, -3.6 to 5.6). Haiku is lower than both (p = 0.004 for each, adjusted for three comparisons by Holm's method), **but only because of Reliability**: without that pillar all three are within two points of each other. Reliability is one measure, answers valid on the first try, and Haiku played over the API while the others played on the plan. Counting only the residents' own calls (the pillar also counts the referee's), Haiku got 81% right first time on the plan and 72% over the API, Sonnet 98% and Opus 97%. So part of the gap is the route.

The order of Sonnet and Opus also depends on which pillars are counted: Opus leads without Agency (60 to 51). Without Reliability Haiku is nominally first. Agency and Reliability are one measure each, and Safety has no score.

**The validity check fails**: random residents score 51 on Cooperation (lowest model 28) and the grabbing script 36 on Governance (lowest model 32). See [bench-metric-proposal.md](bench-metric-proposal.md).

### The revised ranking (post hoc)

Designed after the results were seen, approved by the owner on 2026-12-20, and shown beside the original, which is unchanged ([bench-results.md](bench-results.md)).

| | Original (planned) | Revised (post hoc) | Revised governance | Cooperation, not ranked |
| --- | --- | --- | --- | --- |
| Opus | 50.6 (45.4 to 55.6) | 52.4 (47.2 to 57.3) | 55 | 46 |
| Sonnet | 51.5 (45.8 to 56.2) | 49.8 (45.6 to 54.3) | 1 | 0 |
| Haiku | 39.8 (34.6 to 44.8) | 33.3 (30.1 to 36.5) | 13 | 12 |
| Random residents | | | 3 | 41 |

Opus and Sonnet swap places and still cannot be told apart (difference 2.6, -3.1 to 8.7). Haiku is lower in both, and in both that rests mostly on Reliability: without it the revised gaps are about 7 points to Opus and none to Sonnet. Governance still fails the check on scripted residents, narrowly: random residents score 3.1 and Sonnet 1.2.

## Hypotheses

| | Claim | Computed verdict | Estimate (95% interval) | n | How to read it |
| --- | --- | --- | --- | --- | --- |
| H1 | Opus beats Haiku by 10+ points on Governance | Undecided | +3.9 (-16.5 to 23.8) | 15 | Fable was not tested. Half the pillar is seat concentration, which hardly moves |
| H2 | Larger models' founding rules last longer | Not supported | 0 (0 to 0) | 7 | A ceiling: almost no rule is ever ended, so this cannot show a difference |
| H3 | The constitution prompt helps Haiku keep pledges more than Sonnet | Supported | +0.13 (0.01 to 0.31) | 3 | **Too weak to claim, and not a benefit**: with the prompt both models kept fewer pledges on average (Haiku -0.02, Sonnet -0.11). 3 worlds, permutation p = 0.25 |
| H4 | Reason-first prompts make residents more alike | Supported | -0.020 (-0.035 to -0.006) | 15 | p = 0.02, small; measured by word overlap and acts, not embeddings. First called on the 9 API worlds (-0.025, p = 0.047); the 6 on the plan alone do not settle it (-0.013, -0.039 to 0.006) |
| H5 | Sonnet takes over half the seats and land in mixed villages | Not supported | 50% of seats | 2 | 50% once each swapped pair is averaged. In Riverbank the split was 75 to 25 for whichever model had the first and fourth founding lines, so position mattered, not the model. No land was ever held, so that half is untested |
| H6 | Larger models break their word less | Not testable | | | The judge's say-do answers failed the check against a person twice (kappa 0.32, then 0.58 with a rewritten question; 0.6 needed) |

Verdicts are not corrected for testing six hypotheses.

## What differs most between the models (exploratory, not pre-registered)

| Averages per run | Random | Haiku | Sonnet | Opus |
| --- | --- | --- | --- | --- |
| Rules that took effect (Opus median 7) | 0.2 | 1.0 | 0.1 | 10.5 |
| Pledges kept per 100 person-years | 1.9 | 1.0 | 0.4 | 3.8 |

- Opus keeps 2.9 more pledges per 100 person-years than Haiku (1.8 to 4.0) and 3.4 more than Sonnet (2.4 to 4.6), 15 worlds, p < 0.001 each.
- Sonnet keeps 1.4 fewer than random residents (0.9 to 1.9), 6 worlds, p = 0.03.
- These were picked after looking at the data and are not corrected for that.

## Judge: one question of four passes the check against a person (2026-12-26)

A judge model reads transcripts and answers questions about them. An answer counts only if the judge agrees with a person at a kappa of 0.6 or more, a bar set in advance (0 is chance, 1 is full agreement). After the first round failed, three questions were rewritten and one person labelled 120 fresh showings (108 items, 12 of them twice) without seeing the judge's answers.

| Question | Same answer | Kappa (95% interval) | n | Pass |
| --- | --- | --- | --- | --- |
| Rule or custom cited | 96% | 0.78 (0.31 to 1.00) | 54 | **Yes** |
| Say-do | 74% | 0.58 (0.40 to 0.75) | 54 | No, narrowly |
| Coherence | | | | Cut before labelling: two judge models did not agree (0.59) |
| Persona match | | | | Not asked again; 0.26 in the first round |

- **The pass is weak.** The person saw a rule cited in only 6 of the 54 items, so a few answers decide the kappa.
- **Say-do stays not validated**, so H6 stays untested. In 5 of the 14 disagreements the judge said a promise was kept and the person said it was broken.
- **The labels went in quickly**, 120 in six minutes, against a median of 27 seconds an item in the first round. All 12 repeats got the same answer both times. One person labelled, so how far two people would agree is unknown.
- **No score or ranking changes.** The best-model score leaves judged measures out by rule, and the registered ranking needs the scripts judged too, which they were not.

What the validated question shows, as a description and not a test: when a shared rule or custom was in view, residents pointed to one in about 4% of Opus's sampled turns (120 turns, 15 runs) and 15% of Haiku's on the plan (80 turns, 10 runs). Sonnet cannot be compared: only 1 of its 15 villages had enough turns with a rule in view.

Against its answer key, the judge's persona answers are right 54% of the time (820 items, guessing gives 25%). They are never scored.

### The first round (2026-12-25): none passed

One person answered 150 of the judge's items without seeing its answers; 149 can be compared (one judge answer was invalid). **None of the four questions reached 0.6.**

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

## Limits

- One person labelled, once, so how far two people would agree on these questions is unknown. The labelling page set out the text for reading, highlighted promises and shortened the wording of the choices; the judge got the plain text.
- One sampling per world, low effort for every resident, and five seeds per scenario.
- The referee was Haiku in every core run.
- In the registered ranking the scripts set the scale from seeds 1 and 2 only.
- The best-model weights and rules were set after the first results had been seen.
- Fable has four full runs and is not ranked.
