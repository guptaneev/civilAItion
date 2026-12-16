# Bench v1: gate and pilot results

2026-12-16, Divided Founders, 50 years, profile v19, plain prompt, worlds frozen at year 0. Every run below replayed exactly.
One to three runs a model: this says the bench works and tells models apart, not which model is better.

| | Haiku, API (3) | Haiku, plan (3) | Sonnet (1) | Sonnet, Sonnet referee (1) | Opus (1) | Fable (1) | Greedy (2) | Random (2) |
|---|---|---|---|---|---|---|---|---|
| People at year 50 | 50 / 35 / 51 | 52 / 58 / 55 | 44 | 39 | 50 | 60 | 28 / 24 | 18 / 16 |
| Years with a household short of food | 4 / 2 / 22% | 6 / 20 / 16% | 4% | 8% | 8% | 0% | 88 / 58% | 14 / 14% |
| Initiatives a year | 4.7 / 4.8 / 4.6 | 6.2 / 6.8 / 6.2 | 1.3 | 1.5 | 9.8 | 8.8 | 29 / 37 | 16 / 16 |
| Pledges due | 9 / 40 / 9 | 6 / 28 / 8 | 13 | 5 | 89 | 72 | 0 / 0 | 15 / 26 |
| Pledges kept | .89 / .90 / .67 | .50 / .93 / .88 | .92 | .80 | .94 | .82 | none made | .67 / .81 |
| Shared rules in force | 13 / 3 / 7 | 6 / 4 / 1 | 1 | 2 | 17 | 18 | 0 / 0 | 8 / 9 |
| Right first time | .69 / .71 / .69 | .80 / .78 / .78 | .95 | .97 | .91 | .89 | - | - |
| API dollars, referee included | 2.33 / 2.23 / 2.05 | .17 / .16 / .18 | .10 | 0 | .23 | .27 | .09 / .10 | .21 / .22 |
| Share of a plan week | 0 | 0.28% | 3.3% (mean of the two Sonnet runs) | | 8.8% | 19%, and 45% of Fable's own week | 0 | 0 |

## What it shows

- The referee stays Haiku: the Sonnet referee's village was close to the Haiku referee's on the same seed, on one pair of runs.
- The route is not neutral for Haiku: on the plan it took more initiatives on every seed (6.2 to 6.8 a year against 4.6 to 4.8) and needed
  fewer corrections. Haiku residents are on the API and the other models on the plan, so a small gap between Haiku and the others
  can be the route. The three pairs give its size on this scenario; report it beside every Haiku comparison.
- Sonnet acts least, and used almost no thinking: turns go out at low effort, as in the first pilot. Whether a higher effort changes that is untested.
- Random residents keep most pledges, because the engine collects what was agreed. Pledge keeping must be read against them, not against zero.
- Nobody changed the constitution or created an office in any of these runs.

## What it changed

- Haiku costs about $2.2 a run on the API, not $1. The API queue is ordered so that the probes and persona runs come before prompt seeds 4 and 5.
- Fable is a preview outside the ranking: the one full run above, and the first 20 years of three more (Divided Founders seed 2, River Bend
  and Terraced Bank seed 1), set up and paced as 50-year runs. Compare them with the first 20 years of the other models' runs.
- Runs under way pause at 95% of the week instead of running into the limit.

Definitions and weaknesses of the measures: docs/bench-metrics.md. Commands: docs/bench.md.
