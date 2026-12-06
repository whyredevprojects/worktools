# Planning Poker - Claude Code Guide

## Project Overview

Real-time planning poker app built with Angular 22 + PartyServer on Cloudflare Workers (WebSocket) + Yjs (CRDT sync).

## Monorepo

This app lives in `apps/planning-poker` of the work tools pnpm monorepo (see the root
`README.md`). It doesn't use `tsconfig.base.json`. Teams use the central Desk Drawer accounts
service (service binding `ACCOUNTS` to the `accounts` Worker; `@workspace/accounts/app` in the
Worker, `@workspace/accounts/client/core` in the browser) and the app's own D1 database
(binding `DB`, database `planning-poker`). No auth secrets, no identity database, no email.
Quick code rooms need neither.

- Package manager is **pnpm** (workspace root); run `pnpm install` at the repo root, never `npm`.
- It keeps its own TypeScript: 6.0 (Angular 22 supports only `>=6.0 <6.1`; the rest of the repo
  is on TS 7). The Worker (`party/tsconfig.json`) compiles `@workspace/accounts`' TS source with
  it; keep it strict.
- Linting and formatting use the repo's Biome config (`biome.jsonc` at the root); there is no
  per-app lint script. Run `pnpm run lint` / `pnpm run lint:fix` from the root. One override for
  this app turns off `useLiteralKeys`, because the tsconfig's `noPropertyAccessFromIndexSignature`
  requires `obj["key"]` for index-signature types.
- Run the commands below from `apps/planning-poker`, or from the root with
  `pnpm --filter planning-poker run <script>`.

## Key Commands

```bash
pnpm run dev         # .dev.vars + local D1 migrations, then ng serve (:4200, proxies /api and
                     # /parties) + `wrangler dev` (:8787, with the fake accounts service as a
                     # second -c config) concurrently. Open :4200; sign in at /api/auth/dev-login
pnpm run dev:suite   # Same, but ACCOUNTS binds the real accounts dev server (run
                     # `pnpm --filter accounts dev` first; CLOUDFLARE_DEV_REGISTRY_PATH is set)
pnpm run build       # Production build
pnpm test            # Angular unit tests + party/ DO tests (Node) + Worker API tests (workerd)
pnpm run test:worker # Worker API / WebSocket-gate tests only (party/vitest.worker.config.ts)
pnpm run typecheck   # tsc for the app, its specs, party/, its specs and the worker tests
pnpm run preview     # Production build served by `wrangler dev` on :8787 (app + Worker)
pnpm run deploy      # Build + `wrangler deploy` (normally done by CI, see below)
pnpm run db:migrate:local  # Apply the D1 migrations locally
pnpm run kinds       # Check plugins/*/kind.json and write src/app/kinds/plugins.generated.ts
                     # (git-ignored; build, start, dev, test and typecheck run it first)
pnpm run e2e         # Playwright smoke test (e2e/) against `pnpm run e2e:server`: a production
                     # build, local D1 migrations and `wrangler dev` with the fake accounts on :8797
node scripts/check-plugins.ts --check   # Check plugins/ only, as CI does (no file written)
```

## Deployment

The monorepo's GitHub Actions workflow (`.github/workflows/ci.yml`) deploys this Worker on
every push to `main`, after typecheck, lint, tests and build pass for the whole repo
(`deploy` job, matrix entry `planning-poker`): it applies `migrations/` to the remote `DB`,
then deploys to `poker.deskdrawer.work`. The Worker has no secrets; the `accounts` Worker must
be deployed for its `ACCOUNTS` binding. Migrations must stay additive (the old Worker keeps
running during a deploy). One exception, made once: `0004_team_admins.sql` rebuilds
`team_members` to add `'admin'` to the `role` CHECK (the owner accepted a brief failure during
that deploy because nobody used the app yet). Don't take it as precedent.

## Architecture

- **Frontend**: Angular 22, standalone components, signals, zoneless change detection
- **Real-time**: PartyServer/Durable Objects (WebSocket) + Yjs (conflict-free data sync)
- **Persistence**: localStorage for user name (`pp-name`), Yjs snapshot in each room's Durable
  Object storage
- **Accounts and teams**: Hono app under `/api` (`party/api/`) with `appAuthRoutes()` at
  `/api/auth/*` (session, sign-out, update-user, login redirect, dev-login with the fake) and
  `requireUser` (RPC `getSession`, relays renewed cookies) on the team routes; teams, invites
  and team sessions in D1 via plain prepared statements (`party/api/store.ts`); names via
  `env.ACCOUNTS.getUsers` (`party/api/users.ts`, batches of 100; members' emails aren't
  available). GET routes must stay free of side effects (sibling apps share the cookie)
- **WebSocket gate** (`party/gate.ts`): runs before `routePartykitRequest`. Quick rooms
  (`planning-poker-{CODE}`) pass without asking the accounts service; team rooms
  (`t-{sessionId}`) need a same-origin upgrade, a session (`sessionFor(env.ACCOUNTS, request)`;
  503 when the service fails), team membership and an open session; room lobbies
  (`room-lobby/r-{roomId}`) need the same plus an existing, unarchived room in the user's team;
  any other name is 404.
  The Worker sets `x-pp-user-id` and, for lobbies, `x-pp-user-name` (client copies stripped) and the DO keeps it in connection state (`ppUserId`). The gate also replaces
  `_pk` (partyserver's connection id) on team rooms with its own random id
- **Socket closing**: the DO's RPC methods `disconnect(userId | null, code, reason)` and
  `participantCount()` are called by the Worker (`party/api/rooms.ts`, retried) after the D1
  change; partyserver's fetch never routes to them. They iterate the DO's own `sockets` set, not
  `getConnections()` (an id-keyed map where a reused `_pk` hides a socket). The DO's `onConnect`
  re-checks team-room access in D1 (`roomAccess`) after registering the socket, closing the race
  between the gate's check and a close/removal whose RPC already ran
- **Team rooms and the lobby**: every team session belongs to a room (`team_rooms`; each team
  gets a "General" room); at most one live session per room (partial unique index
  `team_sessions_one_live`, so Start is a conditional insert). Each room has a hibernating
  `RoomLobby` DO (`party/lobby.ts`) that broadcasts one full `LobbyState` (live session,
  presence, last ended). It holds no state of its own: the Worker calls `refresh()` (no payload)
  after each D1 write and the lobby re-reads D1 (`lobbyAccess`). When the last person leaves a
  room with a live session, an alarm ends it after 30 minutes (`endSessionIfLive`). The room
  page (`/team/:teamId/room/:roomId`) swaps lobby ↔ session on that state, with a 30 s REST poll
  as fallback. Spec and rationale: `docs/planning-poker/rooms-ux.md` (repo root)
- **Concurrent writes**: every permission check sits inside the write's own SQL statement (or
  batch), so a concurrent role change can't slip between a check and a write. `removeMember`
  and `setAdmin` only touch `role <> 'owner'` and need the caller to still be owner or admin;
  `deleteTeam` needs the caller to still be owner and, for the last member leaving, the only
  member; `transferOwnership` promotes the target and makes the old owner an admin in one batch;
  invite accept inserts only while the invite still exists. When a write changes nothing, the
  route re-reads to choose 403, 404 or 409
- **Roles**: `team_members.role` is `owner` | `admin` | `member` (`TeamRole`; `canManage(role)` is
  owner or admin). One owner per team. Owners and admins rename the team, replace the invite,
  remove members, make and remove admins (admins act on other admins too), archive and delete
  rooms, and turn voting types on and off. Nobody acts on the owner (409). Only the owner deletes
  the team and makes someone else owner; the old owner then becomes an admin
- **Voting types ("kinds")**: a kind is one JSON manifest (`shared/kind.ts`, schema 1:
  `checkManifest`, `resolveKind`, `parseKind`, `checkKindSet`). Three sources: core
  (`kinds/core.ts`: Point voting, the default kind `DEFAULT_KIND`), the repository's
  `plugins/<id>/kind.json` (collected into `kinds/plugins.generated.ts` by
  `scripts/check-plugins.ts`, loaded by `kinds/registry.ts` as a small lazy chunk when a room
  opens, never in `main`), and voting types people save in the app
  (`custom_kinds`, ids `custom-` + 20 hex; `shared/custom-kind.ts` is the check path, run by the
  editor and by the Worker on every save and read). `kinds/builtin.ts` lists the built-in ones.
  A room copies the resolved kind into its Yjs doc when it picks it, so a running round never
  changes. A merged plugin kind is live in every room at once; the kill switch is
  `DISABLED_KINDS` in `shared/kind-room.ts`. There is one voting path: point voting plays its
  manifest through the same runtime as every other kind, with no special cases.
  A kind with `script.scenes` is a game (scripted kind): scenes, integer variables, dice and
  `goto` rules, run by the server on close (`shared/kind-script.ts`: `runScript`, scene form,
  script state); one manifest of up to 32 KiB minified (`KIND_LIMITS.gameBytes`); kill switch
  `SCRIPTS_ENABLED` in `kind-room.ts` (design: `docs/planning-poker/scripted-kinds.md`).
  Spec: `docs/planning-poker/custom-kinds-ux.md` (repo root); plugin rules: `plugins/README.md`
  and `kind-skill/SKILL.md` (also copied into the build as `/kind-skill/SKILL.md`)
- **What a room offers**: each team stores overrides in `team_kind_settings`: built-in types
  (core, plugins) are on unless turned off; saved types are off until turned on. A
  saved type's first turn-on in a team is by its creator, as owner or admin there; after that any
  owner or admin toggles it (the row and its `added_by` stay when it is off). Caps: 20 saved
  types per person, 12 saved types on per team; at least one voting type stays on (409
  `last_kind`, guarded in SQL). A creator who leaves keeps
  their types on and can still edit them; a deleted account's types stay on, frozen. Team rooms
  offer exactly what is on. Quick rooms offer every built-in type (core and every plugin
  kind, shown like the core one) and, for a signed-in person, their own saved types and
  those on in their teams (`room/quick-kinds.ts`, a
  dynamic import, so `AuthService` stays out of `main`; signed out it offers nothing and never
  sends anyone to log in)

## Key Files

| File                                   | Purpose                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/app/app.routes.ts`                | Routes, all lazy; `/team/…` and `/join/…` use `signedInGuard` (itself lazy)                       |
| `src/app/shared/team-api.ts`           | `/api` contract: DTOs, channel-name patterns, close codes, limits (client + Worker)               |
| `src/app/shared/lobby-protocol.ts`     | Room lobby socket protocol: `LobbyState` and `parseLobbyState` (client + `RoomLobby`)             |
| `src/app/landing/landing.ts`           | Home screen: quick room; "Your teams" (signed in) or "Sign in for teams"                          |
| `src/app/room/room.ts`                 | Quick room: name prompt for direct link visitors, then `RoomViewComponent`                        |
| `src/app/room/room-view.ts`            | The room UI (header, kind picker, voting, history, confetti), shared by both rooms                |
| `src/app/services/room.service.ts`     | Core state: Yjs doc, y-partyserver provider, signals; `connectTo(roomName)`, `ended`              |
| `src/app/auth/`                        | `AuthService`, account menu, guards (`signedInGuard`, `/sign-in` + `/auth/confirm` stubs)         |
| `src/app/services/team-api.service.ts` | Typed `fetch` client for `/api` (`ApiError`; 401 marks the user signed out)                       |
| `src/app/teams/`                       | Teams panel (landing), team page, join page, session view (`team-session-view.ts`)                |
| `src/app/shared/web-awesome-teams.ts`  | Web Awesome elements only the account/team pages use (lazy, like `room/web-awesome.ts`)           |
| `party/worker.ts`                      | Worker entry: `/api/*` → Hono app, `/parties/*` → gate → Durable Object                           |
| `party/gate.ts`                        | WebSocket gate for rooms (auth, membership, open session, room-name format)                       |
| `party/api/`                           | `app.ts` (Hono), `teams.ts` (routes), `store.ts` (D1 SQL), `rooms.ts` (DO RPC), `users.ts`        |
| `party/server.ts`                      | `PlanningPoker` Durable Object (`YServer` from y-partyserver)                                     |
| `party/lobby.ts`                       | `RoomLobby` Durable Object: a team room's lobby (presence, live session, 30-min auto-end)         |
| `src/app/services/lobby.service.ts`    | Client for a room lobby socket (partysocket); provided by the room page                           |
| `src/app/teams/team-room-page.ts`      | Room page: lobby, joining transition, session view, history; old session links redirect           |
| `party/worker-tests/`                  | API + gate tests in workerd, local D1, fake accounts service (`env.ACCOUNTS.devSignIn`)           |
| `migrations/`                          | Planning Poker's own D1 schema (teams, members, invites, rooms, sessions, voting types)           |
| `src/app/shared/kind.ts`               | The kind contract: manifest check, `resolveKind`, `parseKind`, `checkKindSet`, `KIND_LIMITS`      |
| `src/app/shared/kind-script.ts`        | Scripted kinds (games): scene form, script state, `runScript` (pure; the server runs it on close) |
| `src/app/shared/kind-room.ts`          | A kind in a room: Yjs keys, `DISABLED_KINDS`, `roomKind`, `playedKind`, history entries           |
| `src/app/shared/custom-kind.ts`        | Check path for saved voting types (client editor + Worker): `checkCustomKind`, `brokenBySave`     |
| `src/app/kinds/`                       | `core.ts` (`DEFAULT_KIND`: Point voting), `registry.ts`, `builtin.ts`, `plugins.generated.ts`     |
| `scripts/check-plugins.ts`             | Checks `plugins/` (CI runs `--check`), writes `plugins.generated.ts`; refuses `custom-` names     |
| `plugins/`                             | Plugin voting types: only `<id>/kind.json` and `README.md`, checked by `scripts/check-plugins.ts` |
| `kind-skill/SKILL.md`                  | The `voting-kind` skill: the kind contract in prose (`party/kind-skill.spec.ts` pins it)          |
| `src/app/voting-types/`                | My voting types: list, editor (live check, preview), Teams dialog (`/voting-types…`)              |
| `src/app/teams/team-kinds.ts`          | Team page's Voting types: on/off switches, View dialog with preview                               |
| `src/app/room/quick-kinds.ts`          | Quick rooms: a signed-in person's saved types (dynamically imported by `room.ts`)                 |
| `party/api/kinds.ts`, `kind-store.ts`  | `/api/kinds` routes and a team's voting types; their D1 statements                                |
| `e2e/`                                 | Playwright smoke test and multi-person rounds (`playwright.config.ts` starts `e2e:server`)        |
| `wrangler.jsonc`                       | Static assets + Worker (`/api/*`, `/parties/*`), D1, `ACCOUNTS` binding, vars                     |
| `proxy.conf.json`                      | `ng serve` proxy: `/api` and `/parties` → `wrangler dev` (:8787)                                  |
| `src/environments/`                    | Party host: the page's own host (`location.host`) in dev and prod                                 |

## Room Code Format

6-character alphanumeric (A-Z, 0-9), uppercase. Room name: `planning-poker-{code}` (party `planning-poker`).
Codes from links and the join box go through `normaliseRoomCode` (trim, uppercase, validate): the
Worker refuses any other room name, so an invalid code shows an error instead of connecting.
Team session channels are `t-{sessionId}` (lowercase UUID, `sessionChannelName`); room lobbies are
`r-{roomId}` in party `room-lobby` (`lobbyChannelName`); see `team-api.ts`.

## Team API

All under `/api`, JSON, errors as `{ error: { code, message, fields? } }`. Every team endpoint
needs a signed-in user (401); a team, session or voting type the caller isn't in (or doesn't
own) is 404 (never 403); actions a member's role doesn't allow are 403; writes are same-origin
only. Types are in `src/app/shared/team-api.ts`. "Manager" below means owner or admin.

- `GET /me`, `/auth/*` (`appAuthRoutes()`: `session`, `sign-out`, `update-user`, `login`,
  `confirm`, `dev-login`)
- `GET /teams`, `POST /teams {name}` → 201 `{team, invite}`
- `GET /teams/:id` (includes the current invite link, `InviteDto | null`, for every member),
  `PATCH /teams/:id {name}` (manager), `DELETE /teams/:id` (owner)
- `POST /teams/:id/invite` (manager, regenerate) → 201 `InviteDto`; `DELETE /teams/:id/invite`
  (manager)
- `POST /teams/:id/leave` (anyone; the owner only as the last member);
  `DELETE /teams/:id/members/:userId` (manager; 409 for the owner);
  `POST /teams/:id/members/:userId/make-owner` (owner; the old owner becomes an admin);
  `POST …/members/:userId/make-admin`, `…/remove-admin` (manager; idempotent, return
  `TeamDetailDto`; 409 for the owner)
- `GET /teams/:id` also returns `rooms` and `archivedRooms` (`TeamRoomDto`, with live session
  and lobby `present` count)
- `POST /teams/:id/rooms {name}` → 201 (any member; 409 `name_taken` | `room_limit`);
  `GET /teams/:id/rooms/:roomId` (room + first history page); `PATCH …/rooms/:roomId`
  `{name}` (any member) / `{archived}` (manager); `DELETE …/rooms/:roomId` (manager)
- `GET …/rooms/:roomId/sessions?before=` (paged history); `POST …/rooms/:roomId/sessions
  {name?}` → 201 started, or 200 with the already-live session
- `GET /teams/:id/sessions/:sid` (with `room`); `POST /teams/:id/sessions/:sid/close`,
  `…/reopen` (any member; reopen 409 `room_busy` | `room_archived`). The old
  `POST /teams/:id/sessions` answers 410 `gone`
- `POST /invites/preview {token}`, `POST /invites/accept {token}` (joining is never a GET)
- Voting types. `GET /teams/:id` includes `kinds` (`TeamKindSummaryDto[]`: built-in, then the
  saved types the caller sees: members those on, managers also added-but-off and their own).
  `GET /teams/:id/kinds` → `TeamKindsDto` (`off`: built-in ids turned off; `kinds`: saved types
  on, resolved, for the picker; any member); `GET /teams/:id/kinds/:kindId` (the saved JSON for
  View; a member only for a type on); `PUT` / `DELETE /teams/:id/kinds/:kindId` turn a type on /
  off (manager, 403 for members; a saved type never added here only by its creator, else 404;
  409 `kind_limit` | `invalid_kind` | `last_kind`)
- My voting types: `GET /kinds` (`MyKindsDto`); `POST /kinds {manifest}` → 201 (manager of any
  team; 400 `invalid_kind`, 403 `not_eligible`, 409 `kind_limit` | `id_taken`, 413);
  `GET /kinds/available` (quick rooms: own usable types + those on in the caller's teams);
  `GET` / `PUT` / `DELETE /kinds/:kindId` (creator only, else 404; delete 409 `kind_in_use` |
  `last_kind`)

## Accounts in the client

- `AuthService.user` / `status` (`unknown` → `signed-in` | `signed-out`); `ready()` checks the
  session once (`fetchSession()` → `/api/auth/session`). `signIn(next?)` is `goToLogin` (the
  central login page via `/api/auth/login`). The app must never send anyone to log in on boot:
  only the team-route guard, the Sign in buttons and a 401 on a team page do. Components use
  `AuthService`; it reaches `@workspace/accounts/client/core` through the `ACCOUNTS_CLIENT`
  token, which tests replace with `createFakeAccounts()` (`src/testing/fake-auth.ts`).
- On each session check, `noteSignedInUser(id)` says whether another account was signed in
  here before; if so `auth/local-data.ts` clears `pp-name`, `pp-observer` and `pp-peer-id`.
  Add any new per-person local data there.
- Team sessions: `RoomService.connectTo("t-{id}", accountName)`. Close codes 4410/4403/4401 set
  `ended` and stop the provider's reconnects; other closes count in `failedAttempts`, which
  the session view reports (`trouble`) so the room page can ask the API what happened.

## State Management

All room state lives in `RoomService` via Yjs maps:

- `session` map: `round` (the round's id, a fresh one written by every Reset, New Round, kind
  pick and server-side `next` move; missing = round `""`), `result` (`{ round, votes }`, the
  frozen ballots of the last round the server closed; the round is revealed while
  `result.round === round`, see `revealedResult`), `storyName`, `hostId`, timer keys
  (`timerState`, `timerEndTime`, `timerRemainingOnPause`, `timerDuration`, `timerVisible`; a
  kind's `timer` reuses the first three, see below) and the kind keys of
  `shared/kind-room.ts`: `kind`
  (the picked kind, resolved; missing = the room never picked one and plays the default kind,
  point voting; picking point voting stores it like any kind), `stage` (the `next` stage or game
  scene being played, server-written), `script` (a game's `{ vars, steps }`, server-written;
  `parseScriptState`), `settings` (the round's settings),
  `kindRev` (the picked saved type's `rev`; New Round takes a newer version, never an older one)
  Rooms written by older clients may also hold `phase`, `labs`, `mode`, `check` and `itemUrl`
  (removed features); nothing reads them
- `names` map: `peerId → display name` (so departed voters stay labeled)
- `votes` map: `peerId → vote value` (the round being voted on; once it is closed, clients show
  `result.votes` instead, so a vote that lands after the close changes nothing)
- `history` array: past rounds, each written by `roundEntry` with `kindId`, `kindTitle`,
  `outcome`, `line` and `labels` (entries from before every round recorded these aren't migrated),
  plus an `id` the server gives it. Entries are never rewritten: a rename goes into the
  `historyStories` map (`key → story`, last writer wins) and a delete removes the entry by key, so
  two people editing one entry can't duplicate it. An entry's key (`historyKeys` in
  `services/room-logic.ts`) is its `id`, or for older entries `t<timestamp>` (`#2`… for repeats)

Yjs awareness tracks connected players with name + peerId. Players are one per peerId
(`roomPlayers`): two people who chose the same name are two rows, while one browser's tabs share
`pp-peer-id` and count once (observing if any tab observes), as the server counts them.

- The room's free timer (`startTimer` / `pauseTimer`, `TimerComponent`) writes and reads
  `timerEndTime` on the server's clock (`serverNow()`), like a kind's countdown.
- A kind's settings are locked (`settingsLocked`) once the round is revealed and while its
  countdown runs; Reveal is disabled (and the server ignores a close request) while required
  settings are missing.
- Confetti fires only for a reveal this client saw happen (`revealedLive`), not for a room that
  was already revealed when it loaded.

## The server closes every round, and a kind's timer

There is one way a round ends: the Durable Object closes it (`closeRound` in `party/server.ts`),
for every kind, point voting included. It records the round in `history`, writes the frozen
`result` for the round's id and so reveals it, or, for a kind with `next` rules, moves the room
on to the next stage (a new round id). It closes a round once, whichever way it is asked:

- Reveal: a `close` message carrying the kind and round id the client sees. The server ignores
  it for any other kind or round (a stale Reveal from a client that was offline, one racing a
  Reset), or a round already closed (two people pressing Reveal). Reveal shows the stage being
  played as it is: it never follows `next`. It needs the server, so the button is disabled until
  `canAskServer`; `revealVotes()` resolves once the round is revealed, and the revealer's
  clipboard gets the frozen average then.
- A kind with `closeWhen` (`"all-answered"` or `{ "all": "<value>" }`) closes on its own once the
  round's voters have answered as it says (`closesNow` in `shared/kind.ts`), and its `next`
  rules then pick the next stage from the same voters' ballots. The voters: everyone connected
  (non-observers), everyone with a ballot in the round (one who left still counts with it), and
  anyone who dropped out without answering less than `PRESENCE_GRACE_MS` (30 s) ago. This is
  checked only when a ballot changes or someone switches to observing, never because someone
  left, reloaded or joined, so a reload or a brief drop of someone who disagreed or hadn't
  answered can't close the round.
- A kind with a `timer` closes when its countdown runs out (its `next` rules apply too).
- A game's scene runs its `script` on those two closes (never on Reveal): roll, first matching
  rule, `set`s, then `goto` moves the room like a `next` stage, or the round is revealed.
  New Round restarts at the root with fresh variables; `maxSteps` bounds `goto`s per run.

Whoever of the voters hasn't answered counts as the kind's `defaultValue`, in the result and the
history (the `votes` map isn't rewritten). A Reset (or New Round) that crosses a close writes a
new round id, so the room ends in the new round, voting, whichever reaches the server first.

A client starts a kind's countdown (`startKindTimer`): it writes `timerState: "running"` and
`timerEndTime` on the server's clock as the client estimates it (from the server's `time`
messages); until then the ballot is locked (`ballotLocked`). The server arms its DO alarm for
that deadline and, when it fires, closes the round; if nobody is connected it records nothing
and clears the countdown. Reset, New Round and picking another kind clear it. A `timer` with
`autostart` is started by the server instead (on a move, and from `evaluate()` whenever the
round is open, none runs and someone is connected), so nobody presses Start.
The countdown isn't tamper-proof (clients are trusted to start it), and answers are hidden only
in the UI (`votes` syncs to every client); that's fine.

## Coding Conventions

- Angular standalone components with inline templates and styles
- Signals for reactive state (`signal()`, `computed()`)
- `@if` / `@for` control flow syntax (Angular 17+), not `*ngIf` / `*ngFor`
- Components set `changeDetection: ChangeDetectionStrategy.Eager` (added by the Angular 22
  migration to keep the pre-22 default; Angular 22 defaults to OnPush)
- Web Awesome elements are registered by side-effect imports: ones the landing page uses in
  `src/main.ts`, room-only ones in `src/app/room/web-awesome.ts` (loaded by the room routes),
  account/team ones in `src/app/shared/web-awesome-teams.ts` (loaded by those routes), so
  the initial bundle stays under its budget (550 kB warning, 560 kB error). The initial bundle is
  close to it (about 540 kB): keep new code in lazy routes, and keep `AuthService` out of `main`. Angular core lives in
  `main`, so a lazy route that uses a core API nothing else uses grows `main` too
  (`afterNextRender` + `viewChild`/`ElementRef` cost ~10 kB; the room page avoids them) (the route
  guards are dynamic imports for that reason, and so is `room/quick-kinds.ts`). `@defer` pulls
  ~8.5 kB of core runtime into `main`; don't use it. Don't import `room/web-awesome.ts` from a
  component (its real elements break unit tests); load it from the route, as the team page and
  the editor do. Most of the initial Web
  Awesome code is `<wa-icon>` (its built-in system icon set and animation styles), which `wa-button` and
  `wa-input` import too, so it can't be moved out of the initial bundle
- Icons are self-hosted: `scripts/copy-icons.mjs` (run by `build`, `start`, `dev`) copies every
  `<wa-icon name="…">` used under `src/` from `@fortawesome/fontawesome-free` (solid, or regular
  with `variant="regular"`) into `public/icons/fa/<variant>` (git-ignored), and `main.ts` calls `setIconPath("/icons/fa")`.
  An icon must have a static `name`, and a name that isn't in Font Awesome Free fails the build
- Web Awesome (`^3.x`) uses the short size values (`size="s"`, `"m"`, `"l"`); `small` / `medium` /
  `large` are deprecated and log a console warning
- Web Awesome's global CSS is listed file by file in `angular.json` (`styles`): the parts of
  `webawesome.css` (layers, native, utilities, default theme) minus `utilities/prose.css`, which
  the app doesn't use and whose nested `& * + …` selectors the critical-CSS inliner can't parse
  (build warning). When upgrading Web Awesome, check `dist/styles/utilities.css` for new files
- Biome (repo config): double quotes, `lineWidth: 100`; type-only imports use `import type`
- Inject dependencies with `inject()`, not constructor parameters: Biome's `useImportType` would
  turn a constructor-only DI import into `import type`, which Angular rejects (NG2003)
- Specs live next to the code (`*.spec.ts`); party tests run via `party/vitest.config.ts`, Worker
  API tests (`party/worker-tests/*.test.ts`) via `party/vitest.worker.config.ts`
- Run `pnpm run lint:fix` (Biome, from the repo root) before committing
