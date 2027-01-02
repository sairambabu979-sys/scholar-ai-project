# DoMyDamnHW

A personal, approval-first study assistant for one student, running on their own computer.
It reads Google Tasks and Canvas (read-only), helps with assignments only after the student
approves each request, and builds test-prep study packs. It never writes to Canvas or Google
Tasks.

The site was called Scholar AI until January 2027. The repository, packages, database, plan and the
prompts sent to the AI keep that name.

**Set it up:** [`docs/LOCAL_SETUP.md`](docs/LOCAL_SETUP.md) — then run `npm run doctor`.

**Source of truth:** [`SCHOLAR_AI_PLAN.md`](SCHOLAR_AI_PLAN.md).
**Progress and gates:** [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md).

## Current status

**Phase 1 (mock mode)** — demo sign-in → timezone → connect the _mock_ Google Tasks adapter →
choose lists → background worker imports tasks → dashboard (overdue / today / next 7 days /
later / no date / completed) with sync freshness, manual sync and disconnect. Durable Postgres
job queue and worker. Strict configuration validation.

**Phase 2 (live Google Tasks, read-only)** — tested against a fake Google, and sign-in, sync and
reconnect work on a real account (2026-12-29). With `INTEGRATIONS_MODE=live`, students sign in
with Google (identity scopes only) and separately connect Google Tasks with the read-only
scope. Tokens are stored with envelope encryption, refreshed with one refresh per connection,
and erased + revoked on disconnect. To run it yourself, follow
[`docs/GOOGLE_SMOKE_TEST.md`](docs/GOOGLE_SMOKE_TEST.md).

**Phase 3 (Canvas context, read-only)** — implemented and tested against synthetic data and a
fake Canvas server. Link a task to its Canvas assignment (exact URL or a suggestion you
confirm), see the description as safe plain text, your own submission state, and the
effective deadline with its source. Canvas is read with your personal token (Phase 6); without
one, you add assignment details by hand.

**Phase 4 (approval-first AI assistance)** — tested with a labelled mock AI provider, plus one
approved request to a real model (`claude-sonnet-5-6`, 2026-12-29). On a task page you prepare a
request (what it may be is set by the course's mode, Phase 7) and see exactly what would be
sent, the rule applied, the cost ceiling and the effects before you approve. Approval is
single-use and expires; the worker re-checks everything before calling the model, validates the
output against your sources, and saves a versioned result — formatted from its Markdown, never
as HTML — that you can edit, mark reviewed, or download as Markdown. Nothing is ever submitted to
Canvas.

**Phase 5 (your real Google Tasks)** — single-owner sign-in (only the address in
`AUTH_ALLOWED_EMAILS` can sign in), the web server bound to your machine, `npm run doctor`, and a
setup guide. The checks still to do on the real account (disconnect, revoke, second account) are
in [`docs/GOOGLE_SMOKE_TEST.md`](docs/GOOGLE_SMOKE_TEST.md).

**Phase 6 (Canvas with your personal token)** — reads your courses, assignments, course pages
and calendar with a token you keep in `.env.local`. Only read (`GET`) requests can leave the
app; the token is never stored, logged or shared. Tested against a fake Canvas, and it reads a
real one (2026-12-29); setup is in [`docs/LOCAL_SETUP.md`](docs/LOCAL_SETUP.md) section 4.

**Phase 7 (course modes and assignment help)** — each course has a mode you set: **outline
only** (default: outlines, source lists from your course pages, feedback on your own draft),
**drafts on** (also full drafts, shown only to you) or **off**. Tasks without a course use a
"No course" mode. An open quiz or test only ever gets a source list. Every request still shows
exactly what will be sent — including which course pages — and waits for your approval; with
the mock provider no model is called.

**Phase 8 (test prep)** — DoMyDamnHW suggests upcoming tests from Canvas quizzes and calendar
events and from Google tasks; you confirm the test and its date (or say you don't know it),
pick the course pages and notes to study from, and approve a study pack: concept explanations
that cite your material, flashcards and a practice quiz. The study schedule is computed from
your weekly availability, handles daylight-saving changes, and never reaches the test. Practice
answers stay on your computer.

**Design** — every page opens on a daylight sky with its name in large type, what is true right now
("4 overdue."), and floating class pages that get marked up as the mouse moves over them. Signed
out, `/` is a full screen of it. There is one bright look and no dark mode. Fonts and artwork are
served by the app itself. To change the artwork, replace `pages-plain.webp` and `pages-marked.webp`
in `apps/web/src/components/sky/` with another pair that lines up exactly.

All four capabilities of plan v2 are built. What remains is yours: the last smoke-test steps,
each course's AI mode, and your weekly study availability. See
[`docs/PROVIDER_ACCESS.md`](docs/PROVIDER_ACCESS.md) for the external prerequisites.

## Quick start (local, mock mode)

Prerequisites: Node.js 22 LTS, Docker (or a local PostgreSQL 16 with a `scholar` role and the
`scholar` + `scholar_test` databases).

```bash
npm ci
cp .env.example .env.local
docker compose -f infra/compose.yml up -d db
npm run db:migrate
npm run db:seed:demo
npm run dev
```

In a second terminal:

```bash
npm run worker:dev
```

Open <http://localhost:3000>, choose a demo student, and enter the demo password. In mock mode
the password is `DEMO_PASSWORD` from `.env.local`, or `scholar-demo-local` when that is empty.
The demo accounts and all coursework are synthetic (`.example` domains).

Health check: `curl http://localhost:3000/api/health` returns `{"status":"ok", ...}` once the
worker heartbeat is fresh.

## Scripts

| Command                                                        | What it does                                                                |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `npm run dev` / `npm run worker:dev`                           | Web app (port 3000) / worker, with reload                                   |
| `npm run db:migrate`                                           | Create/apply migrations in development                                      |
| `npm run db:migrate:deploy`                                    | Apply committed migrations (CI/production release job)                      |
| `npm run db:seed:demo`                                         | Idempotent synthetic demo users (mock mode only)                            |
| `npm run lint` · `npm run type-check` · `npm run format:check` | Static checks                                                               |
| `npm test`                                                     | Unit tests                                                                  |
| `npm run test:integration`                                     | PostgreSQL integration tests (uses `TEST_DATABASE_URL`)                     |
| `npm run test:e2e`                                             | Playwright journeys: starts its own web (port 3100) + worker on the test DB |
| `npm run build`                                                | Production build of the web app                                             |

Tests refuse any database whose name does not end in `_test`, never contact a provider, and
never run against your development data. Stop any `next dev` server for `apps/web` before
`npm run test:e2e` (it starts its own). If your Playwright browsers differ from the pinned
version, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` or run `npx playwright install chromium`.

## Layout

```text
apps/web/                 Next.js App Router UI + /api/v1 routes + Better Auth
apps/worker/              Job runner, scheduler, Google Tasks sync handler
packages/config/          Environment loading and validation
packages/db/              Prisma schema, migrations, queue, owner-scoped repositories, seed
packages/domain/          Pure logic: date-only handling, dashboard buckets, sync policy
packages/integrations/    Provider interfaces, response schemas, error classification
packages/security/        Redaction, safe logging, token envelope encryption
packages/services/        Google connection lifecycle + token refresh (web and worker)
packages/testing/         Synthetic fixtures, mock Google Tasks client, fake Google endpoints, test clock
tests/                    unit / integration / e2e suites
infra/                    Local PostgreSQL compose definition
docs/                     Plan tracker, provider access, stack versions
```

## Safety rules enforced in this phase

- The user ID always comes from the server session; other users' IDs behave as missing (404).
  Child rows use composite `(user_id, id)` foreign keys so cross-user links are impossible.
- Cookie-authenticated mutations require a same-origin `Origin` (or `Sec-Fetch-Site`) and JSON
  bodies; there are no mutating GET routes. Per-user rate limits apply.
- Task notes and titles are untrusted content: bounded, stored as text, rendered escaped.
- AI results and study explanations are formatted from a small Markdown subset as escaped text:
  HTML in them stays visible text, images are never loaded and links are not clickable.
- Every page carries a Content-Security-Policy with a fresh script nonce per request.
- Logs are structured and redacted (tokens, keys, DB passwords, OAuth codes; academic content
  omitted by default).
- Sign-in requests only OpenID scopes; the Google Tasks grant is separate and read-only.
- Integration tokens are sealed (AES-256-GCM envelope, key ID, AAD bound to the owner), never
  returned by any API, refreshed under a per-connection lock, and erased on disconnect.
- Nothing is deployed publicly without the owner's approval.
