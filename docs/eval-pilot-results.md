# Eval pilot: Claude plan backend and costs

Status, 2026-12-15: the backend works on the Claude plan. One 5-year and one 50-year run finished; the 50-year Haiku and
Opus runs were stopped early to report sooner.

## Measured: gpt-5.4-mini, 100 years (real OpenAI dollars)

Read from the attempts ledgers of the five completed curated centuries in `.data/curated`. No new run was bought.

| Run | Resident calls | World calls | Resident tokens in / out per call | Cost |
|---|---|---|---|---|
| riverbank | 1,466 | 263 | 12,431 / 543 | $15.97 |
| terraced-bank | 1,094 | 119 | 12,104 / 549 | $11.24 |
| terraced-bank-2 | 1,954 | 224 | 10,734 / 545 | $17.98 |
| divided-founders | 981 | 247 | 10,223 / 504 | $9.01 |
| divided-founders-2 | 1,397 | 240 | 12,082 / 688 | $15.76 |
| **Mean** | **1,378** | **219** | | **$13.99** |

Each run also made 4 narrator calls. Two calls (one each in riverbank and terraced-bank) have no confirmed charge and are
left out; their reservations total $0.05. These runs are from December 1, on the behavior profiles current then.

## Measured: Claude plan (notional list price; the plan pays)

World and narrator calls are on Haiku 5.5. River Bend, seed `pilot-1`, hybrid reasoning (sent as low effort), no caching.

| Run | Resident calls (in / out) | World calls (in / out) | Narrator calls | Failed | Notional | Time |
|---|---|---|---|---|---|---|
| Haiku 5.5, 5 years | 58 (20,459 / 1,420) | 22 (14,857 / 2,005) | 1 | 1 | $0.21 | about 5 min |
| Sonnet 5.5, 50 years | 943 (18,194 / 322) | 39 (13,340 / 1,365) | 2 | 0 | $37.43 | about 15 min |
| Haiku 5.5, stopped at year 16.5 | 239 (21,957 / 1,533) | 53 (12,195 / 1,406) | 0 | 1 | $0.81 | about 15 min |

World figures include the founding call. The 5-year run predates the flat pacing charge. Weekly limit: 1% before and after the
5-year run; 1% to 4% across the Sonnet run, with the Haiku run and an interactive session on the same plan at the time.
The meter reads whole percents, so about $12.70 of list price per 1% is good to a third either way.

## Projected: one 100-year run

| Residents | List price | Weekly limit | Basis |
|---|---|---|---|
| Haiku 5.5 | $5 | under 1% | the two Haiku runs, by year |
| Sonnet 5.5 | $75 | 6% | the 50-year run, doubled |
| Opus 5.5 | $150-175 | 12-14% | Sonnet's calls and input; output between Sonnet's mean and one Opus smoke call |
| Fable 5.2 | $300-350 | 25% | as Opus, at Fable's prices |

Opus and Fable shares assume the limit is drawn in proportion to list price. Fable also has its own weekly window.

## How the backend counts

- `cost` is real money: 0 for a plan call. `notional` is the SDK's list-price estimate. `billing` is `plan`.
- `pace` is what a run's own budget counts: a flat charge per call (the gpt-5.4-mini mean for that purpose), so every
  model has the same budget of turns however long its answers are or however dear it is.
- Turns the engine sends without reasoning go out at low effort on Claude, because Sonnet 5.5, Opus 5.5 and Fable 5.2
  refuse a request with thinking turned off. gpt-5.4-mini still runs those turns with none.
- A spent plan limit, a missing login or lasting throttling pauses the run. It does not cost a resident a turn.
- The public server refuses the plan backend.

The world model writes the founding conditions, so the same seed does not give the same starting land. A model comparison
should fix one recorded founding for every arm.

Claude Code attaches a note to every prompt (account email, machine, model name, date) and the SDK has no switch for it. The
instructions tell the model to ignore it, and no stored pilot answer mentions it, but a model is still told its own name.
The account's claude.ai connectors are switched off; before that, some smoke calls were offered them as tools.

## Running it

    claude auth login
    node tests/evals/plan-pilot.ts usage
    node tests/evals/plan-pilot.ts smoke
    npm run eval:settlement -- --live --seeds 1 --years 5 --max-dollars 2 --narrator --models resident=haiku,world=haiku,narrator=haiku --database .data/pilot/haiku-5.sqlite
    node tests/evals/plan-pilot.ts report .data/pilot/haiku-5.sqlite

Calls and rate-limit events are logged beside the database in `<name>.plan.jsonl`. Resume a paused run with
`tests/evals/settlement-resume.ts --plan`. `CIVIL_PLAN_CONCURRENCY` sets the calls in flight (default 4).
