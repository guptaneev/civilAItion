# Civilization release plan

## Target

Test how four independent founders and their successor households organize a society under shared physical constraints. Players configure the founders and seed, watch, pause, revisit snapshots, and fork a saved decision. Residents choose goals, terms, roles, and responses. The world accounts for the consequences and supplies evidence. The release targets local play using the player's OpenAI project key.

## Implementation sequence

1. **Separate the clocks.** Keep a deterministic annual world clock. Open bounded same-year decision rounds for new messages and joint offers. Sample early physical outcomes independently of the regular review interval. Show the review interval and relevant deadlines in each private view.
2. **Give households distinct stakes.** Use seeded access, adjustable proficiencies, personal stores, and household-level needs. Give consented projects a shared labor budget. Let residents combine production, construction, upkeep, knowledge transmission, and atomic resource exchanges. Record the concrete effects and blockers.
3. **Make institutions recoverable.** Preserve evidence of implemented work. Let archival knowledge and physical assets outlive contracts. Require fresh consent for successor commitments. Link messages, offers, counters, actions, and outcomes so a player can audit where coordination broke down.
4. **Make the live game the entry point.** Start from a live setup or a previous live save. Verify the key before simulation, preserve usage ceilings, allow paused lineage limits to be increased, and keep legacy replays reproducible. Keep fixture entry points in the development test harness.
5. **Render the chronicle.** Use the same low-poly terrain and resident figures on the selected historical scene. Show working and decaying structures, and briefly animate recorded work, messages, and exchanges. Label the snapshots as reconstructions. Keep controls available with reduced motion and without WebGL.
6. **Verify and calibrate.** Use unit and browser tests for consent, accounting, history, budget recovery, and the live setup. Use independently varied live seeds and profiles to measure behavioral evidence.

## Behavioral acceptance

Score a set of matched trials with five equally weighted dimensions. Give each dimension 0 for absent, 1 for attempted but isolated, 2 for repeated observable examples, 3 for sustained effects with causal evidence, or 4 for sustained effects and credible contrasting outcomes under changed starting conditions. A target of 15/20 means 75% on this rubric. Human behavioral validity remains provisional until the same protocol has a small human comparison cohort.

- **Response to need.** Residents react to household shortages and dependencies, with visible opportunity costs and plausible priorities.
- **Communication and consent.** Offers receive intelligible replies and revisions. Independent consent or refusal is visible and honored.
- **Specialization and exchange.** Distinct productive roles, interdependence, and resource exchanges emerge when justified by the conditions.
- **Invention and physical effect.** Resident-designed combinations improve or fail to improve a measurable condition, with a trace from the proposal to the outcome.
- **Continuity and divergence.** Later generations retain, amend, or reject earlier practices. Matched variants produce meaningfully different trajectories and can fail.

Include an inactive world control and repeated same-seed runs. Vary one founder profile at a time before crossing conditions. Report incomplete runs, API limits, and unsuccessful examples alongside successful ones. Keep the behavioral evaluation separate from the release's functional tests.

For human calibration, use four participants per session with the same private observations, shared world, and time-limited decision windows. Compare decision traces and resource trajectories on the same seeds. Ask reviewers to score traces without identifying whether participants were humans or agents. Report the spread across sessions and how often reviewers agree before interpreting any score as realism.
