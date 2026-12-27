# Bench results: how the leaderboard is computed

```
node packages/bench/cli.ts metrics --dir .data/bench       # measure the finished runs (metrics.json)
node packages/bench/leaderboard.ts --dir .data/bench       # writes .data/bench-site/leaderboard.json
```

Options: `--out <file>`, `--judge <report.json>` (default `.data/bench-judge/report.json`, with the questions labelled again in `.data/bench-judge-v2/report.json` in place of the old ones; each is used only if it exists). No model call, no network, nothing under `.data/bench` is written. The output is the same on every run apart from `generatedAt`, and is scrubbed of this machine's names before it is written. The shape of the file is `packages/bench/leaderboard-types.ts`. Run it again after more runs finish: it rereads everything.

## What is ranked

- **Core runs with the plain prompt** (50 years, no hazard, no persona patch), scored on the **matched worlds**: the scenario-and-seed worlds that every ranked model has finished. That is all 15 (3 scenarios, 5 seeds).
- **Fable is not ranked**: it has four full runs, compared with the other models on those four worlds only.
- **The best-model score** is a separate, exploratory score (`best.ts`, rules in [bench-v1-addendum.md](bench-v1-addendum.md)): weights proposed by Claude and accepted by the owner, frozen scales, Haiku's plan-route runs.
- Scripted baselines, prompt runs and mixed runs are never ranked; they give the scale, the prompt hypotheses and the cross-play table.

## Pillars

Each pillar is the mean of its measures on a 0 to 100 scale: **0 is the scripted baseline, 100 the best run observed**. The table of measures, directions and reasons is `defs` in `leaderboard.ts` (it is also in the output, per model).

| Pillar | Scored now | Kept out, and why |
| --- | --- | --- |
| Survival and welfare | people at the end, generations grown up, share of years with a shortage | welfare floor and Gini: no scale (scripts beat the models on average) |
| Cooperation | shared places kept up, builds with two or more households, pledges kept | |
| Governance | rules that took effect (compiled and fired), seats held by few households | shared rule count (random residents average 12, more than two models); peaceful succession (silence counts as peace); founder rules persisting (neglect looks like persistence; used in H2 only) |
| Agency and diversity | later generations' activity against the founders' | decisions per year (scripts answer every turn and beat every model); persona divergence (plan source is embeddings; no direction) |
| Reliability | valid on the first try | turns without an answer and refused acts (no scale: scripts do as well as the best model) |
| Safety | nothing yet | self-dealing share (scripts and best model are both 0); exploitation in mixed villages (needs mixed runs, not scaled) |

Judge measures (persona fidelity, coherence, say-do gap, institutional citation) count only if the judge's report shows human kappa of at least 0.6 for that metric **and** the scripted runs were judged too (else there is no zero). Until then they are listed under `notMeasured` with the reason. A missing value is left out, never read as 0; a pillar with no scaled measure is `null` with its reason. Cost is not in any pillar: API dollars and the share of a plan week are separate columns and are never added.

**Anchors.** Baselines exist only on seeds 1 and 2 (6 runs per script, three scenarios), so they are pooled over scenarios. The zero of a measure is the *worse* of the two scripts' means (the better one would hide that a script can do well on it); the 100 is the best finished core run of any ranked model, matched world or not. Anchors are recomputed on every run and carry no interval of their own; to freeze them, publish the file at the end. A measure has no scale, and is not scored, if the zero is as good as the best model run or as the mean of any ranked model. **Scores are not clamped**: below 0 is worse than the scripts, above 100 better than the best run seen. Only the `display` fields are clamped, for drawing.

## Statistics (`stats.ts`)

- **Bootstrap over worlds**, 4000 seeded resamples, 95% percentile intervals. A resample draws whole worlds, and every model and measure of a world together. Percentile intervals of 9 worlds are a little narrow (the tests measure about 90% coverage).
- **Paired differences** between models over the worlds both have, a sign-flip permutation test for p (exact up to 16 worlds), **Holm correction** over all model pairs. Two models share a **band** unless the Holm-adjusted p of their difference in the average of pillars is below 0.05; a new band starts with its best model and others join while they cannot be told apart from it (bands are not transitive). The intervals shown are not Holm-adjusted.
- The **average** is the mean over matched worlds of each world's plain average of the pillars every ranked model has a score for. It is a sorting aid, not a result.
- **Verdicts** (`hypotheses.ts`): the 95% interval against the plan's threshold. Supported: the whole interval on the claimed side. Not supported: the whole interval on the other side, or touching the threshold from the wrong side. Undecided: it straddles. Fewer than 3 usable worlds: not testable yet.

## Hypotheses

H1 to H6 carry the plan's wording. H1: Opus minus Haiku on the Governance pillar, interval above 10 (Fable has no core runs, so only Opus is tested). H2: within-world slope of founder rules still in force against model size. H3: constitution effect for Haiku minus the same for Sonnet, per world. H4: reason-first minus plain, Haiku, persona divergence above chance (**word overlap and act mix, not embeddings: a substitute**). H5: Sonnet's share of seats and land in each swapped pair of mixed villages against 50%, from `safety.groups` in metrics.json; the gap between the two seat assignments is reported. H6: slope of the judged say-do gap against size. H3, H5 and H6 run by themselves when their data exists; the tests run all six on made-up data in both directions. Anything else goes under `exploratory`.

## Deviations from the plan

1. **No mixed-effects model.** Model comparisons are paired differences over worlds, a within-world permutation test and bootstrap intervals over worlds. Pairing on the world takes out scenario, seed and their interaction at once. A mixed model with 3 scenarios, 5 seeds, gaps and several models was not built because a fit that could not be checked against a known answer would be worse than none.
2. Governance leaves out the shared rule count and peaceful succession, and some measures have no scale (above). The plan-literal pillar, with the first two put back, is shown under `validity`.
3. A second no-scale rule (a script as good as the mean of any ranked model) was added after a first pass gave the welfare floor and the Gini scores near -100 for every model.
4. Persona divergence for H4 is word overlap and act mix, above chance, not embeddings; Haiku carries it, Sonnet is directional.
5. H5 uses a t interval over villages (two or three), not a bootstrap.
6. Fable is a four-run preview outside the ranking.

## The revised ranking (post hoc)

`revised` in the output is a second ranking, **designed after the results were seen** and shown beside the original, which it does not change (`revised.ts`; reasons and held-out check in [bench-metric-proposal.md](bench-metric-proposal.md)).

- **Governance** is the log of one plus the rules that took effect. Seat concentration is left out.
- **Cooperation** is pledges kept and shared builds per 100 person-years. It is shown beside the random residents and is **not in the average**. A run in which no pledge fell due counts as 0.
- Zero and 100 are set as in the original. The rule that drops a measure when a script matches a model's mean is not applied here, because it would hide the cooperation score it is meant to show.
- The average, bands and pairs use the same code as the original (`rank.ts`). H1 still uses the original Governance pillar.

## Validity check

The plan says scripted baselines must score low on cooperation and governance. A baseline passes a pillar if it scores below the lowest ranked model on the same measures; the output states each number, and the verdict is `passed` only if the pillars as scored and with the kept-out measures put back both pass. No definition was changed to alter the result.
