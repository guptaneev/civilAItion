# The bench: running the experiment

civilAItion Bench v1 compares Claude models and prompt strategies as the residents of a village. A cell is one run: a frozen
founding world, an agent for each of the four founding lines, and a fixed referee. `packages/bench/spec.ts` lists all 167
cells, their order, and every limit. Data goes to `.data/bench/` (not in git).

## Before the first run

    claude auth login                # the account whose plan pays for Sonnet, Opus and Fable residents
    npm run bench -- worlds          # founds the 15 worlds; live Haiku calls on the API

`ANTHROPIC_API_KEY` must be in `.env`. Haiku on the API founds every world and referees every run (but one pilot run with a
Sonnet referee, on the plan). Without a key those runs wait and say so; none changes its route.

Worlds are saved in `packages/scenarios/worlds/` and belong in git. An existing one is kept unless you pass `--force`. A run
builds its setup from the file, compares a digest of its starting state with the saved one, and refuses to start if they
differ. Only the persona cells may differ, in the founders' values and temperament alone.

Run the sweep from a checkout nobody edits (`git worktree add`): each run is a process that loads the code as it is at that
moment. Every run records the commits it was played with; a `+` marks uncommitted changes.

## Commands

    npm run bench -- start --only gate     # only these blocks or cells, comma separated
    npm run bench -- status                # reads files only
    npm run bench -- stop                  # runs pause after the scene they are playing
    npm run bench -- start --only all      # the whole sweep
    npm run bench -- list --only core
    npm run bench -- run <cell>            # one cell, in this terminal
    npm run bench -- metrics               # measures the finished runs into .data/bench/metrics.json

`start` leaves a process of its own behind, so closing the terminal does not end it. After a crash or a reboot, plain `start`
resumes with the same `--only` as before. `--retry-parked` gives parked runs another chance; `--accept-account` goes on with
another Claude account. The computer must stay awake: `caffeinate -is -w $(cat .data/bench/daemon.pid)`.

## What may run

- Four plan runs at once (Fable takes one slot while others wait) and ten API runs (`limits` in spec.ts). Half-played runs
  resume before new ones start.
- Nothing starts on the plan when the week is 95% used; Fable also has its own weekly window. A run that meets a limit pauses
  with every answer kept and resumes two minutes after the reset. A short limit only waits for its own reset. A limit with no
  known end is asked about every half hour with one tiny Haiku call.
- API dollars are set aside before a run starts ($4 for 50 years of API residents, $1 for a referee). API-pool runs stop
  starting at $150, everything stops at $195. The foundings count; another tool can add its spending as a line
  `{"at","what","cost"}` (microdollars) in `.data/bench/spend.jsonl`.
- Everything ends at 2027-01-02T19:00Z.
- A salted hash of the signed-in account is kept, never the email. If the account changes, plan runs pause.

## How a run ends

`complete` means the horizon was reached and the run replayed exactly. A run that does not replay, or is refused, is parked
with the reason. A crash is retried three times, then parked. An outage waits, for up to half an hour at a time, and never
parks. A process killed in the middle of a scene can lose the answers that were on their way: `uncertain` in the run's file
counts those turns.

## Usage per run

The plan's meter moves in whole percents and runs overlap, so each step is divided among the calls since the last one by list
price. Other use of the same account cannot be told apart and lands on the runs. After four finished Opus core runs the
measured share replaces the 6.5% estimate. If the forecast then exceeds what is left, mixed cells are trimmed, then Sonnet
prompt cells, never core ones; later measurements can bring them back. Fable's draw on the shared week is only counted once a
Fable run has been measured.

## Files of a run

`.data/bench/runs/<cell>`: `.sqlite` (the run), `.json` (where it stands, with commits, prompt digests, profile and metrics
version), `.log`, `.plan.jsonl` and `.api.jsonl` (one line per call, no prompts), `.lock`. To play a cell afresh, stop the
bench, move all its files away and delete its entry in `state.json`.
