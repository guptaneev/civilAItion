# settlement-v4 wave 1: shared rules for parallel streams

Five agents (A, B, C, D, G) work **at the same time in this one checkout** on branch `settlement-v4`. Read `docs/plan-v3.md` (the approved plan) and `docs/hardcoded-rules.md` first.

## Ground rules
- **Don't** commit, switch branches, create worktrees, stash, or run `git checkout`/`reset`/`restore` on any file. The integrator commits.
- **Make no live model calls.** Never pass `--live`, never read `.env`, and use fixtures and the fake transport only.
- **Edit only files you own.** Ownership is below; it comes from the foundation commit `21610f9`.
  - For shared files, use Edit on your own labelled section or rows only, and re-Read before each edit, since others are editing them too.
  - `packages/sim/settlement-r3/` and `tests/fixtures/settlement-r3-saves.json` are frozen. Never touch them.
- **Expect noise from other streams.** While others work, `npm run typecheck` may show errors in files you don't own, and other streams' tests may fail. Only fix errors in your own files. If one of your changes is blocked by another stream's file, write the request into `docs/v4-requests.md`, under a heading naming the stream it is for, and work around it with a narrowly typed adapter in your own file.
- **Fast loop:** `npm run test:settlement:fast` (about 8 seconds). Run the full `npm test` once at the end.
- **No hardcoding, which is the whole point of this build.** Any number, regex or keyword list that decides an outcome must be a Law or Plumbing row in `packages/sim/settlement-laws.ts`, or come from the codex or profile data. Never put an example object ("build a …") in any prompt, feedback string or scenario text that a model sees. Stream G is writing tests that will fail on both.
- **Saves must stay replayable.** Anything a model returns is recorded in the scene input, and the engine is deterministic given that input and the seed.
- **When you finish**, update your rows in `docs/hardcoded-rules.md` and report:
  - every file you changed;
  - which inventory rows you moved, and which you didn't and why;
  - test results;
  - interface notes for other streams;
  - anything you hardcoded, with the reason.

## Ownership
| Stream | Owns | Shared, own section only |
| --- | --- | --- |
| A, codex and economy | `settlement-economy.ts`, `settlement-world.ts`, `settlement-terrain.ts`, `rulingView` and `worldTurnView` in `settlement-views.ts`, **new** `settlement-needs.ts` | contracts `// ==== Stream A`, provider stream A block, laws rows, inventory rows |
| B, agency, prompts and people | `settlement-threads.ts`, `settlement-people.ts`, `settlement-profiles.ts`, `packages/scenarios/profiles/*`, `residentView` in `settlement-views.ts`, the `applyFork` founder-swap part of `settlement.ts`, **new** `tests/evals/settlement-tuning.ts` | contracts `// ==== Stream B`, provider stream B block |
| C, rules, institutions and governance | `settlement-actions.ts`, **new** `settlement-compiler.ts` | contracts `// ==== Stream C`, provider stream C block, plus `apps/server/settlement.ts` plan and request wiring for `rule_compile` |
| D, viewer, read routes and scenarios | `apps/viewer/*`, `settlement-read.ts`, `settlement-history.ts`, `packages/scenarios/settlement-scenarios.ts`, the read routes in `apps/server/settlement.ts`, `packages/store/portable.ts` | none |
| G, beats, gates and checks | **new** `settlement-beats.ts`, `tests/evals/settlement-study.ts`, **new** test files | contracts `// ==== Stream G` |

## Cross-stream interfaces (agreed now; build against these signatures)
- **A provides, in `settlement-needs.ts`:**
  - `householdShortfalls(world, householdId): { kind: 'food'|'shelter'|'water'|'materials'|'wear'|'sickness'; detail: string; severity: number }[]`. These are *physical* facts only, with no suggestions.
  - `codexDigest(world): { resources: …; kinds: …; techniques: … }`. A compact, view-sized summary.
  - A creates this file **first, within its first few minutes**, with the signatures returning `[]` or an empty digest, so B can import it immediately.
- **C provides, in `settlement-actions.ts`:**
  - `ownershipFromTerms(world, project): { owners: Owner[]; keeper: { household; person } | null; shares: Record<householdId, number> | null }`. This reads explicit `owners`, `keeper` and `shares` fields that C adds to `ActionTerms`, and falls back to the Law default (the sponsor's household) when the terms are silent.
  - A calls it in `finishProject` in place of today's automatic owners and maintainer logic.
  - C exports a stub version **first**.
- **G provides, in `settlement-beats.ts`:** `detectBeats(world, events?): Beat[]`. It is pure, read-side and makes no model calls. D's read routes and the timeline use it.
- **B's resident-turn schema** carries the action terms, including C's new `owners`, `keeper` and `shares` fields, and the explicit keeper, heir and seat fields from rows A8 and A9. C defines those fields in `ActionTerms` (contracts, in the C section or on the shared type), and B surfaces them in the turn schema and the prompt.
