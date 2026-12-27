# civilAItion

**Four founders, a stretch of river country, and a hundred years.** civilAItion is a society simulation run by AI residents. Every resident is a language-model agent with a private view of the world: they decide what to build, which land to claim, which rules and customs to agree on, whom to partner with, how their council works and who inherits a voice on it. A separate world agent decides the physics: what the land yields, what each new kind of building costs and makes, and the floods, droughts and strangers that arrive. The engine only carries out their decisions and keeps the world honest, so every recorded choice has consequences, and every run tells a different story.

Watch a century unfold on a low-poly 3D map, jump to any year, click any building to see the conversations that explain it, follow the family tree across generations, and replay the big moments. Or start your own settlement with your own OpenAI key.

**Live gallery: [civilaition.vercel.app](https://civilaition.vercel.app)**

![The gallery: three recorded centuries](docs/images/gallery.png)

A settlement at year 60: every building, path and field was decided by its residents, and the world agent wrote what each kind of building is.

![The River Bend at year 60, in winter](docs/images/settlement.png)

| A highlight: the first founder dies | The Terraced Bank in autumn, year 100 |
|---|---|
| ![A highlight playing on the map](docs/images/highlight.png) | ![The Terraced Bank at year 100](docs/images/settlement-autumn.png) |

Click any building to go back to the conversation that decided it, and follow every family across the century.

| The decision behind a building | The family tree |
|---|---|
| ![A place's history and the decision behind it](docs/images/place-history.png) | ![The family tree](docs/images/family-tree.png) |

## Watch the curated runs

The gallery shows three recorded centuries. Watching them needs no key and makes no model calls; every scene is replayed from the recording.

| Run | What happens |
|---|---|
| **The River Bend** | Four founders grow into a village of 53 across seven generations. They argue over the grove edge and the clearing, and end the century trading with passing reed traders. |
| **The Terraced Bank** | Four craftspeople on a steep bank spend decades agreeing how to keep stone shelters repaired, invent new kinds of shelter, and end with one household holding most of the people. |
| **The Divided Founders** | Two founders want the land held in common and two want it divided. The clearing is disputed in every era. |

On a run page you can:

- jump to any year with the timeline, the era chips, or `[` and `]` to step between milestones;
- play milestones (births, deaths, successions, new kinds of building) as short animations on the map;
- open **People** (families, seats and heirs), **Places** (each place's history, with **Go back to the decision** that created it) and **How it works** (the resources and kinds of building the world invented);
- switch the season shown, and use the site on a phone.

## Generate your own

Choose **Start your own** (the `#/create` page):

1. **Your key.** Paste your own OpenAI project key (`sk-…`) and choose a dollar cap for your session (default $2, at most $50 unless the server owner changes it), then **Connect and verify**. Calls stop before they would pass your cap.
2. **Your world.** Start from River Bend, Terraced Bank, Divided Founders or a blank world; edit the four founders (name, age, values, temperament, traits, skills, household); pick a terrain preset or describe the land in one line; choose the hazard level and 25, 50 or 100 years. The page shows an estimate (roughly $12–18 and 35–45 minutes per century).
3. **Watch.** **Found it and watch** opens your run as it generates, year by year, with a spend meter. If it reaches your cap it pauses and offers to raise it.

On any curated run, **What if one founder were different?** forks it with one founder changed, from the founding or from the year you are viewing. Your key pays for the fork.

Your key is used only for your own runs. It stays in the server's memory for your tab's session. It is never stored, logged or exported, and it is dropped when you disconnect, close the tab, or stay idle for 20 minutes.

## Run it locally or in public

| | Local (your machine) | Public (hosted) |
|---|---|---|
| Start | `npm run dev`, or `npm run build && npm start` | `npm run build && npm run start:public` |
| Key | Yours, from `.env` or typed in the viewer | Each visitor brings their own; the server holds none |
| Address | `127.0.0.1` only | `CIVIL_PUBLIC_ORIGIN`, behind your HTTPS proxy |

Local:

```sh
nvm use                      # Node.js 24 (see .nvmrc)
npm ci
npm run dev                  # API on 127.0.0.1:4310, viewer on http://127.0.0.1:5173/
# or one server: npm run build && npm start, then http://127.0.0.1:4310/
```

`CIVIL_PORT` sets the API port, `CIVIL_UI_PORT` sets the Vite port, and `CIVIL_DB` sets the SQLite path (default `.data/settlements.sqlite`).

Public:

```sh
npm ci && npm run build
env -u OPENAI_API_KEY CIVIL_PUBLIC_ORIGIN=https://civil.example.com CIVIL_TRUST_PROXY=1 \
  CIVIL_DB=/var/lib/civil/public.sqlite PORT=4310 npm run start:public
```

[docs/deploy.md](docs/deploy.md) covers the proxy, the limits and every setting.

### Deploy the gallery to Vercel

The curated runs can be published as a static site with no server: `npm run build:static` builds the viewer with `VITE_STATIC=1`, then starts the server in-process (public mode, no key, a throwaway database), imports the three recordings and writes every read the gallery and run pages make as JSON under `apps/viewer/dist/data/`. The viewer reads those files instead of `/api`. Working that JSON out replays and checks every recorded scene, which takes minutes, so it is kept packed in the repository and a build only unpacks it. After a change to the recordings, or to code that reads them, run `npm run pack:static` and commit the pack; until then builds notice the change and do the slow work themselves. The output is about 60 MB of JSON (about 5 MB gzipped). It fails if any key-shaped string ends up in the output.

1. In Vercel, choose **Add New → Project** and import the GitHub repository.
2. **Framework Preset:** Other. The repository's `vercel.json` sets the rest: install `npm ci` for the viewer only, build command `npm run build:static`, output directory `apps/viewer/dist`, cache headers for `/data` and `/assets`, and a strict Content-Security-Policy. Routing uses the URL hash, so no rewrites are needed.
3. **Node.js version:** 24.x (Settings → Build and Deployment). The build needs Node 24 for `node:sqlite` and TypeScript stripping; `engines` in `package.json` already resolves to 24.x.
4. Add no environment variables. The static site never needs an OpenAI key, and the build removes any `OPENAI_*` variable before it starts.

| | Static gallery (Vercel) | Full app (local or public server) |
|---|---|---|
| Gallery, run pages, timeline, year jumps, seasons, highlights, moments | Yes | Yes |
| People and family tree, places and their history, decisions and transcripts, the era-by-era story, "How it works" | Yes | Yes |
| Start your own, fork a run ("What if one founder were different?"), live runs | No: a panel explains how to run the full app with your own key | Yes |
| Developer studio | No | Yes |

To check a static build locally: `npm run build:static && npm run test:static`. This serves `apps/viewer/dist` from a plain file server with no API and runs Playwright over the three runs. The test also fails if the page requests `/api`.

### The key rule

**The owner's OpenAI key must never be usable by anyone else.**

- A public server refuses to start if `OPENAI_API_KEY`, or any other `OPENAI_*` variable, is set.
- `npm run start:public` does not read `.env`. Never use `npm start` on a public host.
- Visitors' keys are held only in memory and only for their own runs. They never reach the database, logs, exports, recordings or responses.
- The viewer bundle contains no key. A test builds it with a sentinel key in the environment to check this.

## Studio (developer console)

The studio (`#/studio`) is the full developer console: scene playback, forks, compare runs, exports and limits. It is linked as **Developer** on local servers; on a public server it is hidden unless the URL has `?dev=1`. The rest of this README documents the studio, the engine and the studies behind it.

### Play in the studio

1. Open the game and connect an OpenAI project key. Select **Test connection** and wait for **Ready for live decisions**.
2. Choose **New settlement**. The default is a 1,000-year civilization. Set a name, seed, and request limit. The founder profiles let you edit priorities, resources, knowledge, and numeric proficiencies separately.
3. Choose **Play** to advance through decision windows or **Next scene** to step. Playback runs while the game is visible. The controls pause safely if the budget or provider blocks a decision.
4. Scrub **Scene history** or open a milestone to view an earlier snapshot. **Replay moment** reenacts a recorded exchange, conversation, or work event with a short animation. Reduced-motion settings keep the snapshots static.
5. Use **Compare runs** and **New variant** to edit a founder under the same starting seed. Use **Fork scene** to branch from an earlier moment, or **Export** to inspect the recorded history. **Verify replay** checks the saved history. Forks share their original run's request allowance.

Game servers expose live saves. Existing historical saves remain on disk. Fixture gameplay and its browser smoke are available in the test harness.

## Emergent society profile

**Local settlement** is the short-timescale live mode. The setup supports a 1 to 14 day window and separate edits for each resident. World interpretations, measured constructions, consented schedules, and missed work appear in the timeline. The emergent ecology includes renewable forage and river water with regeneration accounted for separately from resident work. Local grounds for an exact proposed action save a world-agent request. New runs group routine arrivals and messages into four-hour decision reviews. The clock still visits exact work, travel, weather, and need boundaries. An explicit resident wake request, an urgent need, or an agreement failure can prompt an earlier decision. Residents can propose recurring workflows from movement, observation, collection, and deposit steps. Participants review the terms and each decide whether to accept. Once accepted, a workflow runs locally and keeps its progress across scenes. A construction can use cited communal or personally owned stock at the site, including supplies delivered by another resident. Failed proposals return specific feedback to the proposer. Existing commitments continue until affected residents approve replacement terms. **Development evidence** links to recorded outcomes.

Replayed or imported emergent runs preserve prior decisions. A local continuation executes committed routines without new resident decisions. For a paid paired study through the verified local connector, set an explicit authorized cap and window with `npm run eval:connected -- --emergent --days 3 --max-requests 159 --output .data/emergent-settlement-study.json`. The four conditions alternate baseline and a single starting skill change under the same world seed. The report separates the common observation window, each run’s stopping condition, and request usage. Add `--vision` in place of `--emergent` to run three repeats apiece for the baseline, a reed-weaving skill edit, and a shelter-priority edit. Set the explicit combined request allowance for all nine runs.

Fresh emergent settlements support durable collaboration threads. A resident may start a discussion, share evidence they can see, propose ordered steps, counter a revision, accept or decline exact terms, and withdraw. Participants choose the objective, actions, and timing. Accepted mechanical steps use the same checks as individual actions. Open-ended handoffs stay with the assigned resident until they report a matching completed receipt. Earlier revisions and their receipts remain in the journal. Failed steps, pending handoffs, and proposal feedback serve as review triggers. Existing saved runs retain their original rules.

Construction trials can measure rain protection or added storage. Storage gains are bounded by the actual footprint and materials. A completed storage trial changes the site's usable capacity. Supply transfers still require physically accessible stock and consent when another resident receives it.

### Generational civilization

**Generational civilization** uses four decision-making seats for founders and their successor households. The observation window supports up to 10,000 years with a compatible review interval. A simulated year accounts for household labor and stocks, seeded access and weather, health pressures, population, decay, and work. Households benefit from facilities they own. A program can combine operations and include consented gifts or exchanges. Measured work can be recorded and reused after the original participants are gone.

New offers and messages can create same-year replies. The world can sample a project's first outcome or a household shortage before the next regular review. Decision rounds stay bounded. Council turns use the configured model and the accepted response stays linked to its request. The review and physical rules are described in the [release plan](docs/history/civilization-release-plan.md).

To run a matched comparison with a single founder proficiency change, choose an explicit combined request allowance.

```sh
npm run eval:connected -- --port 4310 --chronicle --founders --profile-pair --years 250 --review-years 25 --generation-years 25 --repeats 2 --max-requests 1000 --study-name "Founders release study" --output .data/founders-release-study.json
```

The report includes committed windows, household stocks, correspondence, completed work, possible collapse, request usage, and replay verification. Omit `--profile-pair` to vary resident continuity instructions. Omitting `--founders` reruns the legacy generational engine for comparison.

### Longer society experiments

Choose resident instructions, world role, weather, and temporary absences independently in the new-settlement dialog. Open-ended instructions preserve the base prompt. Continuity instructions show recent linked conversations and ask residents to consider pending decisions and the work already done. The world can adjudicate alone or add nonbinding feasibility advice. Facilitation can wait for a known access change within an accepted plan's deadline. A resident can propose an explicit visit to authorize travel and an observation together. Residents still choose objectives, commitments, and revisions.

The paired matrix holds the seed, weather fronts, absences, and starting profiles fixed while crossing both resident instruction styles with both world roles.

```sh
npm run eval:connected -- --society-matrix --days 7 --repeats 1 --max-requests 1280 --study-name "Week-long society" --output .data/society-week.json
```

The runner supports up to fourteen simulated days, samples the same time window across conditions, and reports each run's stopping reason, completed cycles across days, project use, outward food and water transfers, and unmet needs. `CIVIL_PROVIDER_CONCURRENCY` can configure one to four concurrent requests. The installation and per-run allowances still apply.

A candidate world rule is available in its scene input from the save export. A reviewer can validate a candidate rule JSON using `npm run rule:review-protection -- --candidate /path/to/rule.json --reviewer "Reviewer name" --output /tmp/reviewed-rule.json`. Future emergent run configurations can supply the reviewed entry under `setup.reviewedProtection`. The simulator checks the digest and bounded material fixtures before the rule can affect a matching trial.

## Connect OpenAI

Use **Connect OpenAI key**, enter a project API key, then select **Test connection**. The optional metadata check costs one outbound attempt. Test connection costs one inference attempt and verifies the structured Responses contract. A restricted key can pass the inference test even when the metadata check is denied. The simulation stays paused until a visible viewer steps or plays.

Alternatively, copy `.env.example` to `.env` and set `OPENAI_API_KEY`. Keys entered in the UI are held in server memory and require reconnecting after restart. Disconnect also disables an environment-provided key until explicitly re-enabled. Requests use the pinned `gpt-5.4-mini-2026-03-17` snapshot with strict structured output. [Model snapshot and rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)

The installation starts with 5,000 outbound attempts and a $5 estimated-spend ceiling. The allowance settings accept up to 20,000 attempts and $100 estimated spend. The game defaults to 1,000 requests per new run and supports a limit of 10,000, shared across its forks. Raise the run limit in **OpenAI connection** to resume a paused decision window. Emergent runs can use their full run cap for resident attempts, with at most one third of the cap or 10 requests, whichever is higher, for world-side inference. Metadata and connection tests are installation-level. The opt-in CLI commands count probes against their explicit total. Estimated spend is calculated from reported tokens and retains reserves for uncertain outcomes. A new allowance period keeps the earlier ledger. The connector counts its own traffic and estimates cost using published text rates.

## Verify and study

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run test:e2e
npx playwright test -c tests/e2e/prod/playwright.config.ts   # the public viewer: gallery, run page, milestones, phone
npm run eval:replay -- --seed river-042 --output /tmp/civil-river-042.json
```

Tests use fake provider responses. To run the transport smoke or a fresh study, set your key and explicitly authorize a capped command.

```sh
npm run smoke:openai -- --max-requests 8
npm run eval:live -- --seed river-042 --max-requests 100 --output /tmp/civil-live.json
```

In the test harness, **Run smoke test (up to 3 requests)** uses the connected provider to verify a probe and linked message pair in a separate save. The CLI and browser use the same smoke routine. The smoke uses a specific message-and-reply task. The live study uses the resident mandate and local observations. Both use the shared request journal and create separate evaluation saves. To run a matched study through the already-verified local connector, use `npm run eval:connected -- --max-requests 100 --output /tmp/civil-study.json`. The command allocates the explicit cap across three same-seed Riverbank runs and one terraced run, then reports outcomes through their common committed observation window. A JSON report includes the stop reason or horizon, causal records, hashes or outcome measures, and usage. Repeat with the same seed and configuration to study variation among model runs.

Optional referee tooling:

```sh
npm run eval:audit -- --max-requests 3
npm run rule:propose -- --max-requests 1 --output /tmp/civil-rule-draft.json
npm run rule:approve -- --candidate /tmp/civil-rule-draft.json --reviewed-by "Reviewer name" --output /tmp/civil-rule-approved.json
npm run eval:live -- --seed river-042 --max-requests 100 --rule /tmp/civil-rule-approved.json
```

Review the proposal and fixture outcomes before approving it. Audit answers are observational. An approved rule applies to the explicitly selected future run. Existing runs replay under their stored rules.

## Which model runs the best society?

The civilAItion Bench has one Claude model at a time play every resident of the same 50-year villages: 3 scenarios, 5 seeds each, so 15 villages a model. In all 217 runs were recorded, including scripted residents, prompt tests and mixed villages. Key findings:

- **Sonnet 5.5 has the highest weighted average of survival, agency and reliability** (56.2, Opus 5.5 49.2, Haiku 5.5 43.4), although it is last of the three on survival. Its lead over Opus could be chance, and this score is exploratory.
- **We cannot say which model builds the best society.** Ten ways to measure cooperation and governance were tried, and none could reliably tell a scripted village written to cooperate from scripted ones that act about as often but choose at random.
- **Sonnet's lead rests on one measure of agency.** Without it Opus comes first. A simple script that plans its food work sensibly but picks partners, places, terms and rules at random does as well as Sonnet on survival and agency.
- **In the ranking planned before the runs, Sonnet (51.5) and Opus (50.6) cannot be told apart.** Haiku (39.8) is lower only because it gives fewer valid answers on the first try, and part of that is that it ran over the API while the others ran on the Claude plan.
- **Opus's villages make the most rules that take effect**, 10.5 a run on average (median 7) against 1.0 for Haiku and 0.1 for Sonnet. This comparison was picked after seeing the data.
- **An AI judge agreed with a person well enough on one question of four**, whether a resident points to a shared rule, though on few examples. It narrowly missed the bar on whether promises are kept. No score uses the judge.

Details, hypotheses and limits: [docs/bench-v1-findings.md](docs/bench-v1-findings.md).

## Architecture

- **Contracts and agency** validate decisions and build bounded actor-private provider views. Each accepted decision records the acting identity, causal references, input digest, and request attempt IDs.
- **Simulation and adjudication** resolve ordered operations at meaningful clock boundaries. Reservations bind to committed paths or work footprints. The same reducer reconstructs events for scripted runs, live runs, and the browser stream. Known mechanics run locally. Residents can build a cover from a wood frame and clay or reeds, negotiate a withdrawal allowance on owned stock, and atomically settle an accepted material exchange. The modeled novel mechanism is a small reed-and-clay permeability trial with normalized precedent and bounded effects.
- **Storage and orchestration** keep scene journals, checkpoints, pending decisions, command receipts, and request accounting in SQLite WAL. Provider dispatch happens outside database transactions after reservation. If a process dies after authorization, the uncertain attempt is held and its decision is never automatically resent.
- **Viewer** uses React with a Three.js orthographic map and generational snapshot reconstruction. The canvas fallback draws the same geometry and retains camera and inspector controls. Use **Show navigation diagnostics** to see committed routes and occupied, reserved, or built spaces. It subscribes to committed scene deltas and resyncs from a snapshot on reconnect.

## Scripted comparison

On seed `river-042`, both policies reproduced every recorded hash over 4,320 simulated minutes. Each saw five authored messages, seven delivered and read audience entries, two delivered linked replies, and one fulfilled agreement. Selective scripted adjudication completed the canopy and an additional trial in 64 labor-minutes. Rules-only adjudication completed the canopy in 36 labor-minutes and left the novel trial unresolved. Both runs recorded zero food spoilage and 210 unmet need-hours under the fixture’s accounting. The added trial did not improve those two measured outcomes. All of these are scripted fixture observations.

The demo records a rejected stock transfer in scene 1. Ari’s request and Bryn’s reply were delivered in scenes 2 and 3. Bryn accepted Dara’s project agreement in scene 7. The canopy completion and fulfillment are separately journaled in scene 10. These records demonstrate the execution and attribution path for the fixture.

## First live study

The authorized OpenAI smoke first caught a linked reply that used out-of-range speech. With the smoke schema constrained to inbox messages, the retry passed in three requests and replayed the linked delivery. The successful smoke used approximately $0.0035.

Four fresh runs used 25 requests each on the pinned model. Three used the baseline Riverbank conditions and one used the same seed with the terraced variant. All 100 responses matched the provider contract and every committed replay hash matched. Estimated spend was $0.391671. The study runner stopped at request limits before the six-hour target in every run.

Through the shared observation window of 79 simulated minutes, the three baseline runs recorded 0, 4, and 13 deliveries. The terraced run recorded 4. No run completed a project or fulfilled an agreement inside that window. The first baseline run did complete a raised platform by its final committed state at minute 212. Across the full available traces, 81 intended deliveries were out of speech range and unavailable inputs were the most frequent failed work precondition. That evidence informed the clearer inbox and work instructions and the scheduler change for residents already following a committed action. This study precedes those changes. Its short window cannot establish whether agreements persist over multiple days or whether a variant caused the observed differences.

The local report is `.data/first-settlement-study.json` when reproduced with the documented command. Its run IDs and receipt IDs identify the source saves and events. A headless Chromium 145 run on Mac16,8 at 1366 × 900 exercised four simultaneous travelers, existing construction, and navigation diagnostics. Across a 1.55-second animation-frame sample, all four pins moved, the 95th-percentile frame interval was 9.1 ms, and none exceeded 33.3 ms. A single sample measures this fixture on this host.

Outstanding plan items include the complete crash and browser interruption test matrix, broader physical events and maintenance scheduling, and live evidence of practices persisting across multiple simulated days.

## Emergent society study

Two baseline runs and two runs that added reed-weaving experience to Bryn used the same seed and a three-day observation window. The four runs made 146 requests in total at an estimated cost of $0.526849. All four saved histories replayed. The baselines reached simulated minutes 51 and 95. The edited runs reached minutes 74 and 1,440. Three runs exhausted their request allowance. The other paused at a weather decision when a proposal listed a material name in its object references.

In the shared 51-minute window the baselines recorded 21 and 17 message deliveries and the edited runs recorded 2 and 0. No run completed a structure or put a recurring duty into practice. The runs were too short and variable to isolate an effect from the starting skill. Of the 134 recorded resident turns that used the provider, 45 cited a message delivery and 52 cited an arrival. These counts can overlap. The study informed the new attention scheduler and the validation change for known materials. The study predates both changes. The source report is `.data/emergent-settlement-study.json`.
