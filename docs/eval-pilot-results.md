# Eval pilot: Claude plan backend and costs

Status, 2026-12-15: the backend is built and tested offline. **No live Claude call has succeeded yet**: the saved Claude
login on the machine had expired. Claude costs below are projections, not measurements.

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

## Projected: Claude residents, Haiku 5.5 referee, 100 years (list price)

The mean token use above at list prices (per million tokens in / out: Haiku 5.5 $0.10 / $0.50, Sonnet 5.5 $2 / $10,
Opus 5.5 $4 / $20, Fable 5.2 $8 / $40), with no prompt caching.

| Residents | List price per century |
|---|---|
| Haiku 5.5 | $2.10 |
| Sonnet 5.5 | $39.70 |
| Opus 5.5 | $79.27 |
| Fable 5.2 | $158.42 |

On the plan these are notional. Unknown until a live run: Claude's token counts for the same prompts, thinking tokens,
the extra turn structured output may take, cache hits, and how much of the weekly limit a century uses.

## How the backend counts

- `cost` is real money: 0 for a plan call. `notional` is the SDK's list-price estimate. `billing` is `plan`.
- `pace` is what a run's own budget counts: the call's tokens at gpt-5.4-mini rates, for every Claude model. The budget
  decides how many turns residents get, so list prices would give a dearer model a shorter history. A wordier model still
  gets somewhat fewer turns.
- Turns the engine sends without reasoning go out at low effort on Claude, because Sonnet 5.5, Opus 5.5 and Fable 5.2
  refuse a request with thinking turned off. gpt-5.4-mini still runs those turns with none.
- A spent plan limit, a missing login or lasting throttling pauses the run. It does not cost a resident a turn.
- The public server refuses the plan backend.

The world model writes the founding conditions, so the same seed does not give the same starting land. A model comparison
should fix one recorded founding for every arm.

## Running it

    claude auth login
    node tests/evals/plan-pilot.ts usage
    node tests/evals/plan-pilot.ts smoke
    npm run eval:settlement -- --live --seeds 1 --years 5 --max-dollars 2 --narrator --models resident=haiku,world=haiku,narrator=haiku --database .data/pilot/haiku-5.sqlite
    node tests/evals/plan-pilot.ts report .data/pilot/haiku-5.sqlite

Calls and rate-limit events are logged beside the database in `<name>.plan.jsonl`. Resume a paused run with
`tests/evals/settlement-resume.ts --plan`. `CIVIL_PLAN_CONCURRENCY` sets the calls in flight (default 4).
