# Four-agent civilization simulator

## Build brief

Build a local experiment with four residents who start with one instruction, **“Build a civilization.”** Each has partial information and can form priorities, improvise, communicate, and change their mind. A separate **world agent** evaluates their proposals against the current state and records what happens. The primary view is a timeline and a four-person communication graph. A simple low-poly map shows where the people are and the visible results of their actions.

Start in a new project with separate saves. The architecture draws on lessons from Tideward and assumes a clean codebase. Use one OpenAI project connection for all four residents and the world-planning roles. Count model requests separately from local operations. The primary workflow is **New settlement → Connect OpenAI key → Test connection → Next scene or Play → inspect decisions and outcomes**. Ship a recorded demo and scripted mode that run without a key.

The experiment asks what four agents do with the same broad mandate, whether repeated runs develop similar relationships or practices, and what makes those patterns change. Start without assigned personalities, professions, private objectives, a civilization score, or a required solution. Four people are enough to observe coordination, influence, experimentation, and the persistence of local institutions. Claims stay scoped to behavior observed in this particular simulation and model configuration.

### What a successful run looks like

- Four people face a shared problem and see different parts of it.
- A person chooses an action based on an observation or a message. The simulator shows who learned what and when.
- A person tries a practical idea or makes an agreement. Resources, completed work, or fulfilled obligations change through execution.
- A second person can learn, dispute, replicate, or take over the work. The record shows whether they followed through.
- An observer can trace the result from a timeline or communication edge back to an actual decision, compare the same seed across fresh live runs, and see what the requests cost.
- The same recorded inputs replay to the same world state. Fresh model runs can choose different paths.

These are outcomes to measure across runs. Save stalled runs, failed designs, refusals, and agreements that fell apart.

## 1. Product decisions

### Player controls

- Create a settlement from a visible seed. Start each new save paused. A recorded demo opens at a known checkpoint and uses zero provider calls.
- **Next scene** advances to a meaningful simulated moment and authorizes its bounded AI work. **Play** repeats exactly that operation in a visible tab. **Pause** stops new automated requests and freezes forward scene progression.
- Playback pace controls real-time delay and animation duration. A history scrubber navigates recorded scenes. V1 has no fixed hour, day, or week advance buttons that could skip decisions.
- Add an explicit **Inject event** control once the core loop is proven. Seeded weather and resource pressures need no model call. A typed event can explicitly authorize a planning request to propose conditional timings. Record each intervention.
- Inspect an agent, project, agreement, route, resource stock, or incident. The observer can inspect a participant's private correspondence locally. Other residents receive only the information they can access inside the world.

### Lessons from Tideward

- Couple simulated time to decision opportunities. Slow inference can delay the next scene. The clock cannot silently run past a resident's chance to act.
- Put choices on the critical path of outcomes. Labor performed changes output. Agreements can change permissions. A promise and a completed action have separate records.
- Base every movement and placement on committed routes, occupancy, and work anchors. An animation cannot independently move a resident or grant a resource.
- Keep the map readable. Use four recognizable people, clear routes and sites, and visible changes to work and stock.
- Test communication, provider access, and replay as separate systems. An empty timeline should be explainable through delivery state, a pending turn, unavailable credentials, or a rejected action.

### Starting scenario

Use a small riverbank with high ground, a food cache, an exposed work area, a water point, and deposits of wood, reeds, and clay. Calibrate initial stocks to last several days if well managed. Weather varies by seed. Include at least two viable responses to each pressure. When rain threatens the food cache, people could move it uphill, improve the storage, or adjust how much they keep on hand. Show warning signs through local observations. Leave solutions out of initial prompts.

Give the four named residents the same opening instruction, **“Build a civilization.”** Give none of them an assigned leader, job, personality, trust preference, or secondary goal. Each can see their own needs, location, resources, and evidence. Food, shelter, and labor are constraints they can choose how to handle. Start the baseline with equivalent abilities and neutral relationships. Keep each person's observations local. For a separate comparison, vary one factual opportunity such as access to dry storage. Record rather than manufacture any resulting specialization.

V1 runs for 3–7 simulated days with exactly four decision-making people. A second seed changes starting ownership and terrain. A later continuity scenario makes one actor temporarily unavailable and observes whether the remaining three can sustain an agreement or routine.

Start with a small set of quantifiable rules. Use integer units for resource amounts, labor-minutes for work, and simulation coordinates for distance. Derive travel time from path length and movement speed. Each person uses food and water through recurring need thresholds. Accumulate inventory exposure under rain by storage coverage and material permeability. Converting fully exposed time into spoilage creates an observable resource sink. Accumulate work from logged labor at an accessible station and check for the reserved inputs on completion. Keep every coefficient versioned in the scenario pack. Calibrate the first fixture so both relocation and improving storage can improve the outcome, with different labor and capacity costs.

## 2. Technical architecture

### Stack and deployment

- **Runtime.** Node.js 24 LTS, strict TypeScript, npm workspaces and lockfile. Pin a supported Node patch at implementation kickoff. The first OpenAI adapter uses native fetch so every outbound attempt, timeout, and retry is accounted for in one place. [Node.js release lines](https://nodejs.org/en/about/previous-releases)
- **Server.** Fastify handles local sessions, validation, saves, commands, and server-sent scene updates. Bind to loopback by default. The production build serves Vite assets from the same origin. In development use a Vite proxy for the same API origin from the browser's perspective.
- **Client.** Vite, React, and Three.js. React owns controls, inspectors, and the accessible timeline. A separate renderer consumes read-only scene projections.
- **Persistence.** SQLite WAL with foreign keys, prepared statements, migrations, and crash tests. Use the Node SQLite module behind one repository boundary and serialize writes. Its Node 24 documentation marks it release-candidate. Keep remote calls outside transactions. [Node 24 SQLite documentation](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html)
- **Contracts.** Define runtime schemas in TypeScript with Zod. Generate compatible provider JSON Schema from a narrow wire contract and verify its emitted form. The engine additionally checks rules such as authorization, reachability, and resource conservation.
- **Testing.** Node's test runner for core and integration tests, a property-testing library for invariant sequences, and Playwright for the browser. CI uses seeded data and fake providers. Paid verification runs as a bounded explicit command.

### Repository layout

~~~text
apps/server/               HTTP, SSE, session, orchestration, startup
apps/viewer/               playback UI, timeline, inspectors, Three.js
packages/contracts/        versioned commands, wire schemas, projections
packages/sim/              reducer, action interpreter, time, mechanics
packages/agency/           actor views, memory, scheduling, provider port
packages/adjudication/     trial policy, precedents, rule validation and evaluation
packages/store/            migrations, journals, checkpoints, usage accounting
packages/scenarios/        seeded maps, materials, pressures, recorded demo
tests/fixtures/            protocol fixtures and recorded decisions
tests/e2e/                 browser flows and visual regressions
tests/evals/               behavioral scenarios and opt-in live harness
~~~

Keep the simulation independent of HTTP, rendering, OpenAI, and SQLite. It accepts commands or recorded decisions and returns events and receipts. One reducer applies those events. The orchestrator controls I/O; the renderer consumes state. Put each important invariant in one place. Share command identity, idempotency, budget reservation, message delivery, and action validation between real and fake modes. Use the same scene advancement path for Play, Next scene, and live evaluations. Replay consumes recorded inputs through the same mechanics. Introduce interfaces at concrete substitution points such as provider, store, clock, and seeded randomness.

### Domain records

- **World and rule set.** Save ID, lineage ID, seed, simulated minute, revision, scenario and reducer versions, rule-set hash, next ordered event, and reproducible random state. Version rendering independently.
- **Actor.** Stable ID, appearance, location or committed path, inventories, work, private knowledge, goals, intentions, commitments, skills, and trust. The server binds each turn to an actor.
- **Motivation history.** An actor can adopt, revise, or retire a self-authored priority. Record when it changed and any cited experience, conversation, or outcome. The initial motivation list is empty. The common mandate initially sits above it. Motives need no known cause if the actor has none to cite.
- **Place and topology.** Terrain, stocks, routes, restrictions, and capacity-limited anchors for standing, working, storing, and gathering. Store authoritative coordinates in simulation units.
- **Material lots and inventory.** Type, quantity in integer units, mass or volume, properties, quality, owner, container/location, and reservations. Record sources and sinks for regeneration, consumption, spoilage, and construction.
- **Project, recipe, and object.** Author, imported observations, parts, reserves, expected duration, tested conditions, completion criteria, and resulting capabilities. Recipes record who knows them and the governing rule version.
- **Message and knowledge.** Message ID, sender, audience, channel, thread, optional reply-to, send/deliver/read timestamps, delivered text, optional claim/object references, and delivery disposition. Knowledge carries source, confidence, and time.
- **Agreement and intention.** Parties, consent, scope, owners, due time, permission grants, completion evidence, and conflict disposition. Intentions hold a short next step, trigger, and expiry.
- **Scene, decision, ruling, operation, receipt, and usage attempt.** Causal IDs connect these records. Each decision records input digest, acting identity, schema/model/prompt/policy version, accepted envelope or failure, and provider attempt IDs. Usage lives in a separate accounting journal.

## 3. Action interpreter and open-ended invention

### Seven operation families

1. **Observe** an accessible site, object, experiment, or public record. Return typed findings with sources.
2. **Move** to an accessible anchor. Schedule travel, reserve a destination slot, and return a reason if a path becomes blocked.
3. **Transfer** material among a deposit, a person, an inventory, or a container. Validate consent, capacity, proximity, and quantity. Use the same operation for gathering, giving, and storing.
4. **Work** on an assembly, experiment, recipe, repair, or transformation. Reserve inputs, apply labor over simulated time, and resolve results through world rules.
5. **Remove** a component or clear an obstacle. Preserve or consume input materials through the same material rules.
6. **Communicate** with specific recipients, a nearby group, or a sign. Send short text and optionally attach a claim, a reference, a design, or a structured offer.
7. **Commit** to propose, accept, alter, reject, delegate, or cancel an agreement. A structured agreement creates a grant or reservation when all required parties consent. Saying “I accept” in dialogue expresses intent and leaves the formal agreement state as it was.

Allow a resident to describe an action beyond those seven operations through a typed proposal. Include the intended change, affected people or objects, proposed inputs and duration, and any prerequisites the resident believes apply. The world agent can resolve it through existing operations, request a small trial, ask for missing facts, or explain why it cannot happen under current conditions. This is the main route for unanticipated ideas. Existing operation names are useful affordances in a prompt, and proposals let residents try an idea without first naming its implementation.

### Run a bounded plan from one provider response

A decision envelope contains ordered operations and an optional future wake condition. Start with six operations, three message operations, two branches, and one saved new intention per envelope. Bound text, recipients, repetition, pending plans, and work per scene. Use typed predicates over known facts and receipts. Validate dependency references and reject cycles. Store an accepted decision once and assign stable operation IDs from the decision ID and sequence.

~~~json
{
  "operations": [
    {"id":"gather","op":"transfer","resourceId":"reeds-at-bank","quantity":3,"destination":"hands","dependsOn":[]},
    {"id":"fit","op":"work","projectId":"cover-prototype","dependsOn":[{"id":"gather","state":"completed"}]},
    {"id":"tell","op":"communicate","to":["agent-2"],"text":"Can you check the stored food after the rain?","replyTo":null,"dependsOn":[{"id":"fit","state":"completed"}]}
  ],
  "wakeOn": {"kind":"project_blocked","subjectId":"cover-prototype"}
}
~~~

Assume the agent is near the reeds and can access the project. The engine runs this locally, waits for the work to finish, and then delivers the message. An unsuccessful transfer skips the dependent work and message and can wake the actor on a failure condition. The model can make a new decision when a result changes what it wants to do. The authoritative ledger separately records proposals, scheduled work, effects, and outcomes.

Resolve competing transfers in a stable order and validate each against the committed snapshot. Reserve inputs at work start, debit at the rule's defined transition, and return only unconsumed inputs on cancellation. Use atomic operations when effects must succeed together, such as an agreed exchange. A second copy of a previously committed operation returns its original receipt.

### The world agent evaluates all proposals

Implement the world agent as one adjudication service with two modes. Every accepted resident envelope passes through the service, including ordinary movement and speech. For known operations it evaluates results using deterministic rules and produces typed receipts locally. For ambiguous choices with genuinely new mechanics it can ask the model for a contextual ruling. A model request is an escalation within the same world agent. Four residents plus the world agent describe the roles in the simulation. They do not imply five requests on each scene.

The world agent sees an authoritative snapshot with the rules, timing, prior rulings, and material, location, ownership, or consent facts relevant to the proposal. It returns a typed disposition, proposed effects, uncertainty, and a plain-language explanation. Mechanics, atomicity, and authority checks still gate application. It does not supply resident dialogue, assign motivations, or silently steer the story. It can establish external conditions and consequences. Fresh observations about those consequences go only to residents who can learn them.

Keep a single adjudication interface for local and model-assisted decisions. In each scene, run local checks first and gather truly unresolved proposals. A bounded referee request can consider a few related proposals with separate outputs. Preserve independent results and causal links. For the study, expose two modes, selective adjudication and rules-only. A small, explicitly budgeted audit can ask the model how it would judge a sample of already-resolved cases. Its answer is logged as a comparison and has no authority over those cases.

### Three routes for new ideas

**A. Recombine modeled properties.** Resolve novel designs with existing mechanics. A store with a reed cover combines capacity, permeability, exposure, duration, and component placement. General rules calculate effects. A recipe is a local plan another person can run if they know it and have access to the inputs. No new model tool definition is needed for a new composition.

**B. Referee a genuinely new mechanism once.** Record the design, intended measurable effect, and proposed trial. Run deterministic checks on available materials, time, and labor. After an agent commits to a feasible small trial, request one referee assessment if there is a referee budget slot. Give the referee the actual conditions, material properties, a test hypothesis and previous applicable rulings. Hide actor identity and unrelated narrative. The schema returns a disposition, bounded effect range, conditions, confidence, and an explanation or a request for a better test. A seeded policy translates a valid bounded ruling into a provisional trial result. Persist the ruling before applying its effect.

Keep provisional authority to the size of that test. A ruling can affect a small prototype or generate an observation. The engine still enforces conservation and consent. Missing evidence can leave an unresolved hypothesis. Cache a ruling by normalized mechanism, material/scale ranges, conditions, and policy version. Exact matches reuse it. New names do not reset precedent. Materially different conditions may justify a new test and a new request.

**C. Promote a reusable, tested rule.** For recurring or consequential mechanisms, have a separate model context propose a declarative candidate with typed inputs, required conditions, units, applicability ranges, bounded arithmetic and existing effect types. The compiler validates range, units, conservation, resource inputs, operation count, and non-recursive evaluation. Treat generated proposals as data. The runtime cannot execute model-generated JavaScript, shell commands, database commands, or external tools.

Promotion requires independent authored fixtures, boundary and failure cases, prior precedent checks, and human review in v1. Generated examples can accompany the proposal. A rule record carries input assumptions, rule version, approval, and test hashes. Replay uses the versions recorded in its save. New versions apply to future experiments through an explicit version selection, with a migration event if later enabled for an existing world.

### Check referee bias

The referee estimates a simulated outcome under stated assumptions. Its confidence is metadata. Validate equivalent proposals with renamed actors, reordered JSON, and different prose. Test that changing a relevant variable changes the result within the allowed range, such as heavier loads reducing capacity. Run at least one paired evaluation with the referee off. Label which discoveries rely on approved mechanics, provisional rulings, or an unresolved claim. Track the share of measured progress dependent on a provisional result so narrative success cannot hide that dependence.

## 4. Agents, communication, and cooperation

### What each agent gets and remembers

Build a private view per actor. Give the common instruction, current location and work, any self-authored priorities, needs and constraints, nearby affordances, observed stocks, unread messages, active agreements, relevant intentions, and a short set of observations. Cap both characters and tokens before sending. V1 retrieval scores typed associations, importance, and recency. Include source and time so “Ari told me” stays distinct from “I saw it.”

A user-visible statement of intent or rationale is a short model-authored summary. Record the message and facts referenced by the plan. Gather no hidden reasoning. Persist facts, private notes, and claimed beliefs with separate permissions. Keep the full social transcript in the local diary. Prompts include only bounded relevant excerpts. Protect the model instructions by marking messages, signs, and notes as quoted world data.

Use the same model snapshot and opening instructions for all four. Distinguish their perspectives through lived experiences and choices. An envelope may optionally adopt, revise, or retire a priority, with a short explanation and links to any known facts it cites. This update costs no extra request. Do not require periodic changes or infer an unspoken motive from dialogue. Track actions and self-reported motives separately. Let people receiving the same stimulus decide independently from their own views before reading each other's first responses. Later they can challenge claims, change their minds, or converge. Agreement and repeated choices are valid outcomes.

### Local delivery

- Assign an ID and journal a validated send. Queue delivery based on channel, recipients, location and time. A successful provider response alone has no dialogue until the interpreter accepts a communicate operation.
- Nearby speech can be delivered at the scene time if participants can hear it. A hand-carried note travels with its bearer and is delivered when its modeled condition is met. A posted sign is read by agents who visit and have access. For the first messaging milestone, use a simple settlement-local inbox channel with a one-minute delivery and label it as an abstraction. Add physical message channels once local messaging is reliable.
- Delivery records the exact audience, places the message into recipient inboxes, and enqueues relevant exclusive wakeups. The sender's outgoing message cannot directly manipulate the recipient's goals or grant resources. Attach typed claims or actionable offers when helpful.
- A recipient is marked read on an explicit read action or the commit of a valid decision that was given that inbox item, with the policy chosen and applied consistently. A failed provider turn leaves the corresponding unread entries available.
- A reply specifies the prior ID and shares its permitted audience, unless the model deliberately opens a new thread. Acknowledgment and reply are independent. No message disappears on scene advance, restart, key failure, or a rejected operation.
- Use per-recipient idempotency keys, unique send/decision IDs, bounded message and plan lengths, batched inbox wakeups, and positive simulated offsets for follow-up turns. A loose repeated social exchange may pause because of the scene allowance. Surface that scheduling disposition separately from a resident's choice to stay quiet.

### Work that survives a conversation

An offer can attach terms and a fulfillment condition. Acceptance records consent and optionally reserves the relevant resource. A completed transfer, a completed work order, or an approved measurement can fulfill the agreement. Arrival alone may be a prerequisite. Record the reason when a commitment expires, a participant refuses, or the material becomes unavailable. Wake the affected parties for important failures, and show them in the timeline.

Allow the residents to name a shared inventory, specify access and withdrawal conditions, allocate maintenance by rotation, or teach a recipe. The model supplies the terms. Engines enforce known permission and scheduling predicates. Track reputation changes from fulfilled and broken commitments with clear cause IDs and bounded values. Let an agreement last into future scenes, survive an actor's absence, and be renegotiated by its members. Measure what remains after the founding decision rather than treating a persuasive conversation as adoption.

## 5. Scene scheduler and simulated time

### Persist a scene state machine

Use explicit states for preview, world transitions applied, decisions pending, decisions accepted or deferred, effects committed, and scene complete. A paused scene is resumable. Scenes and operations carry stable IDs. Administrative events such as request usage changes do not create artificial simulation time.

1. Find the earliest meaningful next change from the local event queue and any approved conditional event outline. Candidates include an arrival, supply threshold, new observation, weather change, scheduled experiment or work completion, deliverable message, and commitment deadline.
2. Under a writer transaction, select an effective minute at or above the current minute, apply due finishes and physical changes in stable order, propagate observations and communications, then compute the ready decision set. Keep routine work and consumption between boundaries deterministic. Idle scenes need zero provider work.
3. Freeze the simulated minute while the selected agents decide. Freeze the snapshot for an initial cohort and assemble separate private views. Dispatch in a stable order and allow at most two provider attempts in flight globally. Accept independent responses in any wall-clock order and commit effects in the recorded order. On shared thresholds, revalidate at commit.
4. Deliver any committed updates whose time is due. Consolidate triggers per actor. If an actor already decided in this scene, the next relevant reply is eligible at a later simulated minute. Giving another person a chance in the same scene requires an available unprompted slot. Never permit an unbounded same-minute chain.
5. Close the decision window and write a compact projection of committed effects. Schedule new consequences through the same queue. Only then may Play start another scene.

Starting policy allows up to four initial resident decisions at one consequential moment, one shared adaptive follow-up, and one world-agent request for unresolved trials or novel proposals. All local adjudication still passes through the world-agent service. Use two concurrent requests maximum and reserve a small portion of the global budget for experiments. Priority is deadlines first, then actionable replies or failures, then discretionary planning. Break ties deterministically with per-actor aging and a rotation. Record who was eligible, who got a request, and the disposition of everyone deferred. On a critical choice that cannot be resolved because of quota, pause that scene at its frontier and surface the issue. An explicit **Continue with routines** option can log a skipped decision and continue with local actions. A hidden tab cannot authorize that choice.

Visits, measurements, and routine plans can span many simulated minutes. While agents await a future meaningful result, jump to the next boundary instead of prompting every minute. Enforce maximum horizon, local transitions per scene, repeated-work frequency, and absence of zero-delay cycles. Unless a late response still belongs to an active pending decision, keep it for diagnostics only. Do not apply it in a different save, branch, or invocation.

### AI-proposed timing and physical interruptions

Add typed event planning once the queue and decision barrier are tested. The model can propose a bounded list of prospective changes and windows, such as **+1 minute, signs of smoke become visible** and **+10 minutes, escalation if still uncontrolled**. Use a vocabulary of known triggers, observable conditions, and bounded effects. Unsupported facets can be described in the event record. The engine checks viability and timing, chooses a seeded point inside an allowed window when necessary, and schedules the milestones. Interleave them with real visits, resource movements, messages, and project finishes. If a response or weather change invalidates a precondition, cancel or revise the milestone and record why. Request a revised outline only when a material discrepancy cannot be resolved by the local rules.

Event planning is an independent request purpose. It can shape pressure and timing. It has no authority to write agents' responses, override the budget, or guarantee a rescue or technological discovery. Ordinary seeded pressures should be enough to host the core experiment without event planning.

### Playback and interruption

The server issues an expiring capability to a single visible active viewer. Renew every 3 seconds while playing, with a 10-second expiry as a fallback. Close the event stream or explicitly revoke on pause, visibility change, page exit, or takeover by a different tab. Order control commands by generation to reject stale refreshes. A manual Next scene gets a single-scene capability and never starts repeat play. A scrubbed history view, a passive tab, a disconnected browser, and opening Settings never authorize requests.

Check authorization before every outbound initiation, including rechecks, adaptive rounds, event/rule planning, and scheduled retries, with explicit Settings tests using their own units of authorization. In-flight requests can complete and be charged. Save their valid results and usage against that scene; further work that needs a request waits. Test both immediate revocation once acknowledged by the server and expiry after silent connection loss. If the process restarts, start paused, clear ephemeral capabilities, and recover pending scene state from the journal.

## 6. OpenAI integration, keys, and limits

### Provider protocol

Use the server-side **Responses API** with a pinned initial model snapshot **gpt-5.4-mini-2026-03-17**. Bind resident decisions and each world-agent purpose, such as adjudication, event planning, and rule proposals, to explicit schema names. Start with the same pinned model behind independent prompts, inputs, and budgets. Model overrides are explicit experiment settings that record the selected ID. A missing model should produce an actionable message. Avoid silently substituting a different model. [OpenAI GPT-5.4 mini model, snapshots, and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini)

Send the current bounded input and a strict JSON Schema through the Responses text format. Set **store to false**, omit provider tools, and supply context intentionally for each request. The local journal is the source of truth for memory and replay. Treat structured refusal, incomplete response, malformed envelope, and semantic rejection as distinct outcomes. Parse the documented response item structure and capture usage and request IDs even if no usable decision was returned. Never execute free-form model text. [Responses create reference](https://developers.openai.com/api/reference/resources/responses/methods/create) · [Structured Outputs guide](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses)

Start resident reasoning effort at low, with reported usage informing the tuning. Set a conservative maximum input envelope and output caps by purpose, such as 1,200 output tokens for a resident or referee and 2,000 for a rare rule proposal. Include reasoning tokens in the output ceiling and usage accounting as the API defines them. Run schema, model, and latency checks with opt-in fixtures before increasing caps. Log schema ID, model, latency, attempt/result status, token counts, and sanitized diagnostics. Do not log request bodies by default. An explicit local research export may include sanitized recorded prompts; ordinary saves need accepted output and provenance.

### Key flow and local security

- Label the control **Connect OpenAI key**. Accept a project-scoped secret in a masked field and send only to the loopback server in a POST body. Clear the field after submit. Store UI-entered keys in process memory. Never serialize them into browser storage, logs, save files, exports, analytics, error responses, or SSE.
- Allow an environment-supplied **OPENAI_API_KEY** for local development and automation. The launch logic can read configuration without sending traffic. Use ignored local .env and a blank .env.example. Restart requires reconnecting a UI key. Disconnect disables the active connector even when an environment key is configured, until the user explicitly enables it again.
- **Connect** can make one explicit model metadata check. Show “credential accepted” if that check succeeds. A restricted project key might not have metadata-reader permissions. Show that case as unverified and provide the separate **Test connection** control. A successful metadata lookup verifies only metadata access.
- **Test connection** sends one small, explicitly authorized structured Responses request with a harmless fixture, checks its schema and usage, and reports **Ready for live decisions** on success. A green connection without an inference proof should say what was verified. Never start Play on key entry or on test success.
- Bind to loopback by default, validate expected Host and browser Origin for mutations, use a same-origin session token, limit request body size, and reject credential-forwarding redirects. Only the fixed OpenAI HTTPS endpoint receives the secret. Fail closed on unauthorized callers. Stub the transport in tests to assert the key never appears in logs, payloads returned to the browser, or persisted state.
- Differentiate disconnected, metadata access denied, unauthorized, model unavailable, quota exhausted, temporarily rate-limited, timeout, refusal, invalid response, selected budget exhausted, and playable. Show last sanitized error, request ID when available, cooldown, scope, and remedy. A successful key check plus a pending message is diagnosable all the way from the inbox to the scheduler. [OpenAI API authentication and request IDs](https://developers.openai.com/api/reference/overview/) · [API error codes](https://developers.openai.com/api/docs/guides/error-codes)

### Hard request ceiling and spend estimate

**500 outbound OpenAI HTTP attempts per installation budget** is the default hard ceiling. Count metadata verification, connection probes, resident calls, referee calls, planning and rule proposals, plus any retries. Display purpose subtotals and distinct counts for inference and metadata calls. The ceiling is stored outside save history. Restart, replay, new saves, and forks cannot reset it. Use an explicit budget settings action to start a new allowance and retain the previous accounting ledger. Use a smaller sublimit for each evaluation or run, such as 100 attempts for the first experiment, and require both sublimit and shared limit to have room. Disconnected scripted mode and recorded replay spend zero.

Start with an independent **$5 estimated-spend ceiling** for the installation budget. Before sending, calculate a conservative upper reserve from the complete bounded input including instructions and schema, output allowance, model rate version, and no assumed cache discount. Use integer microdollars with upward rounding. If the model rate configuration is unknown, block live inference until it is configured. Compute on observed tokens for completed requests and show estimate provenance. The app total covers this connector's activity; compare actual billing and activity across other clients in the OpenAI dashboard. Where available, enable a project spend limit as a separate account control. Provider enforcement can lag. [OpenAI project budgets and spend limits](https://help.openai.com/en/articles/9186755-managing-your-work-in-platform-with-projects)

For a completed text request with usage, calculate the estimate as uncached input × input rate + cached input × cached rate + output × output rate. Do not add reasoning tokens again when already included in output. At the documented GPT-5.4 mini rates, 3,000 uncached input tokens and 1,200 output tokens cost about **$0.00765 per request**, or about **$2.30 for 300** such requests. Usage varies by request, and the model can hit the spend ceiling before reaching 500 attempts. These are planning figures. [Model rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini)

Reserve both count and spend atomically in SQLite before initiating any outbound operation. Write the authorized attempt intent and reservation before transport. Cancel an unused reservation only when the process knows the request never started. Settle the observed usage once. For timeout or crash with unknown delivery/billing state, keep its attempted slot and conservatively hold its cost reserve as uncertain spend. Never automatically resend an ambiguous request from a recovered scene. Preserve accepted model output in the local journal before executing it. If storage is unavailable, fail closed before any remote attempt.

Disable implicit transport retries. Allow at most one explicit retry of a known retryable failure, with provider Retry-After when given, bounded jitter otherwise, and a fresh authorization and budget reservation. Distinguish request-rate 429 from balance, project limits, and quota codes. Auth, quota, unsupported model/schema, and malformed requests need user action or configuration changes. Refusals and incomplete decisions have visible dispositions and cannot spawn unbounded reformulation. [OpenAI rate limits](https://developers.openai.com/api/docs/guides/rate-limits) · [Billing and quota error guidance](https://help.openai.com/en/articles/6614457-troubleshooting-api-usage-and-spend-limits)

Show attempted/remaining requests, confirmed input/cached/output tokens, estimated confirmed spend, estimated reserved/unknown spend, current run cap, and next actor or blocked reason. Account separately for live calls generated by test and experiment harnesses. Diagnostics can correlate messages with next eligible decision, attempt, and receipt using local IDs and the OpenAI request ID.

### Starting allocations and measurement

For the first live run, cap at 100 calls. Allocate up to 70 resident decisions, 12 material follow-ups, 10 referee/planning calls, and 8 connection checks or retries. Reserve these as purpose allowances under the 100 total, with any policy for unused allocation made explicit. An illustrative larger run with 120 consequential scenes, two resident requests per decision scene on average, 40 adaptive requests and 20 retries costs 300 attempts before additional referee calls. Treat scene count, model latency, and cost as measured outputs. Reduce prompt size, trigger frequency, or speculative adjudication before increasing default limits.

## 7. Persistence, API, and observable state

### Store boundaries and recovery

Use append-only world events keyed by save ID and revision. Store operations and response records with unique IDs. Checkpoint canonical simulation state periodically and at branch creation. Put projections, pending scenes, decision ownership, and an outbox for scheduled local effects in the same transaction as the events they describe. Make migrations transactional, test opening the prior fixture, and export a manifest with world version, seed, rule definitions, and event range. Exclude all credentials from exports.

Use one installation SQLite database initially. Keep budget periods, attempts, reservations, and run sublimits in installation-wide tables alongside save-scoped tables. This lets authorization and pending decision state commit together while keeping accounting independent of history. A scenario save fork copies world and local history at the selected revision and shares the installation budget. Lowering a cap below already-used amounts blocks subsequent attempts. User-visible budget reset creates a new accounting period without deleting old usage. Every in-flight attempt retains its original period when it settles.

Test failure at each boundary. If the server stopped before commit, reload the previous consistent revision. If it stopped after commit and before sending to the browser, resume streaming committed updates. If it stopped after authorizing an external request and before durably recording the response, recover it as uncertain. Abort any orphaned local lease and surface manual retry only if budget and policy allow it. Model calls may execute at the provider even if the application can't recover their results. World effects are idempotent.

Replay modes:

- **View recorded history.** Reconstruct authored events and UI cues with no remote traffic.
- **Verify engine determinism.** Re-run the recorded inputs through the original rule set from the initial seed. Compare a canonical projection hash after each scene. Exclude wall-clock timings and usage metadata from the world hash.
- **Branch a live experiment.** Fork at a chosen revision, share accounting, optionally select an explicitly recorded variant, and ask the model for new decisions only after consent and playback. Fresh provider outputs can differ.

### Minimal local API

Use versioned commands and a client command ID for retried POSTs. Mutations include the expected world revision or active scene ID depending on scope. Return accepted or duplicate receipts with the committed revision. Browser connection and budget commands use their own revisions so an advancing scene cannot make Pause stale.

- **Saves and projections.** Create a new paused save from a seed, list saves, load an initial snapshot, inspect records, replay and fork by revision.
- **Playback.** Acquire or renew a visibility-bound capability, revoke it, and request one scene. Keep playback permission independent of static reads.
- **Provider.** Connect, explicitly verify live inference, disconnect, and read sanitized status. Ensure model request dispatch always passes through one counted provider entry point.
- **Usage and diagnosis.** Read counts and estimated spend, show deliberate allowance changes, and pull bounded diagnostics for a scene or message.
- **Server-sent updates.** Send up-to-date snapshots on connect, incremental events keyed by revision after commit, and a resync when the client has a gap. Reject out-of-order projections in the viewer. Read/reconnect alone has no side effect.

Every important chain uses IDs and typed states. A communication trace can show message created, delivered, actor eligible, decision queued, provider authorized, accepted envelope, reply delivered or deferred. A project trace shows who proposed the idea, supplied materials, reserved a work spot, committed labor, and implemented a result. Diagnostics distinguish runtime fault, model refusal, failed engine validation, blocked/late conditions, intentional no-op, or no eligible turn.

Initial route names and response contracts can be fixed before parallel front-end and engine work.

~~~text
POST /api/v1/saves                        Seed and scenario version → new paused save ID
GET  /api/v1/saves/:id/snapshot           Latest revision, scene state and public projection
GET  /api/v1/saves/:id/stream              Snapshot or ordered events; resume by last event ID
POST /api/v1/saves/:id/scenes/next        Command ID and expected scene → accepted receipt
POST /api/v1/saves/:id/playback           Play, renew, or pause with viewer ID and generation
POST /api/v1/saves/:id/forks              Parent revision and command ID → new paused branch
POST /api/v1/provider/connect             Secret input → sanitized connection state
POST /api/v1/provider/test                Explicit authorization → one probe receipt
POST /api/v1/provider/disconnect          Revoke the active connection
GET  /api/v1/provider/status              Sanitized connection and error state
GET  /api/v1/usage                        Installation and active-run usage summaries
~~~

Define fake ProviderPort, WorldStore, UsageStore, and Clock implementations before making transport or persistence mandatory. A fixture should exercise the real orchestrator and engine while swapping only the provider or clock. Rate and scene policy changes belong in versioned inputs, with a checked default configuration and a saved selection per run.

## 8. Low-poly viewer

### Make the network the main view

Start with a four-node directional communication graph and a scrollable causal timeline. A delivered directed message adds a communication edge. A reply adds an edge in the other direction and carries its source message ID. Track knowledge transfer, collaboration, consent and fulfilled work as separate filters so frequent messages cannot masquerade as cooperation. A group message counts as one authored message with separate deliveries to each recipient. Keep the world agent outside the social graph and show its rulings as causal events in the timeline.

Clicking a person, edge, or time window should expose the underlying messages, decisions and outcomes. Provide a selector for authored, delivered, and replied-to messages, and a filter for actions that cite a specific message. Mark recorded causal links separately from actions that merely happened after a message. Store the graph as a projection from the same log used for the simulation. Add a comparison view for runs with the same starting seed. Show each agent's motivation changes in their inspector alongside the evidence they chose to cite, and show opportunities and deferrals alongside silence.

### Keep the low-poly map lightweight

Start with one small terrain mesh, a river, paths, five to eight sites, resource piles, four people, and visible project stages. Simple generated shapes are enough. Use a generic footprint and label when an invented object has no custom mesh. An idea can change the world and appear on the map immediately through its semantic state. It needs no new bespoke asset. Continue visual work when it helps observers understand what happened.

Use an isometric or orthographic default camera with pan, zoom, and optional follow. Keep the entire settlement frameable. A click selects a person, project, stock, or path. The inspector shows a short goal, current work, last meaningful message, and next known commitment. Opening an inspector does not send an AI request. The timeline defaults to material changes and messages that mattered, with filtering to show all receipts if needed.

### Avoid Tideward's movement and placement problems

- Use map-authored navigation nodes, edge widths, approach points, clean scene-unit conventions, and an anchor registry. The engine assigns an approach, work spot, storage bay, or stand point with occupancy limits. The viewer draws at those coordinates and uses canonical pivot heights.
- Occupied and reserved spots are distinct. Reserve the destination when the plan requires it. If all spots are occupied, queue at a designated waiting point. An object being built reserves its footprint and can mark the affected route unavailable at the appropriate stage.
- Draw movement as interpolation along committed route segments. Sample the terrain at the rendered point, rotate only for a non-zero segment, and remove duplicate waypoints. Never cut corners by interpolating directly between distant endpoints. If the route version changes, use the committed current pose and new route.
- Late updates, fast replay, and seek need a stable settled pose at the authoritative state. A debug overlay exposes route nodes, reserved footprints, and actor capsule extents to reveal clipping.
- Show carried material between source and destination, then change the corresponding visible stock. Show build stages from project receipts. A refusal can appear as a timeline event, while a failed arrival leaves the agent visibly at the reason it was blocked.
- Show a message indicator on delivery or spoken action, with concise content in the timeline. Keep events readable when movement and communication happen at once. Provide reduced motion and a semantic timeline so the full experiment remains inspectable without the animation.

Target stable 30 fps or better on a named reference laptop and browser with four moving agents and the fullest v1 scene. Measure after warming assets, document the device and sampling window, and track slow frames and paint regressions. A renderer budget is useful only when the actions are legible. Functional placement tests and viewport snapshots carry the correctness gate.

## 9. Testing and evaluation

### Commands and test modes

- **npm test** runs pure engine, schema, storage, and fake-provider tests offline.
- **npm run test:e2e** exercises the real local browser and server with a fake provider. Use no real key. Fail if the browser or test process attempts a real OpenAI connection.
- **npm run eval:replay -- --seed ...** runs a recorded or deterministic scripted comparison, emits machine-readable metrics and report, and verifies replay hashes.
- **npm run smoke:openai -- --max-requests 8** is opt-in and bounded before first dispatch. Require a key and the explicit live command. Stop on failure. Use a separate evaluation save and the shared accounting layer.
- **npm run eval:live -- --seed ... --max-requests 100** runs a bigger experiment only when requested. Live tests publish rates and individual traces; they are separate from routine CI.

### Deterministic core tests

- **Property tests.** Resources stay nonnegative and balances reconcile with extraction, transfer, consumption, loss, and production. Reservations never exceed available lots, crew or standing capacity. Only authorized people can claim stock or change agreements. Time and revisions are monotonic. Actor count stays four. Conflicting orders settle once. No infinite follow-up or zero-delay work chain.
- **Actions and contracts.** Cover invalid fields, unsupported target, unknown message, unauthorized receipt reference, atomically exchanged inputs, dependencies, cycles, work completion, cancellation, a competing claimant, and repeated IDs. The same action mechanics are exercised by fake and live providers.
- **Communication.** Test each send/deliver/read/reply transition and recipient filtering. Hold a response open while the window is active. Confirm a due message still appears after restart and the same operation issuing twice sends it once. Show that failed and refused turns preserve unread messages. Verify exact audience permissions on replies, forwards, public signs and observer exports. Validate that a teaching attachment grants only knowledge it is authorized to share.
- **Network and motivations.** Verify that one group message yields the expected directed deliveries, that a duplicate receipt changes no edge count, that replies retain the correct direction, and that coincidence in time cannot create a causal link. Verify that all four initial motivation lists are empty, a priority changes only through the owning resident's decision, and its history reproduces on replay.
- **Open-ended invention.** Combine a new design from familiar properties without any model request for adjudication. Exercise a novel mechanism that needs one referee response, a matching trial that reuses the ruling, a nonmatching trial, observational ambiguity, invalid outcome bounds, and renamed/disguised duplicates. Run regression examples for the candidate compiler and rule versions.
- **World-agent boundary.** Assert every proposal receives a disposition and no resident mutation bypasses the adjudication service. Known effects use zero model calls. Ambiguous proposals receive bounded, independently attributable rulings. If a ruling would grant unauthorized access, consume missing stock, or narrate another resident's choice, the engine refuses the effect. A world-agent disposition cannot count as resident communication.
- **Scene and replay.** Test one scene at a time and autoplay with identical recorded decisions and seeds. Compare hashes and actor-opportunity logs. Delay, reorder, fail and duplicate provider completions and browser commands. Test critical decisions under budget exhaustion. Reopen the same scene after process interruption and verify no duplicate world effect.
- **Persistence.** Simulate interruption before and after reservation, model completion, result persistence, effect commit, checkpoint, and SSE publication. Use fault injection around storage writes. Test import against the previous schema and branch/replay against non-default rule versions.

### OpenAI contract and budget tests

Use fake Responses HTTP fixtures against the real adapter. Inspect outbound URLs, body shape, model snapshot, strict schema, authorization header, timeout, and forwarding. Exercise valid output, refusal, incomplete response, invalid JSON, 401, denied access, unavailable model, rate-limited 429 with Retry-After, quota 429, 5xx, timeout and a disconnected socket. Ensure each yields one consistent visible disposition and that stray metadata or content cannot enter the action path.

Run parallel reservation tests at 498–500 attempts and near the dollar limit. Verify the final slot cannot be double spent, unknown cost remains reserved, and restart/fork cannot reset counts. Test no calls on key entry beyond the authorized metadata check, no actor calls on resetting or opening a page, and exactly one inference call on Test connection. Cover a key with model metadata access denied but working inference. Assert no secrets in SQLite dumps, serialized wire messages, console output, or crash exports. Use a sentinel key in CI and scan captured output for it.

### End-to-end browser tests

1. Load the recorded demo and replay a decision without a key. Create a separate fresh save and confirm it opens paused.
2. Connect a fixture key, see metadata status, run one connection test, and confirm the model is ready and Play is still off.
3. Step a scene in which A sends a note. Inspect A and B, see the correct delivery status, then let B take the next eligible turn. Assert a linked reply and verify its cause and audience in the visible timeline.
4. Watch a project progress from a reservation through travel, material transfer and completion. The material pile and object state agree with the receipt. An invalid request leaves them unchanged.
5. Pause during a held request, hide the tab, close the tab, kill the tab without sending a hide event, reopen, disconnect and reconnect. Capture actual attempted dispatch counts and confirm no new requests after revocation, with heartbeat expiry as the silent-loss bound. Running requests can finish. A passive second tab and a stale heartbeat cannot resume playback.
6. Repeat on manual, autoplay, and replay. Seek backward and forward while a route is active. Verify no teleporting through obstacles, invalid poses, or people standing inside reserved object footprints. Test browser reconnect and SSE gap-resync.
7. Check keyboard use, reduced motion, narrow/wide layout, camera framing, and visible distinct actors. Capture visual regressions for gathering, occupied work spots, receiving a message, waiting, blocked path, and finished construction.

### Live smoke versus live behavior

The live smoke test checks paid transport and application wiring. After one probe, run a small scripted-observation setup that asks A to request a resource and B to address the request by reply ID. Keep up to eight total attempts for metadata, probe, the two decisions and bounded recovery. Check presence of accepted structured messages, linkage, audience, usage, cap enforcement, and no duplicate action. A refusal or tool-free response fails this targeted smoke check. Record a sanitized provider request ID and failure class. Keep its fixtures and claims separate from research runs.

A live behavior run gives every agent “Build a civilization” and local observations. The prompt supplies no model-authored scenario solution, incentive to invent by a deadline, or instruction to communicate for the sake of a test. Start with one measured run. If the per-run usage permits, schedule three fresh live runs from the exact same starting world under the same model, prompt, policy, and rate settings. Then repeat on a second seed or change one factual condition. Keep a scripted baseline and a rules-only replay fixture separate. A recorded replay answers whether saved decisions reproduce. Fresh same-seed live runs answer how much behavior varies under comparable conditions.

For the first comparison, use a shared observation window and report four things. Record the first meaningful action each resident takes, who reaches out to whom and when, which ideas or commitments transfer to other people, and how stated priorities evolve. Predeclare the start, horizon or stop reason, stop budget, and primary measures. Repeat comparable runs to separate change across a run from variation between runs. Then compare rules-only and selective world-agent adjudication, or a single change such as access to dry storage. Keep other versions fixed. Report runs that exhaust their budget or lose access as truncated. Use denominators and concrete traces. Four residents and a few runs warrant descriptive findings rather than broad conclusions about human societies.

Measure:

- **Independent behavior.** Chosen operations, resource and labor allocations, prior facts cited, test types tried, and whether decisions differ when opportunities differ. Review first decisions before cross-talk.
- **Communication quality.** Delivered and read counts, reply linkage rate for actionable requests, false/verified claims, delay to response, and percentage of coordination threads followed by a committed action. Count provider failures separately from intentional silence.
- **Network dynamics.** Compare directed contact pairs, reciprocal ties, message concentration, and the timing of first contact, request, and handoff. Track the share of eligible opportunities used to communicate. For any apparent leader or broker, show the actual decisions or shared knowledge that flowed through them. With four nodes, raw edge counts and individual trajectories are more informative than a single centrality score.
- **Motivation changes.** Count adopted, revised and retired self-authored priorities. Show which were followed by later behavior and which had no observable effect. Compare repetition of actual choices across live runs separately from repetition of wording.
- **Emergent practices.** Proposed designs, tests performed, useful changes that withstand a second test, knowledge taught, recipes reused by someone other than the inventor, agreements accepted, agreements fulfilled, and continuity during an absence.
- **World outcomes.** Unmet actor-hours, spoilage, food or water reserve, travel time, resource use, labor cost, and downstream changes directly linked to an action.
- **Attribution and budget.** What the deterministic model, referee policy, and agent decisions contributed. Track pending and deferred decisions per actor, request purpose, observed tokens, estimated spend, retry rate, and software/UI latency.

The integration demo includes one complete causal chain and a failure or disagreement documented by scripted fixtures. The open-ended experiment reports what actually happened, including runs with no cooperation, useful invention, or motivation changes. If a run stalls, trace whether the actor saw the problem, received a turn, encountered provider failure, lacked a viable action, chose to do nothing, or tried something that failed. Correct implementation issues on the same seed and keep the earlier trace for comparison.

## 10. Milestones and release gates

### M0. Project and reproducible fixture

Create the repository and lockfile, typed contracts, setup instructions, local server bootstrap, blank environment template, and four-actor seed. Define two contrasting starting conditions and stable fixture IDs. Write down the experiment questions, world constraints, and metrics before seeing any live results.

**Gate.** A clean checkout runs install, typecheck, and offline tests. The same seed creates the same canonical state. Exactly four people are present. Creating the world needs zero network traffic.

### M1. Local world and reversible records

Implement the reducer, scene clock, resource ledger, navigation and anchors, action receipts, SQLite journal, and replay. Build a simple projection viewer so local behavior can be watched from day one. Use scripted decisions through the same engine interface the model will use.

**Gate.** A scripted actor walks, collects and stores a material, then completes a project. Inventory balances reconcile; jointly reserved resources cannot be double spent. A saved world survives a restart and reproduces its hashes. Browser movement follows committed paths.

### M2. Four independent agents and reliable communication

Add private views, fake provider fixture interface, intent persistence, local delivery, replies, consent, event-driven wakes, and the scene barrier. Connect analysis views that show why a turn was triggered and whether a recognized action followed.

**Gate.** The browser test shows A communicating, an eligible B reading it, B replying, and both reaching an agreement with separately observed fulfillment. The promise and completed work have different receipts. Every actor has an opportunity on a shared scenario. Manual and auto replay are equivalent with recorded decisions.

### M3. OpenAI keys, accounting, and one paid smoke

Add the Responses adapter, key connection and test UI, purpose-specific schemas, request ledger, retries, playback capabilities, and budget status. Exercise all auth, quota, and interruption cases with a fake endpoint first. Do the opt-in eight-attempt smoke only when those tests pass.

**Gate.** A real key passes the explicit probe and bounded message smoke with correct counts and linked replies. CI verifies key redaction, near-cap concurrency, pause/hide/close, budget persistence, and failure recovery. The error UI explains which step blocked a message instead of showing an indefinite spinner.

### M4. Invention, provisional rulings, and rule reuse

Add compositional materials, work schedules, prototypes, knowledge sharing, experiments, one-trial referee judgments, precedent reuse, and the declarative rule validator. Seed multiple physically plausible solutions. Add a small set of fixtures from independently authored cases before approving the first promoted rule.

**Gate.** A fixture novel design works using local rules. A different fixture needs a provisional ruling exactly once, reuses its precedent, and can promote a tested rule for later runs. Equivalent proposals receive equivalent applicability. Playback and live authorization stop any extra referee call after revocation.

### M5. Communication comparison and minimal map

Build the four-node network, causal timeline, motivation history, and run comparison. Confirm the basic low-poly map shows people, resources, positions and changes. Model one shared resource that can support a resident-authored arrangement. Add conditional event planning only after the communication experiment is observable through routine world changes.

**Gate.** From a network edge an observer can open the source message, reply, related decision and eventual outcome. Run comparison shows contacts, attributed work, motivation changes and each actor's opportunities. The simple map shows committed routes and outcomes without common placement glitches.

### M6. First settlement study and release handoff

Run the scripted comparison and a bounded live experiment. Repeat seeds within remaining budget. Package a scrubbed demo, documented CLI and UI instructions, source-linked metrics, rule and model versions, and a clear conclusion about what this first simulation can establish. Record known weak points and which futures would require extending the model.

**Gate.** Offline tests, mocked end-to-end tests, one opted-in paid integration smoke, and recorded playback pass. Report a demonstrated causal chain in the integration fixture and describe variation or repetition in the available fresh runs. Include any negative or ambiguous result and the request/spend breakdown. A new developer can reproduce the demo and run a limited live test with their own key.

## 11. Scope decisions and failure modes to monitor

- **Impressive narration.** Prefer provenance and measurements over generated summaries. Any summary links to events such as a transfer, test, decision, and changed stock.
- **Referee favoritism and inconsistent novelty.** Blind actor identity, bound effects, log assumptions, record precedents, test equivalent inputs, and contrast referee-on and referee-off runs.
- **Four interchangeable agents.** Vary what actors have, know, and can do. Review first actions, not writing style. If variant inputs rarely affect behavior, inspect the decision schema and actual constraints before writing stronger personality prose.
- **Apparent cooperation caused by the scenario.** Include a shortage with two workable strategies and a case where cooperation has a real cost. Observe refusals and opportunity cost. Use seeded control runs.
- **Invisible scheduling bias.** Record why an actor waited, how long, and whether it was a budget, opportunity, or actor choice. Audit opportunity counts under all four names and reorder their display names in test fixtures.
- **Small group mistaken for civilization at scale.** Review what remains over time in one settlement. Keep four actors in the first study. Claims about population, institutional scale, or historical realism require a different design and evidence.
- **Unbounded complexity.** Add new material or institutional mechanisms when experiments expose a recurring gap. Keep weather, movement, resource accounting, communication, and scopes legible before adding more map area or demographic features.

## 12. Reusable code checklist

- Keep operation handlers pure around explicit inputs and typed effects. Share validators between scenario fixtures, model envelopes, manual diagnostics, and replay.
- Derive browser projections and test inspectors from the journal and canonical state. Avoid parallel client caches with their own rules.
- Put rate tables, schemas, model IDs, scene policy settings, and supported action versions in versioned data. Persist the selected versions in every run.
- Keep provider transport, actor prompting, referee prompting, and engine execution separate. Two prompts can share the same model adapter and usage sink.
- Define new materials and test cases through scenario data. Define genuinely new mechanics through small engine changes or reviewed declarative rules. Use one property or permission rule only where that distinction changes behavior.
- Keep fixture replay, script-based agents, and the openai driver interchangeable at the orchestration boundary. Fixtures run through the same interpreter and scheduler. They should catch regressions in the path used by a connected key.
- Document local initialization, credential loading, run controls, budget accounting, export formats, migration, and opt-in live commands with the repository. Maintain a short architecture decision record when an interface or guarantee changes.
