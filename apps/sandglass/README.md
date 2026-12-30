# Sandglass

_Clock in, see how much day you have to work with, and have your biweekly timesheet already filled in._

A personal attendance log: your hours in hand for the day with the week balance under it,
a lunch allowance, tags for time away, and a pay-period timesheet in decimal
hours ready to copy into the official log. Part of Desk Drawer
([the monorepo](../../README.md)): you sign in once, with your Desk Drawer
account, on `accounts.deskdrawer.work`, and are signed in to every Desk Drawer
app in that browser.

- Product spec: [docs/sandglass/concept.md](../../docs/sandglass/concept.md) (section 8 overrides anything earlier)
- Theme ("Forge"): [docs/sandglass/theming.md](../../docs/sandglass/theming.md)

## How it works

| Piece          | Where                                    | Notes                                                                         |
| -------------- | ---------------------------------------- | ----------------------------------------------------------------------------- |
| Domain core    | `src/shared/domain/`                     | Pure TypeScript, shared by Worker and browser; all time arithmetic lives here |
| API            | `src/worker/app.ts`, `routes/`           | Hono under `/api`; every query is scoped by the signed-in user's id           |
| Accounts       | `src/worker/app.ts`, `middleware.ts`     | `@workspace/accounts/app` over the `ACCOUNTS` service binding                 |
| Data           | `src/worker/db/schema.ts`, `migrations/` | Sandglass's own D1 database (`DB`)                                            |
| Day reads      | `src/worker/days.ts`                     | Loads a date range in fixed queries, fills empty dates, maps rows to domain   |
| Dates, push    | `@workspace/dates`, `@workspace/push`    | Shared with Tidemark (04:00 rollover, IANA zones; VAPID + aes128gcm)          |
| Reminders      | `src/worker/cron/reminders.ts`           | Cron every minute                                                             |
| Client         | `src/client/`                            | React 19, React Router, TanStack Query, Web Awesome 3, Archivo Variable       |
| Service worker | `src/client/sw/sw.ts` → `/sw.js`         | Standalone script, no imports                                                 |

Rules the domain enforces (tests in `test/unit/domain-*.test.ts`):

- A work day is the local date of its first clock-in; the day rolls over at 04:00 in the punch's IANA zone. Durations come from instants, so DST never adds or removes an hour.
- Credited = segments + allowance-covered absence (+ override credit). Remaining, overtime, lost (per tag), shortfall (once closed) and balance derive from it.
- Lunch: 30 minutes, Mon–Thu, one continuous use; it covers absence and is never a bonus.
- A segment open at rollover or longer than 14 h needs review and counts only up to the moment the countdown hit zero.
- PTO and sick credit the day's target; holidays have target 0. Override credit is never exported: those days are blank on the timesheet.
- Pay periods derive from kind, anchor and payday offset (default: 14 days from Mon 23 Nov 2026, paid end + 4 days).

## Features and where they live

| Feature                      | Worker                                         | Shared (pure, unit-tested)                                  | Client                                                         |
| ---------------------------- | ---------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------- |
| Now: countdown and punches   | `routes/now.ts` (`/now`, `/punch`)             | `shared/now/` (hero model, optimistic queue, timeline)      | `pages/NowPage.tsx`, `features/now/` (outbox, tag sheet)       |
| Timesheet, history, day edit | `routes/days.ts`, `routes/timesheet.ts`        | `shared/export/` (sheet, copy hours, TSV/CSV)               | `pages/{Timesheet,History,Day}Page.tsx`, `features/timesheet/` |
| Stats and tags               | `routes/stats.ts`, `routes/tags.ts`            | `shared/stats/` (ranges, aggregates, chart geometry, icons) | `pages/{Stats,Tags}Page.tsx`, `features/stats/`                |
| Settings, onboarding, data   | `routes/settings.ts`, `data/export.ts`         | `shared/settings/`                                          | `pages/{Settings,Welcome}Page.tsx`, `features/settings/`       |
| Reminders and Web Push       | `cron/reminders.ts`, `push/`, `routes/push.ts` | `shared/reminders/planner.ts`                               | `features/settings/push.ts`, `sw/sw.ts`                        |

Punches are idempotent (a client id per punch, `punch_log`) and undoable for
30 seconds; the browser queues them in a localStorage outbox while offline
and replays them with the same id. Every write to day data (`/punch`, `/now`,
`/days`) recomputes the user's next reminder through the
`refreshRemindersAfterWrite` middleware.

Times are typed, not picked: every time field is `components/TimeField.tsx`,
a text field that reads "930", "9.30", "5:15p" or "1745" (`shared/time-entry.ts`),
selects its value on focus, and steps 5 minutes with ↑/↓ or its −5/+5
buttons. On the timesheet the In and Out cells open that stretch of work with
the cursor in its start or end, and Enter saves. The Break cell opens the
break; work touching a break moves with it when its times change. When the day
stops at a break never clocked back in from, Out opens that break instead and
asks when you came back and when you left (`workedUntil`), in one save.

The home page, the timesheet and the day view edit a day through the same
dialogs (`features/timesheet/DayEditors.tsx`). What you enter replaces whatever
it overlaps: the rest of the day is shortened, split or removed around it
(`shared/domain/edit.ts`), and the dialog lists those changes before you save.
Deleting a break counts its time as work when work touches it on both sides, or
goes on working if the break is still running. On a day in progress, time away
can start in the past and still be running, and a running break can be ended in
the past.

A forgotten clock-out is never closed silently: the day needs review
(`/now` lists it, with one-tap answers). If the user clocks in on a later day
first, the open segment is closed at the moment the countdown hit zero and
flagged `segments.needs_review` until the user confirms or changes the end.

Deep links: `/now?do=clock_in|lunch|step_out|back|done` (manifest shortcuts,
notification buttons, iOS Shortcuts) run once, if the current state allows.

Conventions:

- **Arithmetic** only through `src/shared/domain` (import from the barrel). The browser recomputes live with `liveTotals(dto, settings, now)` from `src/client/lib/live.ts` and `useClock()`.
- **Reads** of days go through `loadDays` / `loadDay` / `toWorkDayDto` / `ensureWorkDay` in `src/worker/days.ts`; settings through `userContext(c)` (`src/worker/context.ts`).
- **Routes**: every handler is behind `requireUser` and scopes every query by `c.var.user.id`. Bodies are validated with the zod schemas in `src/shared/schemas/` via `parseBody` / `parseValue`.
- **Client data** goes through TanStack Query hooks in `src/client/features/<feature>/queries.ts`, using the keys in `src/client/lib/queries.ts`; after any write that changes day data call `invalidateDayData(qc)`.
- **UI** is Web Awesome on the Forge tokens: `--wa-*` and `--sg-*` only, no hex in feature CSS, classes prefixed `sg-<feature>-`. Icons go in `scripts/icons/<feature>.json`, then `pnpm run icons`.
- **Migrations** are additive and numbered (`pnpm db:generate` after changing `src/worker/db/schema.ts`).

## Local development

From the repo root run `pnpm install`, then:

```bash
cd apps/sandglass
cp .dev.vars.example .dev.vars        # fill in the values it describes
node scripts/generate-vapid-jwk.mjs   # paste as VAPID_PRIVATE_JWK in .dev.vars
pnpm db:migrate:local                 # Sandglass's DB
pnpm dev                              # http://localhost:5175
```

`pnpm dev` runs a fake accounts service beside the app: **Sign in** opens a
plain form at `/api/auth/dev-login` that signs in by email alone, with no
email sent. To use the real login pages instead, run the accounts Worker
(`pnpm --filter accounts dev`, port 5176) and start Sandglass with
`pnpm dev:suite`; `ACCOUNTS_URL` in `.dev.vars` points at it.

```bash
pnpm test        # domain unit tests + API tests in workerd with local D1
pnpm run e2e     # Playwright end-to-end tests against the real dev server
pnpm run typecheck
```

## Deploying

CI deploys `main` (see the root README); until Sandglass's database exists
its deploy job is skipped with a notice. One-time setup:

- Create the database: `pnpm exec wrangler d1 create sandglass`, and replace
  the all-zero `database_id` in `wrangler.jsonc` with the id it prints.
- The `accounts` Worker is deployed first: the `ACCOUNTS` service binding
  (entrypoint `AccountsService`) must resolve.
- The custom domain `sandglass.deskdrawer.work` is declared under
  `routes`; the CI token needs **Zone → DNS → Edit** for it.
- The generated secret `VAPID_PRIVATE_JWK` is created by CI on first deploy
  (`scripts/ensure-secrets.ts` at the repo root).
- After the cutover, delete the secrets Sandglass no longer uses (CI never
  removes secrets): `pnpm exec wrangler secret delete BETTER_AUTH_SECRET`,
  then the same for `RESEND_API_KEY` and `TURNSTILE_SECRET_KEY` if set.

**Rotating `VAPID_PRIVATE_JWK`** invalidates every push subscription; devices
re-subscribe when the user turns reminders on again.

## Configuration

| Name                | Where              | Purpose                                 |
| ------------------- | ------------------ | --------------------------------------- |
| `VAPID_PRIVATE_JWK` | secret (generated) | Web Push signing key (P-256 JWK)        |
| `APP_ORIGIN`        | var                | Sandglass's public origin               |
| `ACCOUNTS_URL`      | var                | The login origin (accounts Worker)      |
| `ACCOUNTS`          | service binding    | The accounts Worker's `AccountsService` |

Sign-in email, Turnstile, the auth rate limit and `ALLOWED_EMAIL_DOMAINS` are
the accounts Worker's configuration now (`apps/accounts`).

Icons are [Font Awesome Free](https://fontawesome.com/license/free) (CC BY 4.0),
self-hosted under `public/icons/fa`.
