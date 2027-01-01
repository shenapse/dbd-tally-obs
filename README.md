# dbd-tally-obs

Tournament tally & stream-overlay tool for Dead by Daylight events (1v4 and 1v1), in English and Japanese.

- **Any format:** groups (with a round-robin helper), single or double elimination, and combinations of them.
- **Killer and map pools (optional):** the organizer ticks the killers and maps in play, and clicks which maps each killer may be played on. Staff pick both per set from dropdowns. In the input console, picks that are already set are locked behind **Change**, which saves killer and map together as one undoable step.
- **Hook stage penalties (optional, 1v4):** the organizer turns them on and sets the unit (0.5 by default). Input staff set a penalty per side in each half, behind a **Change** button so it is never hit while counting.
- **Optional 1v4 metrics:** besides gens, hook stages and fresh hooks, the organizer can turn on **Death hooks** (survivors who reached their 2nd hook stage, including those who died on a hook later) and **Escapes**. Turning one off hides its values without deleting them.
- **Stats check (1v4):** finds numbers that can't happen together in one half (penalties not counted), such as more fresh hooks than hook stages, or more escapes than the hook stages leave possible. Counting and undo are never refused, so buttons can be pressed in any order. A half whose numbers don't add up shows an amber warning, and **Check stats** checks a set on demand. Locking such a half, or declaring the set winner, asks for a confirm, and the server refuses an unconfirmed set winner (`inconsistent_stats`). Two event settings adjust it:
  - *Hook stages come only from hooks* (on by default) also checks hook stages against the number of hooked survivors, e.g. ceil(hook stages / 3) ≤ fresh hooks. Turn it off if your rules give hook stages for a mori, bleed-out or disconnect.
  - *A finished half with fewer than 5 gens must have 12 hook stages* (off by default) is for rules that count hatch escapes and time-outs as sacrifices. It is checked only once a half is being closed, never while it is played.
- **Winner rule (optional, 1v4):** the organizer can set an order of count metrics, e.g. gens → hook stages → fresh hooks. The first metric that differs gives the winner by rule (the larger number wins, penalties included; all equal is a draw). The input console shows that result to staff once both halves are entered. It never declares a winner: staff can still declare another one after a confirm (the server refuses it unconfirmed, `winner_rule_mismatch`), and a declared winner that no longer fits the rule gets an amber note and is not changed. Overlays and generated texts never show the rule's result.
- **Rules per stage (1v4):** in the Stages tab, the organizer can override the optional metrics, both stats check settings and the winner rule for one stage, e.g. no winner rule in groups but escapes and a tiebreak order in the finals. Everything a stage doesn't override follows the event settings, also when those change later. The input console, overlays, group tables and generated texts use the rules of the matchup's stage, and the console marks such matchups with a **Stage rules** tag. Operators see the rules but can't change or undo them. Custom metrics are always event-wide. A group that has matchups can't be moved to another stage.
- **Accounts and roles:** admins, organizers and staff log in with Discord. Organizers give each staff member a role (operator, inputter, caster), for the whole organization or per event. Staff can also work without an account through secret role links; overlays and read-only API keys always use them.
- **Matchup results in the input console:** whoever runs a matchup claims it, then enters stats, compares both teams side by side per set, and declares the set and matchup winners there. Matchups and Bracket cover who plays whom and show results read-only, with a link to the console. Group ranks and advancers are declared in Stage results.
- **Locked and collapsible halves:** each half in the input console can be locked once it's final. The server then refuses changes to its stats, killer side and penalties until someone who can edit the matchup unlocks it, after a confirm. Once both halves are locked, the set's killer and map are locked too. After a set winner is declared, the console offers to lock both halves but never locks them on its own. Undo and redo still work on a locked half, after a confirm. Locked halves start collapsed to a one-line summary, and collapse state is kept per browser.
- **Append-only event log:** live +/- counters, chase stopwatches and undo/redo. Every change is kept in the history.
- **Delay-safe overlays:** each caster link has a stream delay. The server never sends an overlay (or the caster's control page) anything newer than *now − delay*. Casters can hold and step through updates; "show all" needs an explicit confirm.
- **No built-in judging:** the tool knows the metrics but never decides a winner. Staff declare set and matchup winners, group ranks and advancers. The tool only tallies what was declared. With a winner rule it warns staff about a set winner that goes against the rule, but the declaration counts.

## Layout

```
packages/core   shared TS: domain types, zod event schemas, reducer/Projector, permissions,
                delay engine, selectors, bracket generators, HTTP/WS contract (src/api.ts)
apps/worker     Cloudflare Worker (Hono) + EventRoom Durable Object (SQLite log) + D1 registry
apps/web        React + Vite SPA: admin, organizations, organizer, operator, input console, caster control, OBS overlay
```

## Develop

```sh
npm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # Discord app + your Discord user id
npm run dev        # Vite + Cloudflare plugin: SPA and API on one local Worker
npm test           # core + worker tests
npm run typecheck
npm run sync:vocab # refresh killer/map names from shenapse/dbd-assets, then commit packages/core/src/vocab.json
```

Fill in `.dev.vars` first (see [Login setup](#login-setup)), then open `/admin` and log in. The D1 registry tables create themselves on first use, so local dev needs no migration step.

`NO_CF=1 npm run dev` runs Vite alone and proxies `/api` to a separately started `npm -w @dto/worker run dev` (wrangler on :8787). For logins to work in this mode, set `PUBLIC_ORIGIN=http://localhost:5173` in `.dev.vars`.

## Accounts, organizations and staff

- **Login** is Discord OAuth2 with the `identify` scope only (id, name, avatar; no email, servers or messages). Sessions last 30 days and are extended while in use.
- **Admins** are the Discord user ids in `ADMIN_DISCORD_IDS`. They create organizations, manage all events in `/admin`, and can open any organization or event as an organizer; in an event's history they show as "name (admin)".
- **Organizations** own events. An admin creates one and sends its organizer the invite URL (one use, 7 days). Organizers create and import events, and manage members. All organizers of an organization have the same rights, and it always keeps at least one.
- **Members** join through invite URLs that an organizer creates with a role, a number of uses and an expiry; invites can be withdrawn. An existing member who opens one keeps their role.
- **Roles:** each member has a default role for all events of the organization: operator, inputter, caster, or *no access*. In an event → **Staff & links**, an organizer can set another role for that event only. Changes apply at once: open pages reconnect with the new role, and claims and overlay URLs the person may no longer have end.
- **Role links** (operator, inputter, caster, API) work as before, next to logins, for staff without an account. A page opened through a link always acts as that link, also in a logged-in browser. Organizer links no longer exist in an organization's events.
- **OBS** can't log in. A logged-in caster creates an overlay URL on the caster page. It is read-only, shown once, and replaced when a new one is created.

### Events from before accounts existed

They have no organization and keep running on their organizer link. To move one:

- the organizer opens the organizer link, logs in, and picks the organization in the banner; or
- an admin assigns it in `/admin` → Events → Organization.

Moving can't be undone. It ends all organizer links of the event and its rehearsal copies; all other links keep working.

### Login setup

1. Create an application at <https://discord.com/developers/applications>.
2. Under OAuth2, add the redirect URIs `https://<host>/api/auth/discord/callback` and, for local dev, `http://localhost:5173/api/auth/discord/callback`.
3. Set these three values, in `apps/worker/.dev.vars` locally and as Worker secrets in production:

| Name | Value |
|---|---|
| `DISCORD_CLIENT_ID` | The application's client id |
| `DISCORD_CLIENT_SECRET` | The application's client secret |
| `ADMIN_DISCORD_IDS` | Discord user ids of the admins, comma separated (Discord: Developer Mode → right-click yourself → Copy User ID) |

Without the first two nobody can log in; without the third there is no admin.

## Rehearsal, export and import

- **Rehearsal copy** (organizer → Settings): copies the event's structure (teams, stages, groups, matchups, settings) into a new sandbox event without any results. It can optionally recreate all staff/caster/API links with fresh tokens. The copy belongs to the same organization, and staff have the same roles in it. Sandbox events show a REHEARSAL banner (a small tag on overlays) and are deleted automatically after their TTL (default 72 h, hourly cron).
- **Export** (organizer → Settings): downloads the full event log as JSON.
- **Import** (organization page, organizers): creates a new event from an export, replaying the log exactly. Imported links start revoked; reissue them in Staff & links to get working URLs (organizer links can't be reissued).

## Deleting events

- **Organizer** (Settings → Delete event…): type the event name to confirm; the dialog offers "Download export first". **Admin** (`/admin` → Events → Delete).
- A delete takes the event offline at once: every link answers `410 deleted`, open sockets close, and overlays go blank. Its rehearsal copies are deleted with it.
- For 7 days the admin can **Restore** it (with the copies deleted together with it) or **Wipe now**. After that, the hourly cron wipes it for good (log, links, private notes, Discord webhook).
- The admin's event list shows each event's status (live, expiry, or who deleted it and when it will be wiped) and, under **Recent changes**, its latest 10 log entries.
- **Bulk actions** (`/admin`): filter the list by name/ID and status, tick rows (or the header box for all shown rows), then **Delete**, **Restore** or **Wipe now**. Bulk wipe only touches events that are already deleted and is confirmed by typing the number of events. Requests go in chunks of 10, and the page waits out the admin rate limit if it is hit.

## Texts, PNGs and private notes

- **Generated texts** (EN/JA, by audience rather than platform):
  - *Participants*: by default a matchup call with teams, set/half, which team plays killer in the 1st half, killer and map picks, start time and lobby details, plus an organizer-defined footer (rules, check-in instructions).
  - *Stream audience*: by default half, set and matchup results (with the team that picked the killer, if set), with a character counter and an optional length limit.
  - Results only ever name winners that staff declared.
  - On the caster page, audience texts come from the caster's delayed state, so posting them never spoils the stream.
- **Folding sections** (Texts tab): participant notes for the matchup, *Send calls for a group*, *Discord*, *Text formats* and *Participant footer* fold to their heading line. Unsaved changes and Discord's connection show on the folded line; each browser remembers what was folded. Matchup notes start open, the rest start folded.
- **Text formats** (organizer/operator → Texts → Text formats): every text's exact wording is a template, so staff can copy it without fixing anything by hand. Each audience has a list of named texts (add, reorder, delete, reset to the built-in ones); each text needs a matchup, a set or a half, has an EN and a JA template (a missing one falls back to the other) and an optional short template used over the length limit. The editor inserts placeholders at the cursor, flags unknown ones and previews the result for the picked matchup.
  - `{teamA}` is replaced by its value; everything else (words, separators, line breaks) is copied as written. Numbers are plain (`{game}` = 2), so `Set {game}` and `第{game}セット` are both up to you; `{halfOrdinal}` gives `1st`/`2nd` for `{halfOrdinal} half`.
  - `[[ … ]]` is an optional part, left out whole if any placeholder directly inside it is empty (e.g. `[[Map: {map}\n]]`); parts nest. `{if…}` flags print nothing and only keep or drop their part (`[[{ifDraw}Draw]][[{gameWinner} wins]]`). `{{` and `}}` are literal braces.
  - Lists have per-text settings: how one stat is written (`{label}: {value}[[ [{penalty} penalty]]]`) and the separator between stats (also for the short template), one line of `{games}` and the separator between lines, and the separator between players in `{rosterA}`/`{rosterB}`.
  - Placeholders: matchup `event context teamA teamB shortA shortB scoreA scoreB bestOf matchupWinner rosterA rosterB games` and flags `ifNoMatchupWinner ifNoGame ifNoHalf`; set `game killer map pickedBy killerFirst killerSecond gameWinner statsA statsB A.<metric> B.<metric>` and flags `ifDraw ifNoWinner ifNoKiller`; half `half halfOrdinal killerTeam survivorTeam killerStats survivorStats K.<metric> S.<metric>`; participants only `startTime lobby note footer`.
  - Audience formats are part of the event log (`texts.set`), so casters get them (after their delay). Participant formats are private notes (`participantFormats`), as they may hold staff-only text.
- **Private notes**: start times, lobby details, the participant footer, participant text formats and Discord mentions are stored outside the event log. They are visible to staff only and never sent to caster or API links, overlays or the public API.

## Discord matchup calls

Optional. Participant texts can be sent to one Discord channel through a channel webhook, with both teams mentioned, so nobody has to copy, paste and ping by hand. Copy & paste keeps working without it.

- **Connect** (organizer/operator → Texts → Discord): paste the channel's webhook URL (Discord: channel settings → Integrations → Webhooks). The server checks it with Discord and keeps it to itself: it is never shown again, exported or copied into a rehearsal.
- **Mentions per team** (organizer/operator → Teams → Edit): paste mentions as Discord shows them (`<@user id>`, `<@&role id>`, several at once), or bare IDs as users or roles.
- **Staff decide what is sent.** The tool may pre-select a set and half, but only as a suggestion that staff see and can change. It comes from the on-air marker, else the first set without a winner (its 2nd half once that has counts or timers). A tag says where it came from (*On air*, *Suggested: …*, *Chosen by you*). A suggestion never moves by itself: when a newer one applies, the screen offers it with *Use it*.
- **Send** (organizer/operator, or the inputter holding the matchup): each participant text has a *Send to Discord* button. A confirm names the matchup, set and half, and shows the final message (the mention line of both teams, then the text as shown, edits included) and who gets pinged. The message is frozen when the confirm opens, and exactly that is posted. If new data or an edit changes it meanwhile, sending is blocked until staff look at the new message. Only the team mentions can ping: mentions typed in the text itself never do.
- **Send calls for a group** (beta; organizer/operator → Texts): one text for every matchup of a stage or group, sent one after another within Discord's rate limits. The text's level (per half, per set, whole matchup) decides what each row asks for. Each row has its own Set and Half choice, pre-selected from the suggestion. *Set all rows to* changes them all at once. *Review* shows every message in full and freezes it; if any of them changes before sending, *Send* is blocked until staff review again. Matchups with an undecided team are skipped.
- **Matchup labels** on staff screens are spelled out: "Group A · Round 1 · Matchup 2". In round robin, the matchup number restarts every round; bracket matchups keep the bracket's number ("Semi-final · Matchup 1").
- **Repeats**: every send is recorded (who, when, which text, and the set/half it was written for). Sending the same call again warns in the confirm and still allows it; calls already sent start unticked in a group send.
- **Length**: a message is at most 2000 characters with its mention line. Texts use their short template when the full one would not fit.
- **Rehearsals** keep the team mentions but not the webhook. A rehearsal can connect a test channel; its messages start with `[REHEARSAL]` and never ping anyone.
- **PNG export**: casters can save the current scene as a 1920×1080 PNG, with a transparent or solid background.
- **Overlay layout**: each caster link positions and scales the scoreboard (anchor, offsets, scale).

## Custom overlays

To show the data in your own design, start from the HTML template: **Download HTML template** on the caster page. Edit it, then add it in OBS as a Browser source with *Local file* ticked (1920×1080).

- It connects by itself, reconnects, and follows the caster page: matchup, scene, visibility, language, delay and hold. The delay is enforced by the server, as for the built-in overlay.
- The file contains a read-only token: it can show the stream, not steer it. Don't publish the file. A caster has one read-only token at a time, and a new one stops the last. Logged-in casters use the same one for the overlay URL and the template.
- Without a caster, create an API key in Staff & links and download the template there. An API key follows nobody: set `MATCHUP` in the file (opened without one, it lists the ids).
- The data (`OverlayData`) comes ready to show: names in one language, scores, resolved bracket slots, and hook stages with penalties. Fields are listed in `/docs/api`. Get it once with `GET /api/e/<eventId>/overlay`, or live over the WebSocket with `"view":"overlay"`.

## Rate limits

- **Admin endpoints** and **login callbacks**: limited per IP.
- **Failed authentication**: unauthenticated requests on `/api/e/*` are counted per IP; past the limit, only further *failing* requests get 429. Valid tokens are never refused, since venues often share one IP.
- **Writes**: each link has a token bucket (burst 50, 10/s); normal tapping never hits it.
- **Live connections**: a socket that floods messages is closed with code 4008.

## Concepts

| Term | Meaning |
|---|---|
| Stage | A phase of the event: groups, single_elim, double_elim or custom |
| Matchup | Team vs team: two slots, best-of-N **sets**. The context label ("Group A", "Semi-final") says where it belongs |
| Set (セット) | Each set has a 1st half and a 2nd half (第1試合 and 第2試合). Teams swap sides between them. The API stores sets in `games` and their two halves in `halves`. |
| Killer / map pool | Optional lists in organizer → Killers & maps. A killer allows any map, or only the maps ticked for it. Maps are boxed by realm, outlined in its theme color (`REALM_COLORS` in `packages/core/src/vocab.ts`). Names (EN/JA) and realms come from [dbd-assets](https://github.com/shenapse/dbd-assets). The server rejects picks outside the pools or their allowed combinations |
| Killer side | Which team plays killer in the 1st half, selected for each set under Matchups and changeable in the input console. With the rule in organizer → Killers & maps on, it follows the team set as picking the killer, and changing the order asks for confirmation |
| Half (試合) | The 1st or 2nd half of a set. Metrics credited to the killer or survivor side. 1v4: gens / hook stages / fresh hooks. 1v1: chase time. Organizers can add custom metrics |
| Hook stage penalty | For rule violations, set per half. On the killer side it takes hook stages away, on the survivor side it adds them; both count for the team playing killer, and may go below 0 or above 12. Tables, overlays and result texts show the adjusted number with a note. The tapped count is stored unchanged |
| Slot | A fixed team, or the winner/loser of another matchup (auto-filled from staff declarations; operators can override) |

## API

Interactive docs: `/docs/api` (rendered from `/api/openapi.json`). See `packages/core/src/api.ts` for the full contract. External read-only consumers use an API key link token:

```sh
curl -H "Authorization: Bearer $TOKEN" https://<host>/api/e/<eventId>/snapshot
curl -H "Authorization: Bearer $TOKEN" "https://<host>/api/e/<eventId>/log?after=0"
curl -H "Authorization: Bearer $TOKEN" "https://<host>/api/e/<eventId>/overlay?matchup=<matchupId>"
```

Responses never include entries newer than the key's minimum delay.

## Deploy

Deployed instance: `https://dbd-tally-obs.shena47.workers.dev` (registry D1 `dbd-tally-obs-registry`).

```sh
npx wrangler login          # once
npm run deploy              # build, strip local .dev.vars, deploy the Worker + assets
```

- **Deploy config:** `npm run deploy` deploys `apps/web/dist/dbd_tally_obs/wrangler.json`, the Worker config the Vite plugin generates. Don't run a bare `wrangler deploy` in `apps/web`: its default redirect points at an assets-only config, which would deploy a site with no API.
- **First-time setup on a new account:**
  - Create the D1 database (`cf d1 create --name dbd-tally-obs-registry`) and put its id in `apps/worker/wrangler.jsonc`.
  - Set the three [login secrets](#login-setup): `npx wrangler secret put <name> --config apps/web/dist/dbd_tally_obs/wrangler.json`.
  - Keep the `ratelimits` `namespace_id` values unique within the account.
- **Registry schema:** the Worker creates and upgrades it on first use. `migrations/*.sql` is the same schema, if you prefer to apply it explicitly.
- **CI/CD:** `.github/workflows/ci.yml` runs typecheck and tests on every push and PR. `main` is the integration branch and doesn't deploy. Pushes to `release` (or a manual run on `release`) deploy with `npm run deploy` and smoke-check the live site. To ship, open a PR from `main` into `release` and merge it once `test` passes. Both branches take changes only through PRs, and the `production` environment accepts deploys from `release` only. The deploy needs the repo secret `CLOUDFLARE_API_TOKEN`, a Cloudflare API token from the "Edit Cloudflare Workers" template plus D1 Edit, and the repo variable `CLOUDFLARE_ACCOUNT_ID`. Deploys run one at a time and are never cancelled midway.
- **`cf` CLI:** `cf` 0.15 manages D1 and other resources here, but can't deploy this Vite project; `cf` 1.x with a typed `cloudflare.config.ts` could replace wrangler later.
