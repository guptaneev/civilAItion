# Bench v1: plan for the remaining runs

Written 2026-12-25. 

> **Changed after this was written (December 25, 2:00 PM Eastern):** the runs were started the same day, not on Saturday. **Fable stays a preview**: only the three runs that stopped at year 20 are finished (River Bend 1, Terraced Bank 1, Divided Founders 2), which makes four full worlds, and no more Fable is played after that. The Fable schedule below is therefore not in use. Haiku goes first, then Fable. The start command is limited to these runs, so a plain `start` cannot begin others:
> `start --only persona-plan,route-controls,prompts-haiku-plan,century-plan,core-fable-riverbank-1,core-fable-terraced-bank-1,core-fable-divided-founders-2`

The original plan follows.

| | Runs | Residents | API, referee only | Time |
| --- | --- | --- | --- | --- |
| Haiku | 29 left, plus 7 control runs | plan, about 13% of one shared week | about $8 | about 11 hours, sharing four slots with Fable |
| Fable | 11 new, 3 to finish from year 20 | plan, 4.6 to 5.8 full Fable weeks | about $3.50 | 1 to 3 hours each Saturday, 5 to 7 Saturdays |

**Every resident call runs on the plan. The API total cannot pass $200.** $163.62 is spent, so $36.38 is left. Only the referee (Haiku, which plays the world) stays on the API, as in every other plan run: about $11 more, ending near $175. The bench stops everything that uses the API at **$185**, and sets each run's referee money aside before it starts. The last $15 is a margin for calls already under way.

The runs need the internet: every turn is a call to Claude. If wifi drops they wait or pause, and go on from the same scene.

## When

The weekly limits reset on **Saturdays at 2:00 PM Eastern** (`state.json`: 2026-12-26 19:00 UTC, a Saturday). Do not start Fable before that on December 26: the shared week was already 92% used when last read on December 20, and runs pause at 95%.

## Part 1: Haiku

| Order | Block | Runs | Why |
| --- | --- | --- | --- |
| 1 | `persona-plan`: individualist Divided Founders 2; both sides of River Bend 2 and Terraced Bank 2 | 5 | Completes the second seed |
| 2 | `route-controls` (added): cooperative Divided Founders 2, and plain Haiku on seeds 4 and 5 of all scenarios | 7 | Fair partners, see below |
| 3 | `prompts-haiku-plan`: 3 prompts x 3 scenarios x seeds 4 and 5 | 18 | Takes the prompt comparison from 9 worlds to 15 |
| 4 | `century-plan`: 3 scenarios x seeds 1 and 2, 100 years | 6 | The only 100-year runs |

Measured for 50 years of Haiku on the plan (3 runs): 0.28% of a shared week, $0.17 of API for the referee, 56 minutes. No century has been played; I count about 0.7%, $0.45 and a little over two hours each.

> **Footnote for every result that uses these runs:** the residents of the last 29 Haiku runs were played on the Claude plan, those of the earlier Haiku runs on the API. The plan route adds a short note of its own to each prompt, and Haiku behaves differently there: on three matched worlds it was right first time in 78 to 80% of answers against about 70%, and took 6.2 to 6.8 initiatives a year against 4.6 to 4.8.

**Why seven more runs.** The new prompt runs would otherwise be compared with plain Haiku runs from the API, and one persona run with a partner from the API, so a route difference could pass for a prompt or persona effect. The controls put both sides of each comparison on the same route. They cost about 2% of a week and $1.20. To leave them out, drop `route-controls` from the start command; those comparisons then stay mixed.

The new runs have `plan` in their names, so they cannot be mistaken for API runs.

## Part 2: Fable

**Goal:** the same 15 worlds as Haiku, Sonnet and Opus (3 scenarios x 5 seeds, 50 years). One is done. Three stopped at year 20 and can go on from there, which saves about 40% of each. Eleven are new.

What was measured on December 16:

| Run | Years | Fable week | Shared week | Time |
| --- | --- | --- | --- | --- |
| Divided Founders 1 | 50 | 45.5% | 19.0% | 59 min |
| Divided Founders 2 | 20 | 16.1% | 5.6% | 25 min |
| River Bend 1 | 20 | 13.6% | 4.8% | 20 min |
| Terraced Bank 1 | 20 | 13.8% | 4.7% | 20 min |

The earlier "about 30% per run" was too low for a full run. Only one full run has been measured, and its first 20 years cost more than those of the other three, so I plan with 45.5% for a new run and 25% to finish an old one, and expect 36 to 46% and 21 to 26%.

Schedule at the high estimate, using each Fable week up to the 95% stop. A run that meets the stop carries on the next Saturday.

| Week from | Runs finished that week | Worlds done |
| --- | --- | --- |
| Sat Dec 26 | River Bend 1, Terraced Bank 1, Divided Founders 2 (from year 20); River Bend 2 begins | 4 of 15 |
| Sat Jan 2 | River Bend 2, Terraced Bank 2 | 6 |
| Sat Jan 9 | Divided Founders 3, River Bend 3 | 8 |
| Sat Jan 16 | Terraced Bank 3, Divided Founders 4 | 10 |
| Sat Jan 23 | River Bend 4, Terraced Bank 4 | 12 |
| Sat Jan 30 | Divided Founders 5, River Bend 5 | 14 |
| Sat Feb 6 | Terraced Bank 5 | 15 |

At the low estimate it ends in the week of January 23. After the first Saturday the real figures replace these.

- Each week takes about 40% of the shared limit as well, and nearly all of the Fable limit. With Haiku, the first week comes to about 53% of the shared limit. Your own Fable use comes out of the same week and slows this down.
- The order keeps the three scenarios even, so stopping early still leaves something usable. **6 worlds (January 2 week)** is every scenario with two seeds, a first rough comparison. **9 worlds (three seeds each, January 16 week)** is a sensible place to stop if the weeks get too expensive. 15 matches the other models.

## Starting it on Saturday

One small code change is prepared in `.data/bench-build/`. It touches only which runs exist and on which route, the end date (now January 2, moved to February 13) and the API stop (from $195 down to $185); prompts, worlds, engine and measures stay as they were.

Lid open and on power. Run from the repo folder, in this order.

1. Keep a copy of the state and of the three 20-year previews.

```bash
mkdir -p .data/bench-before-fable && cp .data/bench/state.json .data/bench/runs/core-fable-* .data/bench-before-fable/
```

2. Put the new run list in the frozen checkout.

```bash
git -C .data/bench-checkout apply "$PWD/.data/bench-build/remaining-runs.patch"
```

3. Record the change, so that every run names the exact code it was played with.

```bash
git -C .data/bench-checkout commit -am "Bench: Haiku residents on the plan, the full Fable grid"
```

4. Let the three 20-year runs go on.

```bash
node .data/bench-build/reopen-fable.mjs .data/bench
```

5. Start. Four runs play at once: Fable has one slot while Haiku runs are waiting, and up to four after that.

```bash
node .data/bench-checkout/packages/bench/cli.ts start --only core-fable,persona-plan,route-controls,prompts-haiku-plan,century-plan --dir .data/bench
```

6. Keep the Mac awake, and freeze the runs if it sleeps anyway.

```bash
nohup caffeinate -is -w $(cat .data/bench/daemon.pid) >/dev/null 2>&1 &
```

```bash
nohup zsh .data/bench-build/sleep-guard.sh >> .data/bench-build/sleep-guard.log 2>&1 &
```

Look at it, or stop it:

```bash
node .data/bench-checkout/packages/bench/cli.ts status --dir .data/bench
```

```bash
node .data/bench-checkout/packages/bench/cli.ts stop --dir .data/bench
```

**Limits.** At 95% of a week the runs pause by themselves and go on two minutes after the reset, if the program is still running and the Mac is awake. Otherwise stop it, and on the next Saturday after 2:00 PM run this, then step 6 again:

```bash
node .data/bench-checkout/packages/bench/cli.ts start --dir .data/bench
```

Closing the lid is the main risk: on December 19 it cost one Opus run four turns, and that run had to be replayed. `stop` first, then close it.

**Check after the first hour:** `status` shows no parked runs, and the Fable share of the first finished runs is near 21 to 26%. If a new run takes over 50%, redo the schedule.

## Afterwards

1. `metrics` from the checkout, then the leaderboard. No usage.
2. Fable has to be added to the ranking in the leaderboard and hypothesis code, which now name three models. That is local work with no usage. The three-model ranking stays as published, with a four-model one beside it, because going on to the full grid was decided after the first results were seen. Until all 15 are done, four models can only be compared on the worlds Fable has finished.
3. The prompt and persona comparisons must pair runs of the same route; the code pairs by world only. Local work, no usage.
4. Seven tests describe the old run list, routes, end date or limits and need updating.
5. **Judge: skip it.** It failed the check against a person, so its scores would not count. Judging these runs later would cost about $4 to $5 of API (about $0.09 a run so far), which still fits under $200. It needs no new play, so it can wait until the questions are rewritten and labelled again.

## What was checked, without any usage

- In a copy with all network calls blocked, the three 20-year runs open at year 20 of 50 and are accepted as the same run. No turn past year 20 has been played yet.
- All 174 setups, the new ones included, are accepted by the engine with the referee on the API, and every finished run keeps its setup.
- In a copy of the real state, the queue starts River Bend 1 on Fable and three Haiku persona runs on the plan.
- Not known: whether the plan's Fable limit is still the size it was on December 16.
