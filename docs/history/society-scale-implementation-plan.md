# civilAItion society-scale implementation plan

## Product goal

Start with four named people in a world the player can configure. Let their decisions change the settlement, its population, and the rules people live by. The player can run ahead by years, read a grounded summary, scrub back, and watch short low-poly reconstructions of consequential events. Settlements can thrive, divide, stagnate, or collapse.

The basic unit of play is a decision like **build a grain store**, **put the store under shared control**, or **move closer to water**. The residents choose goals, partners, commitments, and responses to setbacks. The world works out construction, labor, costs, upkeep, weather, and physical consequences. Buildings, agreements, knowledge, and family relationships become part of the state that later generations inherit.

## 1. Build on the existing app and replace the long-run engine

Keep the OpenAI connector and usage ledger, SQLite saves and replay, branch and comparison views, and the Three.js viewer. Reuse property, consent, and event-handling concepts from Local settlement. Give the new engine its own rules version. Preserve the current modes and saved histories under their original rules, and make the new mode the default for fresh long runs after validation. Avoid stretching the household aggregate chronicle into a detailed life simulation or making the player switch engines while a timeline runs.

## 2. Give residents meaningful actions at a usable level of detail

**Action threshold.** A turn can propose a physical change, economic commitment, social agreement, rule, or life decision that might matter to the settlement later. The world handles routine implementation. One turn can include one principal intent, a modest number of independent supporting decisions, and replies to several conversations. Start by allowing up to two supporting decisions and four outgoing messages per turn. Tune those limits after seeing the traces.

An intent carries a plain-language objective, a location or existing object when applicable, affected people, proposed terms, and the resources or authority the resident offers. A player-facing grain store action can stay as simple as “Build a shared grain store near the homes for the next harvest.” Affected residents must approve specific obligations and access terms. The proposer can do work with their own resources within their authority. They can still propose an unusual use for a facility or an arrangement the world has never seen.

Start with a small set of **world effects** the resolver can combine. These include creating or modifying a place, producing or committing resources, transferring ownership or access, changing an agreement, and teaching a skill. The action contract expresses the resident’s intent and leaves the choice of effect to the world. Unsupported ideas return a concrete limitation or a smaller feasible interpretation for the proposer to consider. The world can calculate the cost of a proposed project. It cannot accept a contribution, pick a successor, or set social policy on anyone’s behalf.

## 3. Give the world authority over outcomes and uncertainty

Use one world agent with deterministic subsystems for land, buildings, resources, and people. The world can interpret an unusual intent and return a bounded ruling with an expected duration, required inputs, a plausible effect, and sources of uncertainty. Validate the ruling against current state before it can reserve resources or create a project. Use local rules for familiar actions and recurring work. Cache a novel interpretation only when its relevant conditions match. Inference by the world belongs mainly at new or ambiguous proposals.

A project gets a location, sponsor, resource and labor commitments, an effect, and a lifecycle such as planned, in use, damaged, or abandoned. Its owner and access policy live separately from its physical condition. Later changes such as a different operator or a different use leave a clear record. Physical transactions must conserve resources and honor previously committed obligations. A ruling that would materially change approved terms goes back to the affected residents for approval.

Add **seeded uncertainty** to seasons, harvests, floods, and building wear. A scenario can change those risks. Exposure, building condition, and choices such as maintenance should affect the outcome. When a flood damages a facility, record the event, the facility’s prior condition, and what changed. The world can propose unfamiliar disturbances within scenario limits. A seeded scheduler and physical checks determine whether they occur and which objects are affected. Save applied rulings and random outcomes for exact replay.

## 4. Maintain one timeline with several speeds

Separate the settlement clock, the model-call scheduler, and the playback cursor.

- **World advancement.** Apply scheduled commitments, seasonal production, aging, wear, and resource consumption in batches up to the next relevant boundary. Use shorter intervals when the order of events can change an outcome. Preserve a record of physical events inside a jump.
- **Agent decisions.** Stop when pending consent, a missed obligation, a consequential denial of access, a project failure, a major environmental change, or a transition of authority could change what happens next. Wake the people involved and give each a consolidated view of new messages, facts, and pending terms. Include occasional strategic reviews so residents can initiate ideas in quiet periods.
- **Playback.** A previously generated year opens directly from history. Generating an unvisited year advances until the target, collapse, or a decision or budget boundary. Display progress, the actual last committed date, and the reason for any pause. Preserve the ability to resume.

In a dry season, most withdrawals may resolve automatically under an existing access agreement. A denied withdrawal that leaves a household short generates a receipt and opens a focused window. The parties can negotiate, find another source, or let the issue stand. A minor repeated stock fluctuation joins the next review. A changed offer, new claimant, or worsening shortage can reopen a dormant thread. Deduplicate wakes for the same change and group independent events without hiding their causes.

## 5. Keep conversations independent and financially bounded

Persist a conversation thread as messages, participants, referenced evidence, and proposed revisions. Let one resident respond to several messages while proposing or acting. Give separate turns to people whose assent is required and deliver each round from a consistent snapshot. Apply simultaneous decisions deterministically, surface resource conflicts, and let participants reconsider stale terms.

Start with one focused response round for routine business and up to three where a disagreement or a material revision remains actionable. Another round needs new facts, a changed offer, or a participant’s concrete request. A thread can end with acceptance, refusal, withdrawal, or an open issue that survives to a later review. Preserve precise consent to the accepted version. The world may explain feasibility, while residents write the conversation and decide the terms.

**A large run has a $20 estimated API ceiling.** Reserve estimated cost before dispatch against both that run and the installation budget. Apply independent caps on requests, prompt size, output size, and concurrent calls. Book known charges and retain reserves for uncertain attempts. Show estimated spend and remaining allowance. Use current recorded model rates at implementation and describe the cap as the app’s estimate.

Start with most of the allowance for resident turns, a smaller pool for unusual world rulings, and a reserve for later generations. Use a lightweight local summary for routine milestones. An optional generated narrative uses a separate allowance and cites recorded events. If an essential decision cannot be funded, pause with the pending thread and state intact. Keep the key server-side. Browsing and replaying a saved history uses no new model calls.

## 6. Make individual lives and institutions survive the clock

Represent named people with ages, family and household links, skills, roles, and places they live or work. Implement birth, childhood, aging, learning, moving, succession, and death as state transitions with timeline evidence. Model family formation and long-term commitments at a social scale. Use local rules to advance routine care and learning under established arrangements. Open agent turns for authority transfers, changes of household, and significant decisions about education, work, or property. Tie population changes to resources, care, and exposure through inspectable rules.

Start with four independently prompted decision-makers and keep four active seats in the first release. Let those seats follow named successors as the original people die or relinquish responsibility. Other people have distinct identities, occupations, rights, and affiliations, with routine actions following established arrangements. Show whose perspective an agent turn represents. If the tests show that this cap suppresses meaningful disputes as the population grows, evaluate bounded event-specific turns for additional people as a later experiment.

Keep facilities, land and access rights, agreements, and local knowledge as separate records. When a founder dies, the world updates entitlements under any existing rules and surfaces disputed or vacant roles. A later resident can take on a role, amend rules through the existing process, or let a policy lapse. Individuals can pass on knowledge through teaching or records, and plans can fail if nobody carries them forward. Keep dates and provenance so a later arrangement can be traced to its predecessors.

## 7. Make long histories playable and visually legible

Build a main settlement view around three things.

1. **The current snapshot.** Render the low-poly terrain, people, buildings, and visible activity from the selected state. The same site can become a busy public place, be inherited, change use, or fall into disrepair. Model changes must be traceable to the world state. Represent private activity in the public replay only when the player’s chosen observation settings permit it.
2. **A timeline that works at several zoom levels.** Offer a decade or generation view, a list of major events, and a way to go from a summary to its source events. Create summaries from actual changes such as places in use, unmet needs, new or abandoned agreements, deaths and successions, and effects of construction. Explain which observations support any causal interpretation.
3. **Short reconstructions.** Animate selected exchanges, project openings, departures, or damaged buildings from the committed event and its before and after state. Silence and ambiguous outcomes have room in the timeline. Keep reduced-motion and fallback rendering available.

Ship two entrances. **Recorded histories** are selected from real runs with visible turning points and divergent outcomes. They open at meaningful moments and play without a key. **New scenarios** let users choose founders, world conditions, starting stocks and knowledge, uncertainty, dates, and limits, then run with their own key. A curated history can also expose its starting scenario as an editable template. Include same-seed variants from year zero and forks from a committed point in history.

## 8. Implementation order and release gates

1. **Build a complete settlement decision first.** Implement a high-level facility proposal, a conversation with independent consent, world resolution, physical and access records, a material change that triggers a follow-up, and an inspectable playback shot. Use fixtures for deterministic failure and accounting tests, then confirm the same path can arise from general live instructions.
2. **Make years fast.** Add the event-driven clock, multi-message turn contract, quiet-period batching, resource accounting, and run-level $20 estimated cap. Compare against a simpler fixed review schedule at a matched time horizon and budget. Verify scheduling at simultaneous events, incomplete provider outcomes, and pause/resume. Confirm that saved replay and history navigation issue no model requests.
3. **Follow people through generations.** Add named lives, teaching, ownership history, disturbances, and succession. Verify more than one path through a handoff, including a voluntary change and a failure to replace critical work. Ensure the map and chronicle can show what persisted and why.
4. **Ship the game experience.** Finish the multi-scale timeline and snapshot animations, add curated recorded histories with source evidence, and release custom setup and comparison. Keep existing saves playable and test fresh installation, key entry, export, and playback at production scale.

Evaluate live runs at 100 and 250 years before a 1,000-year release benchmark. Repeat matched scenarios and vary one founder or starting condition at a time. Include a world-only control and record collapse, stagnation, and paid or technical pauses. Track linked conversations that changed terms, decisions that changed material outcomes, facilities that stayed in use, succession and learning, and calls and cost per consequential event. Verify accepted resident decisions against their model responses and rerun the saved histories deterministically.

The earlier 15/20 behavioral rubric remains a design target. Human realism requires matched human sessions plus independent scoring. The game release needs observable stories with credible agency and evidence, including runs where cooperation fails. Review each curated history for what makes it interesting and expose how it was selected.

## Design risks to test early

- **Time skips can hide drift.** Delayed consequences need explicit dates, relevant wake conditions, and strategic reviews. Compare scheduled advancement with a finer-grained offline reconstruction of the same decisions.
- **The world agent can steer too much.** Audit how often it changes feasibility, introduces disturbances, or supplies terms. Check that the same world facts and ideas receive consistent treatment and that consent always comes from the affected residents.
- **Conversation can get shallow or consume the run.** Compare the effect of the round limits on decisions, unresolved threads, and generation-by-generation spend. Measure whether replies change commitments.
- **Survival can crowd out every other goal.** Use scenarios with different access and environmental pressure. Calibrate against world-only controls and check for several possible trajectories. Leave the choice of what to build or organize with the residents.
- **Four seats can flatten a larger society.** Preserve visible individual lives and track whether excluded voices matter to the outcomes. Treat the number of active decision perspectives as an explicit design choice.
