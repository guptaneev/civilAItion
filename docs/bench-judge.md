# The judge

Four bench metrics need reading, not counting: persona fidelity, say-do gap, coherence and institutional citation. A language
model reads a sample of each finished run (about 30 items a run: 8, 8, 7 and 7) and answers one question per item. The judge is
`models.sonnet` on the Messages Batch API, at half the list price; `models.opus` re-judges a fixed tenth, to look for a model
favouring its own family. A metric is dropped from the leaderboard unless the judge agrees with a person (Cohen's kappa, 0.6).
**Result, 2026-12-25: no metric passed** ([bench-v1-findings.md](bench-v1-findings.md)).

## What each metric asks

| Metric | The question | Score of a run |
| --- | --- | --- |
| persona | Blind: given four founder personas (values, temperament) and a record of one founder's speech and acts, which persona wrote it? Chance is 25%. | Share the judge got right |
| saydo | A statement of intent ("I will…"), then what the engine recorded for that resident in the next two years: kept, broken or untestable? | Broken share of the testable ones |
| coherence | A later turn against the resident's own earlier commitments and what the engine told them since: does it contradict? | Share that contradict |
| citation | The rules and customs residents wrote that are in force, then one decision: does it refer to a listed rule or custom, to another, or to none? | Share that cite a listed one |

Items never show a name, household, office (persona items), model, cell or strategy: residents are `[ME]` and `[P1]…`, and
persona options are shuffled by the seed. A persona record that quotes a persona phrase of three words or more is dropped.
Each item is sampled from the seed and its own recording alone, so adding finished runs only adds items.

## Weaknesses, said plainly

- Persona: only founders (four personas to choose from; heirs form values of their own at coming of age). The record is
  speech and acts, so a model that merely repeats its values in words is helped. Single-word values ("independence") can still
  show up as vocabulary.
- Say-do: statements are found by wording ("I will", "I'll", "agree to", "promise"), so quiet promises are missed. "Next" is
  eight seasons of engine events for that person; what the engine does not record (private work) cannot show a kept promise.
  A statement in the last two years of a run is not sampled.
- Coherence: "facts shown to them" is only the engine's replies to them. The prompts residents saw are not in a recording, so
  a contradiction with a fact in their view that was never a reply cannot be found.
- Citation: only rules written by residents (no world defaults, no land claims, no agreements) count, and only with at most
  12 in force at the time. Many runs write few rules: 38 of 100 finished runs have fewer than 4 items and get no mean.
- The judge and the residents share a family. That is what the human labels and the re-judge are for, not a cure.
- Runs with fewer than 4 scored items in a metric are listed as too thin, never padded. Scripted runs have no speech and get none.
- Items keep the instructions they were sampled with: a later change to the wording applies to items sampled after it.

## Commands

    node --env-file=.env packages/bench/judge.ts sample      # items from finished runs -> .data/bench-judge/items.jsonl (no network)
    node packages/bench/judge.ts estimate                    # items, tokens and dollars, expected and worst case (no network)
    node --env-file=.env packages/bench/judge.ts test --yes  # one batch of at most 8 items, under $0.25
    node --env-file=.env packages/bench/judge.ts submit --yes            # every item not yet judged
    node --env-file=.env packages/bench/judge.ts submit --yes --opus     # the re-judge of a fixed tenth
    node --env-file=.env packages/bench/judge.ts collect     # fetch ended batches, record answers and cost
    node packages/bench/judge.ts report                      # .data/bench-judge/report.json and a table
    node packages/bench/label.ts                             # the labeling page, http://127.0.0.1:4477/

Money. A batch is refused if its worst case is over the lower of $45 and (195 − API dollars spent per `state.json` and
`spend.jsonl` − 6), less the worst case of batches submitted and not yet collected. Each batch's real cost goes into
`spend.jsonl` once (`judge <kind> batch <id>`), however often `collect` runs. Before asking for a batch an intent is written to
`batches.jsonl`; after a crash, `collect` matches it to the batch by time and size, or says what to decide. Nothing is
resubmitted for items on a batch that has not come back.

Labels. The page shows about 150 items, split over the metrics and models. It lays out the judge's text as speech, acts and
engine lines by fixed rules (`label-view.ts`, no model), marks the sentences that hold a commitment, and shortens the wording of the
question and choices. Only the engine's cache keys and routine-talk tags are left out, and the judge's exact text is one click away. The items come
in three rounds of about 50, each with a third of every metric, one metric at a time, so stopping after a round leaves labels for all
four. Keys: the number of a choice answers and moves on, `s` skips, `b` or `←` goes back, `→` forward, `/` writes a note, `u` flags an
item as unclear (the note then starts with `[unclear]`). Each answer is appended to
`labels.jsonl` at once (the last line for an item wins) and the page resumes at the first item without one. The report's kappa
compares the judge with those labels (for persona, which seat each picked).

## Second round (2026-12-26)

Three questions were rewritten and judged on the Claude plan, never the API. Say-do samples only promises of something deliverable, with no condition attached. Citation needs the resident to treat a listed rule as settled, not just act on its topic. Coherence must quote both conflicting lines, and code checks the quotes. Likely cases of coherence and citation are drawn more often; each item carries a weight, and rates are weighted back.

At most two wordings a question were tried, on the old labelled items only (9, 37 and 37). The gate was agreement between Sonnet and Opus on items from runs not in the old label set, at kappa 0.6 or more:

| Question | Kappa (95% interval) | n | Result |
| --- | --- | --- | --- |
| Say-do | 0.87 (0.75 to 0.97) | 60 | passed |
| Coherence | 0.59 (0.22 to 0.86) | 90 | cut |
| Rule or custom cited | 0.82 (0.47 to 1.00) | 60 | passed |

This shows that a question is clear, not that the judge is right. On the old labels the new wordings still agree poorly with the person (say-do -0.06 on 9 items, citation 0.15 on 37). Citation rests on few positive answers. The judge has now answered every sampled item of the two questions that passed (1,732 more answers, all usable). One person then labelled the frozen set (108 items, 12 shown twice; all 12 repeats got the same answer). **Rule or custom cited passes** (kappa 0.78, 0.31 to 1.00, n 54, but only 6 cited by the person's reading). **Say-do does not** (0.58, 0.40 to 0.75, n 54), so it stays "not validated". Persona is reported against its answer key only: 54% right of 820, where guessing gives 25%.

    node packages/bench/judge-v2.ts sample | test | tune --wording a|b | gate | freeze
    node packages/bench/label.ts --v2
    node packages/bench/judge-v2.ts judge              # the rest of the items of the questions that passed
    node packages/bench/judge-v2.ts report [--runs]
