# Deploying civilAItion

civilAItion runs in one of two modes. You pick the mode explicitly. The server never switches modes on its own.

| | Local (default) | Public (`CIVIL_PUBLIC=1`) |
|---|---|---|
| Who uses it | You, on your own machine | Anyone with the link |
| OpenAI key | Yours, from `.env` (`OPENAI_API_KEY`) or typed into the viewer | **Never the server's.** Each visitor types their own key, and it is used only for that visitor's runs. |
| Listens on | `127.0.0.1` only | `CIVIL_HOST` (default `0.0.0.0`), behind your HTTPS proxy |
| Accepts | Loopback `Host` and `Origin` only | Only `CIVIL_PUBLIC_ORIGIN` |
| Curated recordings | Listed, read-only | Listed in the gallery, read-only, no key needed |
| Scripted and fixture runs, events, installation budget | Available | Off |

## The key rule

**Your OpenAI key must never be usable by anyone else.** The code enforces this in five ways.

1. **A public server refuses to start if an OpenAI key is in its environment.**
   - If `OPENAI_API_KEY`, or any other non-empty `OPENAI_*` variable, is set when `CIVIL_PUBLIC=1`, the process prints one line and exits with code 1 before it opens the database or listens.
   - The error names the variable but never prints its value.
   - `buildServer({ public })` also refuses an `envKey`.
   - Start a public server with `npm run start:public`. That script does not load `.env`. Do **not** use `npm start` for public hosting: it loads `.env`, and the public server will then refuse to start.
2. **Visitors bring their own keys.**
   - Each browser tab opens a *visitor session*. The session token is kept in that tab's `sessionStorage`; the key is not stored anywhere in the browser.
   - The key is sent once, to `POST /api/v1/provider/connect`. It must look like `sk-…`.
   - The server holds the key only in the memory of that visitor's own provider object. It never goes into the database, the command receipts, the attempts ledger, exports, recordings, logs, error messages or responses. Fastify's logger is off.
   - The key is dropped when any of these happens:
     - the visitor clicks Disconnect;
     - the tab is closed, reloaded or navigated away (the viewer sends a disconnect on `pagehide`);
     - the session has been idle for 20 minutes (`CIVIL_IDLE_MINUTES`);
     - the session is 6 hours old;
     - the server restarts.
   - In public mode the viewer's "remember this key" option is hidden. Any key that a local install left in `localStorage` is deleted.
3. **Visitors' runs are isolated from each other.**
   - A live run belongs to the session that started it. Only that session can do the following:
     - step it, play it, raise its caps, list its attempts, replay-check it, or download its full export.
   - Everyone else can watch the run: its scenes, places, people, moments, eras and codex.
   - Anyone can fork the run into a run of their own, paid with their own key. A fork gets a fresh lineage, so it never shares a ledger, a dollar cap or a request limit with its parent.
   - Ownership is held in memory only. After a restart, nobody can advance an old visitor run. Those runs remain viewable.
4. **Per-visitor limits.** Each visitor chooses a dollar cap for their session when they connect. The default is $2, and the server maximum is $50 (`CIVIL_MAX_VISITOR_DOLLARS`).
   - **Dollar cap.** Before each call, the cap is checked atomically against that visitor's own ledger rows (the `owner` column, an opaque random id). The installation-wide allowance does not apply in public mode, so one visitor can never use up an allowance that others share.
   - **Model calls.** 240 a minute (`CIVIL_CALLS_PER_MINUTE`), and at most 8 in flight at once.
   - **Commands.** 120 a minute.
   - **Runs.** 6 started per session, and 2 playing at once.
   - **Per address.** 30 new sessions per 10 minutes, and 12 open event streams.
   - **Server-wide.** At most 400 sessions (`CIVIL_MAX_SESSIONS`). When the limit is reached, the oldest idle session is ended.
5. **The viewer bundle never contains a key.**
   - Vite exposes only `VITE_*` variables that the code reads, and the viewer reads none.
   - `tests/production-keys.test.ts` builds the viewer with a sentinel key in `OPENAI_API_KEY` and `VITE_*`. It then checks that the build output, and `apps/viewer/dist`, contain no key-shaped string (`sk-…`).

In public mode, responses also carry these headers:

- a strict Content-Security-Policy: scripts from the server's own origin only, and connections to `'self'` only;
- `frame-ancestors 'none'`;
- HSTS, when the origin is `https`.

Visitors' calls can only go to `api.openai.com`, and redirects are refused.

## Running locally (your machine, your key)

```sh
npm install
echo 'OPENAI_API_KEY=sk-…' > .env    # optional; you can also connect a key in the viewer
npm run dev                          # API on 127.0.0.1:4310, viewer on 127.0.0.1:5173
# or: npm run build && npm start     # one server on http://127.0.0.1:4310
```

This mode is unchanged:

- The key in `.env` is loaded into the one local provider.
- The viewer may remember a key in your browser's `localStorage`. This is opt-in.
- Fixture runs, scripted runs, events and the installation allowance all work as before.

## Running in public (hosted)

```sh
npm ci && npm run build              # builds apps/viewer/dist (the server serves it)
env -u OPENAI_API_KEY \
  CIVIL_PUBLIC_ORIGIN=https://civil.example.com \
  CIVIL_TRUST_PROXY=1 \
  CIVIL_DB=/var/lib/civil/public.sqlite \
  PORT=4310 \
  npm run start:public
```

Put it behind an HTTPS reverse proxy (Caddy, nginx, or a platform load balancer) that does the following:

- Serves `CIVIL_PUBLIC_ORIGIN` and forwards to the server's port.
- Keeps the original `Host` header. The server accepts only the origin's host.
- Sets `X-Forwarded-For`, and you set `CIVIL_TRUST_PROXY=1`. Without both, every visitor appears to come from the proxy's address, and the per-address limits apply to all visitors together.
- Does not buffer `text/event-stream` responses. The server already sends `X-Accel-Buffering: no`.
- Rate-limits GET requests per client. The server limits commands and model calls itself, but read routes over a century of history are not free.
- Has request logging that does not record request bodies. A visitor's key travels only in the body of `POST /api/v1/provider/connect`.

Environment variables:

| Variable | Meaning |
|---|---|
| `CIVIL_PUBLIC=1` | Required for public mode. |
| `CIVIL_PUBLIC_ORIGIN` | Required. The exact origin visitors use, e.g. `https://civil.example.com`. |
| `CIVIL_HOST`, `PORT` / `CIVIL_PORT` | Listen address and port. Defaults: `0.0.0.0` and `4310`. |
| `CIVIL_TRUST_PROXY=1` | Use `X-Forwarded-For` for client addresses. |
| `CIVIL_DB` | SQLite file. Holds curated recordings and visitor runs. Never holds keys. |
| `CIVIL_RECORDINGS` | Directory of curated recordings. Default: `packages/scenarios/recordings/`. |
| `CIVIL_IDLE_MINUTES`, `CIVIL_MAX_SESSIONS`, `CIVIL_CALLS_PER_MINUTE`, `CIVIL_MAX_VISITOR_DOLLARS` | Limits described above. |

The database can be thrown away. On a fresh database, curated recordings are imported again at start.

## Adding a curated run

A curated run is a finished run from your local database, exported to a portable file. The file contains:

- the run's setup;
- for each scene, the recorded input (resident turns, rulings, world turns, narrations, compilations), with that scene's hash, input hash and journal hash.

States are not shipped. They are rebuilt by replay. No key, ledger row or attempt is ever part of a recording.

1. Play the run to its horizon locally. Usually that is a live run with your own key, with `narrator` on so that eras get narrations.
2. Export it:

   ```sh
   npm run record:settlement -- --save <run id> --as riverbank-century \
     --label "Riverbank, a century" --summary "One line for the gallery."
   ```

   - The command opens the database read-only and makes no model calls.
   - It writes `packages/scenarios/recordings/riverbank-century.json.gz`. Use `--plain` for `.json`, and `--out <dir>` for another directory.
   - It refuses an unfinished run. Pass `--partial` to record one anyway.
   - It refuses any file that contains a key-shaped string.
   - It re-imports the file into a scratch store before reporting success, so a recording that would not replay is caught on your machine.
   - Find the run id in the viewer (Saves) or with `GET /api/v1/saves`.
3. Commit the file, or copy it to the server's `CIVIL_RECORDINGS` directory, then restart the server. At start, the server does the following:
   - It imports each `<name>.json` or `<name>.json.gz` as the read-only run `starter-<name>`. Every scene is replayed and its hashes are checked; no model call is made.
   - It lists the run in the gallery, under the recording's title.
   - Add the run to `apps/viewer/public/gallery.json` (`order`, `titles`, `stories`, keyed `starter-<name>`) and rebuild, to place it and give it a hand-written story.
   - It keeps a recording it has already imported. If a re-recorded file ends on a different scene, it replaces the old one.
   - It skips a file that does not replay, with a one-line reason in the log.
4. Visitors can open the run with no key. They can jump between years and browse moments, eras, place histories, people and the codex. With their own key, they can fork it from any scene.

Recordings from older engine versions (rules '3', earlier profiles) still import. Scene 0 is rebuilt by whichever engine version reproduces the recorded hash.

## What the owner must do

- Never set `OPENAI_API_KEY` on the public host. The server will refuse to start if it is set.
- Use `npm run start:public`, not `npm start`, on the public host.
- Set `CIVIL_PUBLIC_ORIGIN`. Behind a proxy, also set `CIVIL_TRUST_PROXY=1`.
- Three curated runs are checked in (`packages/scenarios/recordings/`: River Bend, Terraced Bank, Divided Founders). Their gallery titles, order and one-line stories are in `apps/viewer/public/gallery.json`; a story there wins over the summary recorded with the run.
- Allow for the first start on a fresh database. The server replays and checks every curated scene before it listens: about two minutes for the three centuries on a laptop. Set your platform's start-up health check (`GET /api/v1/session`) to wait at least five minutes. Later starts on the same database skip runs already imported.
- If you ever pasted your key into a public deployment by mistake, rotate it in the OpenAI dashboard.
