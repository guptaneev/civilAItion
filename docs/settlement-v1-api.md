# settlement-v1 server API (contract for the viewer)

Types come from `packages/contracts/settlement.ts` (`FounderProfile`, `SettlementSetup`, `Place`, `HistoryLine`,
`Thread`, `ThreadMessage`, `SettlementRule`, `SettlementProject`, `Person`, `Household`, `Zone`). All routes sit under
`/api/v1` and follow the existing conventions: GET is open on loopback, and POST needs the `X-Civil-Session` token and a
`commandId` (uuid). Record ids contain `:` (for example `place:12:1`, `thread:4:2`), so the viewer must
`encodeURIComponent` them in paths.

## Start a run

`POST /saves`

```json
{ "commandId": "uuid", "label": "Grain store", "seed": "river-042", "mode": "scripted", "variant": "riverbank",
  "policy": "selective", "cap": 2000, "engine": "settlement-v1",
  "settlement": { "years": 25, "hazard": "normal", "founders": [FounderProfile, FounderProfile, FounderProfile, FounderProfile],
                  "script": "grain-store", "spendCap": 25000000 } }
```

- `settlement` is a `SettlementSetup`. `founders` must have exactly 4 entries (one per seat, in seat order).
- `mode: "scripted"` plays offline from fixtures (`script`: `grain-store` or `quiet`, default `quiet`). `mode: "live"` uses the
  provider; `spendCap` is the per-run hard stop in microdollars (default 25,000,000 = $25).
- Returns `{ disposition, result: Run }`. `Run.engine === 'settlement-v1'`, `Run.settlement` holds the setup.
- `GET /settlement/founders` returns `{ founders: FounderProfile[] }`, the default founders for the editor.

Stepping, playback, forks, export and replay use the existing routes (`/saves/:id/scenes/next`, `/playback`, `/forks`,
`/replay`). A settlement snapshot (`/saves/:id/snapshot`) carries `world.engine === 'settlement-v1'` with the registers
`people`, `households`, `places`, `threads`, `settlementRules`, `settlementProjects`, `settlementEvents` and the scalar
`world.settlement` (clock, seats, zones). Legacy `world.actors` is empty for these runs.

## Places at a scene or year

`GET /saves/:id/places?at=<scene>` or `?year=<year>` (neither: head scene)

```json
{ "revision": 42, "year": 8, "season": 1,
  "places": [{ "id": "place:3:1", "name": "Raised grain store", "archetype": "store", "zone": "high-ground",
               "position": [6.1, -10.4], "status": "in_use", "condition": 0.93, "capacity": 40,
               "owners": [{ "kind": "household", "id": "h-ari" }], "access": "rule:3:2", "threads": 2 }] }
```

`?year=` resolves to the last scene whose clock is at or before that year. `threads` is the number of linked threads.

## One place's history

`GET /saves/:id/places/:place?at=<scene>`

```json
{ "revision": 42, "place": Place,
  "history": [HistoryLine],
  "maintenance": [{ "text": "Maintained years 1 to present by Bryn's household", "by": { "kind": "household", "id": "h-bryn" }, "agreement": "thread:1:1", "from": 1, "to": null }],
  "threads": [{ "id": "thread:1:1", "topic": "build a raised grain store", "status": "agreed", "tier": "routine",
                "rounds": 1, "parties": ["ari", "bryn"], "significance": 7.5, "role": "built" }],
  "rule": SettlementRule | null }
```

- `history` is oldest first. Each `HistoryLine` has `year`, `season`, `kind`, `text`, `threads` (thread ids), and optional
  `project`, `rule`, `event`, `odds` (`{ success, partial, failure }` in percent), `rolled` and `roll`. Show odds and roll as
  "62% success, rolled success".
- `threads` lists every thread linked to the place, ranked by locally computed significance (highest first). `role` is
  `built`, `rule`, `claim` or `other`.

## One thread

`GET /saves/:id/threads/:thread?at=<scene>`

```json
{ "revision": 42, "thread": Thread,
  "messages": [{ "id": "thread:1:1:m1", "from": "ari", "kind": "open", "text": "...", "year": 0, "season": 0, "revision": 1, "scene": 1 }],
  "revisions": [{ "n": 1, "by": "ari", "terms": ActionTerms, "text": "build · a raised grain store · Ari and Bryn", "year": 0, "season": 0 }],
  "produced": { "project": "project:2:1", "place": "place:2:1", "rule": "rule:2:2" },
  "people": { "ari": "Ari", "bryn": "Bryn" } }
```

`messages` is the full transcript rebuilt from the journal (the snapshot keeps only the last 12 in `thread.recent`).
`kind` is `open`, `accept`, `decline`, `counter`, `say`, `message` or `engine`.

## People at a year

`GET /saves/:id/people?year=<year>` or `?at=<scene>` (neither: head scene). Returns `PeopleResponse`.

```json
{ "revision": 310, "year": 50, "season": 0,
  "people": [{ "id": "ari", "name": "Ari", "born": -34, "age": 84, "alive": false, "died": 47, "generation": 1,
               "household": "h-ari", "householdName": "Ari's household", "seat": null, "roles": [],
               "values": ["keeping promises"], "temperament": "careful planner",
               "skills": [{ "name": "carpentry", "level": 3, "teacher": null, "teacherName": null, "year": 0 }],
               "parents": [], "children": ["ari-2"], "heirTo": [] }],
  "seats": [{ "id": "seat-1", "holder": "ari-2", "holderName": "Sef", "heir": null, "heirName": null,
              "history": [{ "holder": "ari", "from": 0, "to": 47, "reason": "founder" }, { "holder": "ari-2", "from": 47, "to": null, "reason": "named heir" }] }],
  "households": [{ "id": "h-ari", "name": "Ari's household", "zone": "clearing", "home": "place:14:1", "members": ["ari", "tam", "ari-2"], "living": 2, "seat": "seat-1", "food": 6.5, "short": false }],
  "defaults": [SettlementRule] }
```

- `people` holds everyone born by that year, living and dead, so the family tree is whole. Filter on `alive` for the
  living. `generation` is 1 for founders and adults present at founding, and 1 + the highest parent generation for
  anyone born later.
- `skills[].teacher` is the person who taught it (null for founding skills); `teacherName` saves a lookup.
- `heirTo` lists the seats that currently name this person as heir. Heirs are chosen by residents (naming an heir is
  a role action), never by the engine.
- `households[].home` is the household's home at that year: its recorded home place, else the first standing dwelling it
  owns, else `null`.
- `defaults` are the world facts the engine applies when residents have not decided otherwise (today: who holds a
  seat when its holder dies with no named heir). Residents can change them with a rule action; a changed default
  carries the deciding thread in `thread`.

## Eras

`GET /saves/:id/eras?at=<scene>` (default head). Returns `ErasResponse`: one `EraSummary` per 25-year era reached so far.

```json
{ "revision": 610, "year": 100,
  "eras": [{ "era": 0, "from": 0, "to": 24, "complete": true,
             "title": "Years 0 to 24: the raised grain store",
             "summary": "Built the raised grain store (year 1, thread:1:1). ... (assembled locally)",
             "highlights": [{ "record": "place:3:1", "kind": "place", "year": 1, "season": 2, "text": "Raised grain store built by Ari and Bryn", "significance": 9.5, "decided": true }],
             "counts": { "built": 6, "damaged": 2, "abandoned": 1, "rules": 3, "threads": 41, "births": 4, "deaths": 1, "successions": 0, "events": 3 },
             "narration": null }] }
```

- `title`, `summary` and `highlights` are assembled locally from the top-significance records of the era, each with
  its record id. Browsing never calls the model.
- `narration` is the optional era narrator output (`{ title, summary, cites }`, cites are record ids) when the run
  has one for that era; otherwise `null`.
- An era in progress has `complete: false`.

## Moments

`GET /saves/:id/moments?year=<year>` (all moments in that year) or `?record=<id>` (the moments for one place, thread,
event, project or person). Returns `MomentsResponse`: everything a 3 to 8 second template animation needs.

```json
{ "revision": 610, "year": 4, "record": null,
  "moments": [{ "id": "event:4:0:1@41", "kind": "flood", "record": "event:4:0:1", "scene": 41, "year": 4, "season": 0,
                "title": "flood on the river meadow",
                "places": [{ "id": "place:9:1", "name": "Barley field", "archetype": "field", "zone": "river-meadow", "position": [-10.2, 8.1],
                             "before": { "status": "in_use", "condition": 0.97 }, "after": { "status": "damaged", "condition": 0.32 } }],
                "people": [{ "id": "cato", "name": "Cato", "household": "h-cato", "part": "owner" }],
                "lines": [], "thread": null, "event": "event:4:0:1", "project": null, "durationMs": 6000 }] }
```

- `kind` is one of `build`, `repair`, `damage`, `flood`, `abandon`, `gathering`, `dispute`, `succession`, `arrival`,
  `departure`, `birth`, `death`, `teaching` (`momentKinds`).
- `lines` are the recorded thread messages for speech bubbles (`gathering` and `dispute` moments, and the handover
  in a `succession`), oldest first, with the thread id.
- `places[].before` / `after` are the place's status and condition in the scene before and after the moment (null when
  the place did not exist yet or no longer exists).
- `scene` is the scene the moment happened in. To fork just before it, fork at `scene - 1`.
- With neither `year` nor `record`, the route returns the latest 200 moments up to the scene (`?at=`, default head).

`GET /saves/:id/moments/index?at=<scene>` returns `MomentIndexResponse` `{ revision, markers }`: every moment up to the scene
as a lightweight `MomentMarker` (`id`, `kind`, `record`, `scene`, `year`, `season`, `title`) for slider markers.

## Fork from here

The existing `POST /saves/:id/forks` (`{ at, label, mode }`) still copies history up to `at`. For a fork with a change:

`GET /saves/:id/fork-options?at=<scene>` returns `ForkOptions`: the living people (with values, temperament, skills),
the hazard level, projects whose outcome is not rolled yet (with odds) and threads that are open or parked at that
scene. Only these can be changed.

`POST /saves/:id/forks/settlement`

```json
{ "commandId": "uuid", "at": 40, "label": "What if the field held", "mode": "scripted",
  "change": { "kind": "outcome", "project": "project:9:1", "outcome": "success" } }
```

`change` is a `ForkChange`:

- `{ "kind": "founder", "person": "cato", "values"?: [..], "temperament"?: "..", "skills"?: [{ "name", "level" }] }`:
  changes a living person's traits (level 0 removes a skill). At `at: 0` this changes the founder profile itself.
- `{ "kind": "hazard", "hazard": "calm" | "normal" | "harsh" }`: changes the hazard level and rescales the remaining
  event budget.
- `{ "kind": "outcome", "project": id, "outcome": "success" | "partial" | "failure" }`: fixes the roll of a project
  that has not finished.
- `{ "kind": "thread", "thread": id, "status": "agreed" | "refused" }`: closes an open or parked thread that way
  (agreed executes its latest terms).

Returns `{ disposition, result: Run }`. The change is recorded in the fork's first scene input (`input.settlement.fork`)
and journaled as a "Fork change" event, so the fork verifies with `/replay` like any run. `Run.fork` holds
`{ parent, at, change }`. A change that does not apply at that scene returns 409 `invalid_fork`.

The plain `POST /saves/:id/forks` works for settlement-v1 runs too: it copies history up to `at` with no change (and
drops any pending `Run.fork` of the parent). A scripted fork continues with the parent's script; a live fork calls the
provider.

## Starter scenarios

`GET /settlement/scenarios` returns `ScenariosResponse` `{ scenarios: Scenario[] }`, each
`{ id, title, description, variant, setup: SettlementSetup }`. Ids: `riverbank`, `terraced-bank`, `divided-founders`.
They are starting conditions only (founders, terrain, hazard, horizon): nothing is pre-built, no rule is pre-set and
no outcome is scripted. Create a run with `POST /saves` and `settlement: scenario.setup` (edit founders first for a
change-one-founder variant). `setup.scenario` records which starter it came from.

## Settings (`SettlementSetup`)

- `years`: 1 to 300. 100 is a century (four 25-year eras); above 100 is "extended" and the default hard stop scales
  ($25 per century, so $75 for 300 years, capped at the installation maximum of $100).
- `hazard`: `calm`, `normal` or `harsh`.
- `terrain`: a zone set, `river-bend` (default), `terraced-bank` or `open-plain`.
- `models`: `{ resident?, world?, narrator? }`, the model per purpose.
- `spendCap`: the per-run hard stop in microdollars.
- `voices` (default true): extra voices for adults named in consequential threads, capped at 100 calls a century.
- `narrator` (default false): one era narrator call per completed era from the exempt pool.

## Pause reasons

When a live run pauses, `frontier.deferred` holds the message and `frontier.pause` the reason code (`PauseReason`):
`spend_cap` (the run's dollar hard stop), `envelope` (the era envelope, borrowing and reserve are spent; raising the cap
resumes), `request_cap` (the installation or run request allowance), `provider` (the connection), or `viewer`
(playback was stopped). It is `null` while the run is not paused.

## Shared types and settled points

The response types live in `packages/contracts/settlement.ts`: `PlaceSummary`, `PlacesResponse`, `Maintenance`,
`PlaceThread`, `PlaceDetail`, `ThreadEntry`, `ThreadRevision`, `ThreadDetail` and `FoundersResponse`; for the newer
routes, `PeopleResponse` (`PersonSummary`, `SeatSummary`, `HouseholdSummary`), `ErasResponse` (`EraSummary`,
`EraHighlight`), `MomentsResponse` (`Moment`, `MomentPlace`, `MomentPerson`, `MomentLine`, `momentKinds`), `ForkOptions`
and `ForkChange` (`forkChangeSchema`). Their names
and shapes match the ones the viewer defined in `apps/viewer/api.ts`, so the viewer can import them.

1. **Messages.** `ThreadMessage` (the bounded `thread.recent` in a snapshot) has no `scene`. The transcript route
   returns `ThreadEntry = ThreadMessage & { scene }`.
2. **Revisions.** `Thread.revisions` in a snapshot has no `text`. `ThreadDetail.revisions` (`ThreadRevision`) adds a
   rendered `text`. `terms` may be `null` on both; a talk thread has no terms.
3. **Coordinates and seasons.** `Place.position` and `Zone.center` are `[x, z]` on the existing terrain ground plane.
   They use the same coordinates as the legacy sites, roughly -20 to 20. Seasons are 0-based (0 spring, 1 summer,
   2 autumn, 3 winter). `world.minute` counts seasons: `year * 4 + season`.
4. **Places list.** `threads` is a count and `built` is the year the place was first built (or `null`). `purpose`, `exposure` and `builders` are left out of the list; fetch the
   place detail for them.
5. **Spend cap.** The server reads `settlement.spendCap` (microdollars). For live runs it defaults to 25,000,000 ($25).
   Scripted runs ignore it.
6. **Snapshot.** For settlement-v1 worlds, legacy `sites`, `paths`, `lots`, `messages`, `projects` and `agreements` are
   empty, and `actors` is `{}`.
