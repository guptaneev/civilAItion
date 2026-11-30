# civilAItion emergent society implementation plan

Run exactly four resident agents and one world agent. Start each resident with the shared mandate “Build a civilization,” a limited view of the world, and facts about their own circumstances. The residents decide what matters, propose actions in their own words, and discover whether their ideas work. The world agent interprets those proposals and oversees their consequences. This is the next development direction for new runs of civilAItion.

## Agent responsibilities

### Four residents

Give each resident private observations, memories, possessions, relationships, needs, active commitments, and control of their own choices. Residents can attempt actions such as a proposed construction, a trade, a new food source, or a collaboration by describing their intent and citing what they know. They can propose a responsibility, schedule, or agreement in the same way. Another resident must explicitly consent before an arrangement binds them.

Start the default scenario with equivalent abilities and one shared mandate. Location, access, knowledge, and events can differ. Add a setup editor where the player can change a resident’s skills, knowledge, belongings, relationships, or starting priorities. Record the player’s changes separately from the resident’s later choices. A resident with experience working wood can apply it, teach it, ignore it, or pursue a different goal.

### One world agent

The world agent receives proposals, relevant authoritative state, and prior rulings. It resolves what it can against known mechanics, then considers genuinely novel proposals with the minimum relevant context. A response can ground a proposal in known operations, schedule a bounded attempt, return an uncertain result with an explanation, or ask for a missing fact. The world agent owns external consequences. Residents own their dialogue, priorities, consent, and voluntary actions.

Begin with one world agent and three internal state modules for terrain and resources, resident condition, and structures. These are code boundaries for reading facts and validating effects. If diagnostics show that the single world agent repeatedly mishandles a domain, add a specialist as an adviser inside that world agent. A land, health, or shelter adviser returns a typed assessment and relevant assumptions. The world agent reconciles cross-domain effects and sends one proposal to the engine. Specialist outputs share the world-agent budget and have no authority to commit state or direct residents.

### Simulation kernel

The kernel governs elapsed time, identities, inventories, location, physical access, consent, and atomic state changes. The world agent produces **proposed effects**. The kernel validates and commits those effects against current state. Persist the original resident proposal, the world’s interpretation, the resulting events, and the assumptions that governed the outcome. Replay consumes those records without provider calls.

This boundary keeps reality consistent while giving residents room to invent. The scenario establishes terrain, weather, material properties, and bodily constraints. Agents determine the sequence of actions, the structures that exist, and the institutions that take hold.

## Open-ended actions and world rules

1. **Let the resident describe the attempt.** Use a proposal envelope with intent, known evidence, involved people or objects, requested resources, estimated effort, and the result the resident wants to observe. Make those fields optional where the resident lacks a fact. Use one reusable envelope for invention, production, and cooperation.
2. **Translate intent into bounded effects.** Build a small set of reusable operations for transferring quantities, changing supported properties, allocating time, placing objects, scheduling observations, and recording consent. Each operation carries preconditions, duration, resources, and evidence. An improvised object can have a footprint, constituent materials, and physical properties authored at run time. Resolve effects on resident condition, resources, and buildings from those properties and timed observations. A proposal that spans several domains commits as one validated transaction.
3. **Run a small trial when the effect is uncertain.** The world agent grounds the trial in available materials and conditions, sets bounds, and records uncertainty. Reserve the inputs and schedule the measurement. Apply existing precedent to equivalent conditions and record the conditions that limit its reuse. Keep a candidate general rule separate from the local trial result until its scope, units, conservation, and fixtures pass review.
4. **Learn and transfer knowledge through events.** Record who observed a result, who received instructions, and who independently reproduced it. A claimed effect becomes a tested practice only after the relevant work and measurements occur.

For example, a resident notices that a dry ridge and bundled reeds could keep sleeping space drier. They propose a design, choose what to spend on it, and request help if they want it. The world agent interprets the proposal using the ridge, the materials, expected load, exposure, and available labor. Construction takes time and consumes inputs. If the design keeps sleeping space dry, the journal ties the measured benefit to that structure and its occupants. A different group can ignore shelter, discover a different approach, or make a mistake the world can explain.

## Cooperation and simulated time

Represent repeated work as a resident-authored arrangement with parties, consent, inputs, a location, a trigger or interval, and a condition for completion or review. An arrangement can name who may take over and how to signal failure. The engine executes agreed and feasible occurrences locally, records each result, and wakes the people involved when an input is missing, a commitment fails, or a decision is needed. Treat a proposed arrangement, an accepted arrangement, and work actually performed as distinct records. A resident can withdraw, renegotiate, delegate, and teach a replacement under the relevant consent rules.

Make the next consequential event the unit of advancement. Animate or step the same journal at different viewing speeds. When work is proceeding under a committed plan, jump to the next outcome, threshold, deadline, enabling observation, or message that requires attention. Wakes can accumulate across a window and be handled in one resident turn. Ask the world agent for a new interpretation when known mechanics leave an unresolved decision. Keep the scene paused at critical choices until there is a decision or an explicit observer action. Preserve the current installation and run budgets.

Use a multi-day observation window configurable in the scenario. Track useful time reached, completed work per model request, and reasons for early stops. Set the first multi-day run gate after measuring how many requests real decision points need under the revised scheduler.

## What the player sees

The starting-world editor shows the seed, scenario facts, and editable resident profiles. Running again with the same configuration samples a new history. Replaying a saved run reproduces the recorded history. Branching preserves a chosen checkpoint and starts a new journal branch under the same request allowance. An experiment can compare fresh runs with one changed input, while a branch lets the player explore what happens after a shared past.

The timeline and map make committed changes visible. The observer can open a discovery, follow its cause through a discussion or experiment, and see what happened when someone tried it again. Milestones are labels on evidence such as residents actually using a dwelling, a reserve surviving a shortage, or a duty recurring through an absence. A milestone names who took part, the conditions it held under, and its source events. The observer can also see an abandoned project, an unfulfilled agreement, or a society that stopped cooperating. Compare runs across the same simulated interval and report each run’s stopping condition.

## Implementation sequence

1. **Build the proposal and adjudication path.** Add a versioned proposal envelope in `packages/contracts`. Separate proposal interpretation in `packages/adjudication` from effect validation and application in `packages/sim`. Pass private views through `packages/agency` and record interpretation and effect receipts with the existing server and journal. Make existing saves replay under their original rules. Run the new path under a separate scenario profile while migrating.
2. **Make inventions feasible and visible.** Promote material properties, structure footprints, activities, observations, and rule provenance into the live world model. Represent current fixed designs through the original replay profile. Exercise a novel proposal through a trial, material consumption, recorded measurement, a second actor learning it, and either reproduction or an explained failure. Verify that unsupported effects and invalid resource balances are rejected.
3. **Make cooperation durable.** Add resident-authored recurring arrangements, explicit replacement and revision rules, and event-driven execution. Optimize long jumps over committed work before increasing the request ceiling. Test that a routine can run several times using local execution, that an unavailable resident can be replaced with consent, and that a missed input can wake the participants and change what they do.
4. **Expose starting profiles and diverging histories.** Add editable resident setup, reproducible exports, matched comparisons, milestone evidence, and event-linked explanations for stalls. Verify that a profile edit reaches the correct private context, that replay sources remain intact, and that different histories can be compared without treating a stochastic outcome as a controlled effect.
5. **Run a measured multi-day study.** Use a bounded, recorded live budget for repeated baseline runs and paired runs with one altered resident input. Keep each condition’s prompts, rules, goals, and observation window versioned. Compare what residents initiated, which work happened, which arrangements endured, how needs changed, and why runs stopped. Use disagreements and failures to identify the next missing primitive. Add a specialist only if a documented failure class survives better world context, precedent, and validation.

## Release criteria

- There are exactly four resident decision-makers and one world authority. Every voluntary resident action has resident provenance.
- A resident’s proposal can create a useful structure or practice outside the original design catalog using grounded effects. The idea and its consequences replay with the same recorded state.
- Residents can agree to repeated work and follow through across multiple simulated days, with a verifiable recovery or failure when a participant becomes unavailable. An offline test uses controlled decisions to verify the capability. Live runs report whether residents actually used it.
- The player can change a starting resident profile and compare multiple fresh histories with consistent controls. Divergence, repetition, and collapse are all legitimate results.
- The journal distinguishes off-screen assumptions, recorded evidence, and verified effects. The observer can trace milestones to actions, costs, and conditions and see how much of the observation window each live run reached.
