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
                  "script": "grain-store", "spendCap": 20000000 } }
```

- `settlement` is a `SettlementSetup`. `founders` must have exactly 4 entries (one per seat, in seat order).
- `mode: "scripted"` plays offline from fixtures (`script`: `grain-store` or `quiet`, default `quiet`). `mode: "live"` uses the
  provider; `spendCap` is the per-run hard stop in microdollars (default 20,000,000 = $20).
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
