# dbd-tally-obs

Tournament tally & stream-overlay tool for Dead by Daylight events (1v4 and 1v1), in English and Japanese.

- **Any format:** groups (with a round-robin helper), single or double elimination, and combinations of them.
- **Roles via secret links:** organizer, operator, inputter, caster, and read-only API keys.
- **Append-only event log:** live +/- counters, chase stopwatches and undo/redo. Every change is kept in the history.
- **Delay-safe overlays:** each caster link has a stream delay. The server never sends an overlay (or the caster's control page) anything newer than *now − delay*. Casters can hold and step through updates; "show all" needs an explicit confirm.
- **No built-in judging:** the tool knows the metrics but never decides a winner. Staff declare game and matchup winners, group ranks and advancers. The tool only tallies what was declared.

## Layout

```
packages/core   shared TS: domain types, zod event schemas, reducer/Projector, permissions,
                delay engine, selectors, bracket generators, HTTP/WS contract (src/api.ts)
apps/worker     Cloudflare Worker (Hono) + EventRoom Durable Object (SQLite log) + D1 registry
apps/web        React + Vite SPA: admin, organizer, operator, input console, caster control, OBS overlay
```

## Develop

```sh
npm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # ADMIN_KEY for local dev
npm run dev        # Vite + Cloudflare plugin: SPA and API on one local Worker
npm test           # core + worker tests
npm run typecheck
```

Open `/admin` and enter the `ADMIN_KEY` (`dev-admin-key` locally) to create an event. The D1 registry table creates itself on first use, so local dev needs no migration step. Creating an event gives you the organizer link. From the organizer page you create the other links: operator, inputter, caster (each caster link also gets an OBS overlay URL), and API.

`NO_CF=1 npm run dev` runs Vite alone and proxies `/api` to a separately started `npm -w @dto/worker run dev` (wrangler on :8787).

## Rehearsal, export and import

- **Rehearsal copy** (organizer → Settings): copies the event's structure (teams, stages, groups, matchups, settings) into a new sandbox event without any results. It can optionally recreate all staff/caster/API links with fresh tokens. Sandbox events show a REHEARSAL banner (a small tag on overlays) and are deleted automatically after their TTL (default 72 h, hourly cron).
- **Export** (organizer → Settings): downloads the full event log as JSON.
- **Import** (`/admin`): creates a new event from an export, replaying the log exactly. Imported links start revoked; reissue them in Links to get working URLs.

## Texts, PNGs and private notes

- **Generated texts** (EN/JA, by audience rather than platform):
  - *Participants*: a match call with teams, game/half, killer side, map, start time and lobby details, plus an organizer-defined footer (rules, check-in instructions).
  - *Stream audience*: half, game and matchup results, each in a full and a compact form, with a character counter and an optional length limit.
  - Results only ever name winners that staff declared.
  - On the caster page, audience texts come from the caster's delayed state, so posting them never spoils the stream.
- **Private notes**: start times, lobby details and the participant footer are stored outside the event log. They are visible to staff only and never sent to caster or API links, overlays or the public API.
- **PNG export**: casters can save the current scene as a 1920×1080 PNG, with a transparent or solid background.
- **Overlay layout**: each caster link positions and scales the scoreboard (anchor, offsets, scale).

## Rate limits

- **Admin endpoints**: limited per IP.
- **Failed logins**: failed bearer-auth requests on `/api/e/*` are counted per IP; past the limit, only further *failing* requests get 429. Valid tokens are never refused, since venues often share one IP.
- **Writes**: each link has a token bucket (burst 50, 10/s); normal tapping never hits it.
- **Live connections**: a socket that floods messages is closed with code 4008.

## Concepts

| Term | Meaning |
|---|---|
| Stage | A phase of the event: groups, single_elim, double_elim or custom |
| Matchup | Two slots, best-of-N **games**. The context label ("Group A", "Semi-final") says where it belongs |
| Game | Two **halves**; the sides swap killer between them |
| Half | Metrics credited to the killer or survivor side. 1v4: gens / hook stages / fresh hooks. 1v1: chase time. Organizers can add custom metrics |
| Slot | A fixed team, or the winner/loser of another matchup (auto-filled from staff declarations; operators can override) |

## API

Interactive docs: `/docs/api` (rendered from `/api/openapi.json`). See `packages/core/src/api.ts` for the full contract. External read-only consumers use an API key link token:

```sh
curl -H "Authorization: Bearer $TOKEN" https://<host>/api/e/<eventId>/snapshot
curl -H "Authorization: Bearer $TOKEN" "https://<host>/api/e/<eventId>/log?after=0"
```

Responses never include entries newer than the key's minimum delay.

## Deploy (not yet exercised)

1. Create the registry database: `npx wrangler d1 create dbd-tally-obs-registry`. Put its id in `apps/worker/wrangler.jsonc`, replacing the placeholder `database_id`.
2. Set the admin secret: `npx wrangler secret put ADMIN_KEY` (run from `apps/worker`).
3. In `apps/worker/wrangler.jsonc`, make sure the `ratelimits` `namespace_id` values are unique within your Cloudflare account.
4. Build and deploy: `npm run build`, then `npx wrangler deploy` from `apps/web`. The build writes a deployable config to `apps/web/dist/dbd_tally_obs/`.

The global `cf` CLI (v0.15) could not run this workspace locally (`cf dev`), so local dev uses wrangler through the Vite plugin. `cf deploy` is untested.
