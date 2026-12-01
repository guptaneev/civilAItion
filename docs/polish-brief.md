# Polish pass, 2026-12-01: shared brief

The owner reviewed the local build. Nothing structural needs to change; this pass is polish only. Four agents work in parallel in this checkout (branch `settlement-v4`).

## Ground rules
- **No commits.** The integrator commits.
- **No live model calls.** Never read `.env`.
- **No worktrees.**
- **The owner's dev server** is running on ports 4310 and 5173 against `.data/local.sqlite`. Don't stop it, don't restart it, and don't open that database for writing. Vite hot-reloads, so the owner sees your edits as you save them: keep every save compiling.
- **Your own test servers** go on other ports, and only serve copies of databases.
- **Data to check against:** the three curated recordings in `packages/scenarios/recordings/*.json.gz` (River Bend, Terraced Bank, Divided Founders). A local copy you may read is `.data/local.sqlite`; read-only means opening it with `new Store(path, { readOnly: true })`.
- **Engine behaviour:** don't change it. Everything here is the read side and the viewer. Recordings must still replay.
- **Checks before you report:**
  - `npm run typecheck` and `npm run build`;
  - your own tests;
  - the production Playwright suite: `npx playwright test -c tests/e2e/prod/playwright.config.ts --trace off`, on your own ports if the config allows; check it.
- **Screenshots:** take them at `deviceScaleFactor` 2 into `test-results/polish/<your-name>/`.
- **Ownership:** edit only the files you own. Request anything else in `docs/v4-requests.md` under "Polish".

## The owner's feedback (verbatim themes)
1. A lot of the descriptions of what's going on are hard to understand. They don't know what seats are. Some of it is AI slop and doesn't make sense. They want more context, easier reading, and to be able to just see how the settlement is developing.
2. Make the family tree a real tree shape.
3. Fix rendering bugs:
   - highlighting buildings;
   - generation (things appearing) being glitchy;
   - characters and buildings generating inside each other and moving through each other;
   - people's speed sometimes getting very fast in a way that doesn't make sense.
4. Timeline descriptions should make sense. Titles like "Early settlement growth and grove-edge claims" or "Wood stores, access rules, and contested claims" sound like AI slop to a newcomer.
5. Highlight the cooler moments of each run and make them a bit more dramatic and emphasised, both in the 3D model and in how they're shown. Make it easier to look around the map and see what's going on.
6. Clean up the UI and collapse things until the user clicks them.
7. The gallery's "N generations" stat confused them. It is how many generations lived in the settlement (founders = 1). Label it plainly, e.g. "7 generations lived here".

## Ownership
| Agent | Owns |
| --- | --- |
| **polish-words** | `apps/viewer/display.ts`, `apps/viewer/EraSummaries.tsx`, `apps/viewer/public/gallery.json`, the text and label functions in `apps/viewer/milestones.ts` (not the animation code), `apps/viewer/gallery.ts`, `apps/viewer/Gallery.tsx`, `packages/sim/settlement-read.ts`, `packages/sim/settlement-history.ts`, `packages/sim/settlement-beats-read.ts`, and PlaceHistory/thread text components |
| **polish-tree** | `apps/viewer/PeoplePanel.tsx` and a new `apps/viewer/FamilyTree.tsx` (plus its styles in a new `apps/viewer/family-tree.css`) |
| **polish-map** | `apps/viewer/SettlementMap.tsx`, `apps/viewer/scene3d.ts`, `apps/viewer/props3d.ts`, `apps/viewer/terrain.ts`, `apps/viewer/play.ts` (map and walker parts) |
| **polish-moments** | `apps/viewer/RunPage.tsx`, `apps/viewer/Timeline.tsx`, `apps/viewer/MomentPlayer.tsx`, the animation code in `apps/viewer/milestones.ts`, and `apps/viewer/prod.css` (layout); new components as needed |
