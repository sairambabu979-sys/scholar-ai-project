# Scholar AI — Phased Implementation Plan and Gate Tracker

Source of truth: [`SCHOLAR_AI_PLAN.md`](../SCHOLAR_AI_PLAN.md).

**Scope change (2026-12-12):** the owner replaced the multi-user v1 plan with a single-student,
local scope (plan v2). Phases 1–4 below were built against v1 and stay as the base; the old
Phases 5–7 (study system, Google Task completion, production readiness) are superseded by the
new Phases 5–8. Gate tables for Phases 1–4 are kept as the historical record. This file maps the blueprint's milestones M0–M6 onto build phases and
records which completion gates have actually passed. A gate is marked passed only with
evidence (a test, a command, or a recorded live check). A mocked check never counts as a
live provider check.

Legend: `[x]` done and verified · `[ ]` not done · `[~]` partially done (see note) ·
`BLOCKED` waiting on an external prerequisite.

---

## Phase overview

| Phase | Plan                | Outcome                                                                                           | Owner prerequisites                                                   |
| ----- | ------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1     | v1 M0 + first slice | Workspace, DB, auth skeleton, mock Google Tasks adapter, durable worker, fixture-backed dashboard | None (mock mode)                                                      |
| 2     | v1 M1               | Read-only Google Tasks OAuth, encrypted tokens, live sync, reconnect                              | Google Cloud project, OAuth client, consent screen, test user         |
| 3     | v1 M2               | Canvas context (institution OAuth), matching, manual fallback                                     | Superseded for Canvas access by Phase 6                               |
| 4     | v1 M3               | Immutable proposals, approvals, budgets, validated AI artifacts                                   | Anthropic API key for live AI                                         |
| **5** | v2 §10              | Google Tasks sign-in and sync verified on the owner's real account, single-owner configuration    | Owner's Google OAuth client (testing mode); owner runs the smoke test |
| 6     | v2 §10              | Canvas read with the owner's personal access token (GET-only), Canvas OAuth removed               | Owner's Canvas token in `.env.local` (if the school allows tokens)    |
| 7     | v2 §10              | Per-course modes (off / outline only / drafts on) and assignment help                             | None beyond Phase 4 (mock AI until a key is added)                    |
| 8     | v2 §10              | Test prep: test detection, cited study pack, flashcards, practice quiz, bounded schedule          | Same as Phase 7                                                       |

**Deployment rule:** Scholar AI runs on the owner's machine only (plan v2). Nothing is deployed,
merged, or pushed to `main` by Claude.

---

## Phase 1 — M0 + first vertical slice (signed-in user → fixture Tasks → persisted dashboard)

Why the slice is in Phase 1: the blueprint's build instructions (§12, step 3) require the
smallest vertical slice before real OAuth. M0's "mock adapters" and "auth skeleton" are only
meaningfully verified by driving data through them end to end.

### Scope

- [x] npm workspace (`apps/web`, `apps/worker`, `packages/*`), pinned versions, lockfile
- [x] `.env.example` with empty secrets; startup validation that fails production on mock
      mode, missing/weak secrets, unsafe defaults, or premature write enabling
- [x] Local PostgreSQL via `infra/compose.yml`; Prisma migrations; idempotent synthetic seed
- [x] Auth skeleton (Better Auth): mock-mode demo sign-in (verified by e2e)
- [~] Google identity sign-in wired for live mode with OpenID scopes only — **not yet exercised
  against a real Google project** (needs owner's OAuth client; Phase 2 smoke test)
- [x] Owner-scoped data access; composite ownership foreign keys
- [x] Mock Google Tasks adapter, clearly labelled, with pagination, completed/hidden/deleted
      items, and failure injection
- [x] Durable PostgreSQL job queue (dedupe keys, `FOR UPDATE SKIP LOCKED`, leases,
      fencing, bounded retry with jitter, lease recovery)
- [x] Worker: job runner, scheduler (15-minute default with jitter), heartbeat, graceful stop
- [x] Sync: staged per-list commits, cursor advanced only after commit, full-scan-only
      disappearance, tombstones, `last_attempt_at` vs `last_success_at`
- [x] Web: onboarding (timezone, connect mock Tasks, select lists), dashboard (overdue, today,
      upcoming, no date, completed), sync status and stale warnings, settings, disconnect
- [x] API v1 subset with `{data, requestId}` envelope, origin-based CSRF check, rate limits
- [x] Health endpoint (DB + worker heartbeat, no user data)
- [x] Provider access checklist with Canvas availability explicitly recorded
- [x] CI workflow (format, lint, type-check, unit, integration, e2e, build) — green on PR #1
      head `c1c031d` (Actions run 41936011925) after fixing a job-wide `NODE_ENV` that broke
      `next build`

### M0 completion gate

| Gate                                    | Status | Evidence                                                                               |
| --------------------------------------- | ------ | -------------------------------------------------------------------------------------- |
| App and worker start from README        | [x]    | README sequence run against `infra/compose.yml` Postgres; e2e suite starts both itself |
| Health checks pass                      | [x]    | `GET /api/health` → `{status:"ok"}` with fresh worker heartbeat (e2e `health.spec.ts`) |
| Unknown secrets absent from source      | [x]    | `.env.example` secrets empty; `.env*` ignored; config tests                            |
| Canvas availability explicitly recorded | [x]    | [`PROVIDER_ACCESS.md`](PROVIDER_ACCESS.md): **not established**                        |

### Acceptance cases exercised in Phase 1 (fixture level only)

| ID  | Coverage now                                                                               | Still required later                           |
| --- | ------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| A01 | Unauthenticated API → 401; cross-user task/integration/job IDs → 404 (integration + e2e)   | Every nested resource added in later phases    |
| A04 | Date-only due date shows Nov 5 for New York and Tokyo (unit + integration)                 | Live Google account check (Phase 2)            |
| A05 | Pagination, completed/hidden/deleted, repeat sync no duplicates (integration, mock)        | Live account (Phase 2)                         |
| A06 | Mid-pagination failure: no partial commit, cursor kept, nothing deleted (integration)      | —                                              |
| A20 | Lease recovery, bounded retry, fencing (integration)                                       | Provider 429/5xx with live client (Phase 2)    |
| A26 | Disconnect stops sync before the next provider call; queued jobs cancelled (integration)   | Token erasure + revocation reporting (Phase 2) |
| A14 | Prompt-injection task note stored and rendered as inert text; no jobs/writes (integ + e2e) | Model-facing injection fixtures (Phase 4)      |
| A28 | Phone-width layout without horizontal scroll; keyboard focus visible (e2e, partial)        | Full accessibility review (Phase 7)            |
| A30 | Log redaction unit tests                                                                   | Full log/export inspection (Phase 7)           |

Not in scope for Phase 1: real Google OAuth for Tasks, token envelopes, Canvas, AI, approvals,
study, external writes, export/delete, deployment.

### Phase 1 verification log (2026-11-04, local container, PostgreSQL 16)

| Check                                                          | Result                                             |
| -------------------------------------------------------------- | -------------------------------------------------- |
| `npm run lint` / `npm run type-check` / `npm run format:check` | pass                                               |
| `npm test` (unit)                                              | 42 passed                                          |
| `npm run test:integration`                                     | 31 passed (local Postgres and compose Postgres)    |
| `npm run test:e2e` (Chromium desktop + Pixel 7 emulation)      | 13 passed                                          |
| `npm run build`                                                | pass                                               |
| `next start` with the mock `.env.local` (NODE_ENV=production)  | refuses to start, lists 7 config issues (intended) |
| README quick start against `infra/compose.yml`                 | migrate, seed, dev, worker, `/api/health` = ok     |

Known gaps carried forward: Google sign-in untested live; in-memory API rate limiter is
per-process; CSP has no script nonce yet; Better Auth returns the session token in the sign-in
JSON body (library default; cookie remains HttpOnly).

---

## Phase 2 — M1: secure read-only Google Tasks

Built on branch `claude/phase-2-google-tasks` (stacked on Phase 1). Everything below is verified
against a labelled **fake Google** (`packages/testing/src/fake-google.ts`) through the
production code paths; the live-account gate is still open.

- [x] Google OAuth authorization-code flow for Tasks: `openid` + `tasks.readonly` only, separate
      grant from sign-in (`include_granted_scopes=false`), no write scope requested
- [x] Single-use, 10-minute OAuth state bound to user + session + provider + app origin +
      redirect URI; only its hash is stored; atomic consume (replays fail); PKCE S256 with the
      verifier sealed at rest
- [x] Envelope encryption (`packages/security/src/envelope.ts`): per-record AES-256-GCM data key
      wrapped by a root key with a key ID; AAD binds tokens to integration + user;
      `TOKEN_ENCRYPTION_PREVIOUS_KEYS` + `reseal` for rotation
- [x] Existing refresh token preserved when Google omits one; refresh serialized per connection
      with a row lock (concurrent workers → exactly one refresh); rotated refresh tokens persisted
- [x] Live `LiveGoogleTasksClient` on the Phase 1 interface: fixed host, no redirects, bearer
      token, `updatedMin` overlap window via the existing sync policy
- [x] Error classification: 429/5xx/network → retryable (honours `Retry-After`); 401 → one
      refresh then auth failure; `invalid_grant` → credentials erased + `needs_reconnect`;
      Tasks API disabled → explicit, non-retried `google_tasks_api_disabled`
- [x] Disconnect erases tokens in the same transaction as disabling sync, then attempts
      revocation and records `revoked` / `failed` / `no_credentials` truthfully (UI says so)
- [x] Testing-mode refresh-token expiry (≈7 days) explained in the connect UI and handled as
      `invalid_grant` → reconnect prompt
- [x] Live and mock never mix: connecting a real account retires mock connections and their
      synthetic data; the worker refuses mock-in-live and live-in-mock
- [~] **Live smoke test on the owner's Google account:** partly done 2026-12-29 (Phase 5 gate)

### M1 completion gate

| Gate                                                      | Status | Evidence                                                                                                  |
| --------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------- |
| Real-account smoke test imports expected tasks, no writes | [~]    | Live import with a read-only grant, 2026-12-29; the open steps are listed under Phase 5                   |
| Date-only due dates unchanged across timezones            | [x]    | Unit + integration + e2e on fixtures (A04); live 2026-12-29: 16 due dates identical in New York and Tokyo |
| Two-user isolation                                        | [x]    | Integration `isolation.test.ts`, e2e `journey.spec.ts`; OAuth states reject other users                   |

### Acceptance cases added in Phase 2 (fake Google)

| ID  | Coverage now                                                                                   |
| --- | ---------------------------------------------------------------------------------------------- |
| A02 | Missing, forged, replayed, expired, cross-session, cross-user, cross-origin states rejected    |
| A03 | Only `tasks.readonly` is requested/stored; no non-GET Tasks call exists (write grant: Phase 6) |
| A07 | 6 concurrent refreshers → 1 refresh; rotated refresh token persisted; `invalid_grant` terminal |
| A20 | Live client: 429 with `Retry-After`, 5xx and network errors retryable                          |
| A26 | Disconnect erases credentials immediately, cancels jobs, reports revocation truthfully         |

### Phase 2 verification log (2026-11-05, local container, PostgreSQL 16)

| Check                                             | Result                                                         |
| ------------------------------------------------- | -------------------------------------------------------------- |
| `npm run lint` / `type-check` / `format:check`    | pass                                                           |
| `npm test` (unit)                                 | 65 passed                                                      |
| `npm run test:integration`                        | 50 passed                                                      |
| `npm run test:e2e` (mock mode)                    | 13 passed                                                      |
| Web boot in live mode with dummy credentials      | starts; callback → sign-in when anonymous; demo login disabled |
| Live connect UI / consent round trip in a browser | **not tested** (requires a real Google sign-in)                |

## Phase 3 — M2: Canvas context and manual fallback

Built on branch `claude/phase-3-canvas` (stacked on Phase 2). Verified against synthetic Canvas
data (`packages/testing/src/canvas-fixtures.ts`) and a labelled **fake Canvas** HTTP server
(`fake-canvas.ts`). **Canvas availability is still not established** — no institution developer
key exists — so the live gate is open and the shipped mode for a real deployment today is
**manual mode**.

- [x] Configured-host Canvas OAuth (`canvas-connection.ts`): shared single-use OAuth state, PKCE,
      read-only `url:GET|…` scopes only (config refuses others), tokens sealed with
      provider-bound AAD, serialized refresh, honest revocation (`DELETE /login/oauth2/token`)
- [x] URL policy (`packages/security`): https-only bare origins with DNS hostnames; connect-time
      DNS validation refusing loopback/private/link-local/metadata/CGNAT/ULA/multicast/NAT64/
      6to4/Teredo/IPv4-mapped answers (any bad answer refuses the connection — rebinding
      defence); no redirects; every `Link` pagination URL re-checked against the approved origin
      before the token is attached
- [x] Courses, assignments, the student's own submission state (no scores, no class data),
      student-effective dates; descriptions converted to restricted plain text (scripts,
      frames, forms and images removed; only https links kept); `include[]=read_status` refused
- [x] Missing records become `available = false`, never deleted (may be access loss); course
      404 mid-sync is treated as access loss; staged per-course commits
- [x] Task ↔ assignment matching: exact approved-host URL, or ranked suggestions with reasons
      (course code is a boost, never sufficient; conflicting numbers rule a candidate out);
      nothing links without a click that also carries the reviewed task version (409 if stale)
- [x] Manual assignment details (versioned, https sources displayed never fetched, due-date
      override) and the "Canvas connection unavailable" state in live mode without a key
- [x] Effective deadline precedence with provenance and visible disagreements on the
      dashboard and task page
- [x] Canvas scope inventory recorded in `PROVIDER_ACCESS.md`
- [x] **Live Canvas validation:** done 2026-12-29 with the owner's personal token instead of a
      developer key (Phase 6 gate)

### M2 completion gate

| Gate                                            | Status | Evidence                                                                                                   |
| ----------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| Official-shape fixtures pass                    | [x]    | `canvas-sync`, `canvas-live`, `linking` integration tests; `canvas.spec.ts` e2e                            |
| Live allowed account validates dates/access     | [x]    | 2026-12-29, personal token: of the due dates teachers also typed into titles, 48 of 48 match to the minute |
| No Canvas write calls exist                     | [x]    | Client has only GET listing methods; tests assert every API call is `GET`                                  |
| If OAuth is blocked, manual mode ships labelled | [x]    | Live mode without a key shows "Canvas connection unavailable" + manual details                             |

### Acceptance cases added in Phase 3

| ID  | Coverage now                                                                                       |
| --- | -------------------------------------------------------------------------------------------------- |
| A08 | No Canvas: honest unavailable state; manual details usable and versioned (integration + e2e)       |
| A09 | Canvas override vs Google date: Canvas wins with provenance, disagreement shown (all three levels) |
| A10 | Ambiguous titles → several reasoned suggestions; no automatic link (unit + integration + e2e)      |
| A15 | Script/iframe/javascript:/tracking image stripped; internal addresses refused (unit + integration) |
| A16 | Foreign `Link` next URL and forged continuations refused before any token is sent (unit + integ.)  |

### Phase 3 verification log (2026-11-05, local container, PostgreSQL 16)

| Check                                          | Result                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `npm run lint` / `type-check` / `format:check` | pass                                                                                                  |
| `npm test` (unit)                              | 92 passed                                                                                             |
| `npm run test:integration`                     | 69 passed                                                                                             |
| `npm run test:e2e` (mock mode)                 | 18 passed in 2 consecutive runs; 1 earlier run hit a dev-server reload loop in setup (not reproduced) |
| `npm run build`                                | pass                                                                                                  |
| Live-mode "Canvas unavailable" page in browser | **not tested** (needs a real Google sign-in in live mode)                                             |

## Phase 4 — M3: approval engine and assistance artifacts

Built on branch `claude/phase-4-approvals` (stacked on Phase 3). Everything below is verified
in mock mode against a labelled **mock AI provider** (`packages/testing/src/mock-ai.ts`, never
calls a model) and a **scripted provider** that tests use to return invalid JSON, invented
citations, false submission claims, refusals, provider errors and timeouts. The Claude adapter
is tested only against a fake `fetch`. **No real model call has been made**: there is no
Anthropic API key for this app yet, so the live AI gate is open.

- [x] New migration `phase4_approvals`: `assistance_policies`, `source_snapshots`, `proposals`,
      `proposal_sources`, `approvals`, `executions`, `artifacts`, `ai_usage`, `idempotency_keys`,
      all owner-bound through composite `(user_id, id)` foreign keys
- [x] Immutable proposal revisions: the server builds the payload (action, parameters, source
      snapshot ids + content hashes, policy and constraint, provider/model/prompt version, output
      bound, cost ceiling, effects) and hashes it canonically; a new request for the same task and
      action is the next revision of its lineage and invalidates the open one
- [x] State machine (`packages/domain/src/approvals.ts`) with conditional, row-locked updates;
      15-minute approval window to start execution; 24-hour decision window; expiry sweep in the
      worker
- [x] One decision-and-enqueue route: `Idempotency-Key` required (same key + body replays the
      stored outcome; different body → 409), `expectedHash` must match, approval + execution
      (unique per proposal and per execution key) + budget reservation + job in one transaction
- [x] Atomic budget reservations under a transaction-scoped advisory lock: deployment limit
      (`AI_DAILY_LIMIT_USD`) and the student's own limit over a rolling 24 hours; unused
      reservations released, actual usage settled; a lost response is charged at its ceiling
- [x] Worker execution rechecks ownership, payload integrity, approval expiry and single use,
      data-use consent, source drift, policy, AI configuration (mock never serves live and
      vice versa) and the reservation before any call; `model_call_started_at` prevents a second
      paid call after a crash (`unknown_outcome` instead); cooperative cancellation
- [x] `packages/ai`: provider interface, Claude adapter (SDK `@anthropic-ai/sdk` 1.8.0, structured
      JSON output via `output_config.format`, explicit effort, bounded `max_tokens`, timeout, SDK
      retries off, API origin pinned so an ambient `ANTHROPIC_BASE_URL` cannot redirect the key,
      no tools, no server-side model fallback), versioned prompts with all untrusted content in a
      JSON data document, pricing table and cost ceilings
- [x] Local output validation: strict schema and lengths, expected kind, citations only to
      provided sources with excerpts that actually appear in them, no claims of submitting,
      approving or completing anything; at most one repair, checked against what is left of the
      reservation; otherwise a safe failure and no artifact
- [x] Academic-use rules: unknown / permitted / limited / prohibited per task, with an optional
      instructor-policy excerpt; open or upcoming quizzes allow only analogous study help whatever
      the mode; changing the policy invalidates open proposals _(replaced by course modes in
      Phase 7)_
- [x] Deterministic assignment brief (requirements, rubric, due info with provenance, missing
      inputs, uncertainty, freshness) built without any model call
- [x] Versioned artifacts shown as escaped text, student edits as new versions (no AI), review
      status, Markdown export as an attachment with a sanitized filename
- [x] AI data-use consent (versioned notice) and a per-student spend limit in Settings; the task
      page shows exactly what will be sent, the rule applied, the cost ceiling and the effects
      before the Approve button
- [x] **Live AI generation:** 2026-12-29, one outline approved by the owner, with the owner's key,
      model (`claude-sonnet-5-6`) and $2.00 limit

### M3 completion gate

| Gate                                                   | Status | Evidence                                                                                                       |
| ------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------- |
| Invalid approvals cause no generation or side effects  | [x]    | `approvals.test.ts`: wrong hash, unknown/deferred actions, consent missing → no job, no call                   |
| Expired approvals cause none                           | [x]    | Decision after 24 h → 410; execution after 15 min → `expired`, reservation released, no call                   |
| Cross-user approvals cause none                        | [x]    | Other student gets 404 on view/decide/cancel/policy/create; no rows created (integ. + e2e)                     |
| Stale approvals cause none                             | [x]    | Source or policy change before/after approval → invalidated, no call (A11)                                     |
| Tampered approvals cause none                          | [x]    | Payload altered in the DB after approval → `payload_integrity`, no call                                        |
| Replayed approvals cause none                          | [x]    | Same key replays; 6 concurrent approvals → 1; concurrent workers + re-delivery → 1 model call                  |
| Prompt-injection fixtures grant no authority           | [x]    | A14 test: injected note stays in the data document; "approved/completed" output rejected                       |
| A real model produces a validated artifact (live gate) | [x]    | 2026-12-29: 1 call, no repair, 2 citations verified, saved as v1 (not simulated), $0.0133 of a $0.0669 ceiling |

### Acceptance cases added in Phase 4

| ID  | Coverage now                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------ |
| A11 | Assignment, task-note or policy change after approval invalidates execution (integration)              |
| A12 | Double approve, concurrent approvals, concurrent workers, HTTP replay, changed body (integ. + e2e)     |
| A13 | Rejected, expired (both windows), cancelled before and during execution: no call, audited (integ.)     |
| A14 | Injection note only inside the untrusted data document; model claims of approval rejected (unit+integ) |
| A17 | Draft approved → artifact saved, Google task unchanged, Canvas untouched (integration + e2e, partial)  |
| A21 | Concurrent approvals against a small limit → one reservation; student's own limit enforced (integ.)    |
| A22 | Invalid JSON repaired once; invented citations, misquotes, false submission claims, refusals rejected  |
| A25 | Prohibited → analogous explanation only; open quiz overrides "permitted" (replaced in Phase 7)         |

### Phase 4 verification log (2026-12-01, local container, PostgreSQL 16)

| Check                                          | Result                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| `npm run lint` / `type-check` / `format:check` | pass                                                                     |
| `npm test` (unit)                              | 108 passed                                                               |
| `npm run test:integration`                     | 104 passed, no `pg` overlapping-query warnings                           |
| `npm run test:e2e` (mock mode)                 | 21 passed in 2 consecutive full runs                                     |
| `npm run build`                                | pass                                                                     |
| Real Claude API call                           | **not run** — no API key; the adapter is verified against a fake `fetch` |

Known gaps carried forward: the cost ceiling relies on the pricing table in
`packages/ai/src/pricing.ts` (copied 2026-11-03; recheck before live use); the daily window is a
rolling 24 hours, not the student's calendar day; artifacts are shown as plain escaped text
rather than rendered Markdown; deleting imported tasks on disconnect also deletes their saved
AI results (the confirmation now says so).

## Phase 5 — Google Tasks sign-in and sync (real account)

Built on branch `claude/phase-5-google-real` (stacked on the plan v2 PR). The Google sign-in,
Tasks OAuth, encrypted tokens, sync and reconnect come from Phase 2 unchanged; this phase makes
them single-owner and local and gives the owner what they need to run the real-account check.

- [x] Live mode requires `AUTH_ALLOWED_EMAILS` with exactly one valid email; only that address
      can create the account **or start a session** (Better Auth user and session hooks), so
      removing it also blocks the next sign-in
- [x] Web server bound to `127.0.0.1` (`npm run dev`, `npm start`, e2e); verified: loopback
      answers, the machine's network address refuses the connection
- [x] Local production build allowed on loopback only (http `APP_URL` and the local database
      credential are accepted only for localhost/127.0.0.0/8/::1); secure cookies follow https;
      verified by starting `next start` with a live config
- [x] `npm run doctor`: configuration, mode, redirect URIs to register, masked owner email,
      database reachability, pending migrations, AI status — never prints secret values
- [x] `docs/LOCAL_SETUP.md` (install, mock mode, Google Cloud steps, `.env.local`, weekly
      reconnect) and an updated `docs/GOOGLE_SMOKE_TEST.md` (adds revoke → reconnect and the
      second-account check)
- [x] Reconnect message explains the testing-mode expiry
- [~] **Owner smoke test on the real account:** steps 1–4, 6 and 12 pass (2026-12-29); 5, 7–11
  and 13 are open (`docs/GOOGLE_SMOKE_TEST.md`)

### Phase 5 gate

| Gate                                                 | Status | Evidence                                                                                                                                   |
| ---------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Only the owner's email can sign in (S01)             | [~]    | Config + predicate unit tests; hooks wired; full flow is smoke step 13                                                                     |
| Real account imports tasks without writes            | [~]    | Live 2026-12-29: the chosen lists import, and the grant is `tasks.readonly`, so Google itself refuses writes. Open: steps 5, 7, 8          |
| Date-only due dates unchanged across timezones (S02) | [x]    | e2e A04; live 2026-12-29: 16 due dates identical in New York and Tokyo (step 6)                                                            |
| Revoked grant → "Reconnect required" (S05)           | [~]    | Phase 2 integration tests; live 2026-12-29: an expired grant (`invalid_grant`) was reconnected (step 12). Open: revoking by hand (step 11) |

### Phase 5 verification log (2026-12-12, local container, PostgreSQL 16)

| Check                                          | Result                                 |
| ---------------------------------------------- | -------------------------------------- |
| `npm run lint` / `type-check` / `format:check` | pass                                   |
| `npm test` (unit)                              | 118 passed (+10)                       |
| `npm run test:integration`                     | 104 passed                             |
| `npm run test:e2e` (mock mode, loopback bind)  | 21 passed                              |
| `npm run build` + `next start` (live config)   | starts; `/api/health` ok on 127.0.0.1  |
| `npm run doctor` (mock template)               | Ready.                                 |
| Real Google sign-in                            | **not run** — needs the owner's client |

## Phase 6 — Canvas personal-token read

Built on branch `claude/phase-6-canvas-token` (stacked on Phase 5). Verified against synthetic
Canvas data and the fake Canvas HTTP API, now authenticated with a personal token. **No request
has been made to the school's Canvas** — that needs the owner's token.

- [x] GET-only transport (`packages/integrations/src/canvas/read-only.ts`): any method other
      than GET, any body, other hosts, plain http, URL credentials, endpoints outside a
      5-entry allowlist, and `_method` / `access_token` / `include[]=read_status` are refused
      before network I/O; `LiveCanvasClient` cannot be built without it
- [x] Token client: `CANVAS_BASE_URL` + `CANVAS_ACCESS_TOKEN` from `.env.local`; the token is
      read at request time, sent only as a bearer header to that origin (guarded fetch, DNS
      checks, no redirects), never stored, logged, shown or put in a URL; a 401 is final
      (`canvas_token_rejected` → "Canvas rejected your token")
- [x] Connect verifies the token with `GET /api/v1/users/self`, records the owner's Canvas
      account, retires synthetic Canvas data, queues the first sync; disconnect stops use and
      says the token must be deleted in Canvas (`token_kept_by_owner`)
- [x] Sync adds course pages (restricted plain text, published and unlocked only; Pages tool off
      → no pages) and calendar events for −14/+180 days in batches of 10 courses; both mark
      missing records unavailable after a complete scan (migration `phase6_canvas_token`)
- [x] Canvas OAuth removed: developer-key config, OAuth routes and callback, token envelopes for
      Canvas, refresh/revoke code, OAuth fake endpoints and tests
- [x] `npm run doctor` reports Canvas without printing the token; setup guide section 4;
      `PROVIDER_ACCESS.md` endpoint inventory
- [x] e2e harness fix (root cause found): consecutive `next dev` starts reusing the on-disk
      Turbopack dev cache put the browser in an endless reload loop (reproduced: alternate
      runs looped; with `turbopackFileSystemCacheForDev: false` three consecutive runs passed).
      The flag is in `next.config.ts`, so it also protects the owner's `npm run dev` restarts.
      Playwright no longer reuses stray servers and shuts the dev server down gracefully.
- [~] **Owner smoke test with their Canvas token** (school allows personal tokens, owner confirmed
  2026-12-13): steps 1–7 pass (2026-12-29); 8–10 are open
  ([`CANVAS_SMOKE_TEST.md`](CANVAS_SMOKE_TEST.md))

### Phase 6 gate

| Gate                                                   | Status | Evidence                                                                                 |
| ------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------- |
| Non-GET never leaves the process (S06)                 | [x]    | `canvas-read-only.test.ts`; fake records only GETs across a full sync                    |
| Foreign host / redirect refused before the token (S07) | [x]    | Unit + `canvas-live` integration tests                                                   |
| Token in no log, row or URL (S08)                      | [x]    | `canvas-live`: every table and all log lines scanned for the token                       |
| Rejected token is honest; Tasks keep working (S09)     | [x]    | Connect → `token_rejected`; mid-sync → needs reconnect after one request                 |
| Reads the owner's real courses                         | [x]    | 2026-12-29: 14 courses, 124 assignments, 18 course pages, 98 calendar events; `GET` only |

### Phase 6 verification log (2026-12-12, local container, PostgreSQL 16)

| Check                                          | Result                                      |
| ---------------------------------------------- | ------------------------------------------- |
| `npm run lint` / `type-check` / `format:check` | pass                                        |
| `npm test` (unit)                              | 124 passed                                  |
| `npm run test:integration`                     | 106 passed                                  |
| `npm run test:e2e` (mock mode)                 | 21 passed in 2 consecutive full runs        |
| Real Canvas                                    | **not contacted** — needs the owner's token |

## Phase 7 — Course modes and assignment help

Built on branch `claude/phase-7-course-modes` (stacked on Phase 6). Verified with the labelled
mock AI provider and synthetic Canvas data. **No real model has been called.**

- [x] `course_ai_modes` (off / outline only / drafts on, default outline only) and a "No course"
      mode in preferences, replacing per-task policies (migration `phase7_course_modes`). The
      migration carries old data over conservatively: a course with any linked task marked
      "prohibited" becomes **off**, and "No course" becomes **off** if an unlinked task was;
      "permitted" is never raised to **drafts on**. Checked by hand on a scratch database seeded
      with all four old modes (results in the log below).
- [x] Actions: outline, source list (new), feedback on my draft, and draft (drafts on only).
      "Explain the concepts" is no longer offered (owner decision 2); old records stay readable.
- [x] The open-quiz rule overrides every mode, including drafts on: only a source list, never
      answers (S17)
- [x] Course material: published course pages of the linked course, ranked by keywords shared
      with the task and assignment, taken **whole** within a budget (3 pages / 16 KB; 8 pages /
      32 KB for a source list); relevant pages left out are named in the brief. Pages are
      untrusted data like everything else (S14).
- [x] Enforcement: at creation; when approving; and in the worker right before the model call,
      against the **live** mode (a mode change that skipped invalidation is still caught: S11).
      Changing a mode invalidates that course's open requests (or unlinked tasks' requests for
      "No course"). Proposals from before course modes can never run (`payload_version_retired`).
- [x] API: `PUT /courses/:id/mode`, `GET /courses` includes each mode, `PATCH /me/preferences`
      accepts `noCourseMode`, `GET /me` returns it; `PUT /tasks/:id/assistance-policy` removed
- [x] UI: the task page shows the course mode with a selector, which actions the mode allows
      (and why the others are not), the course material that would be sent, and the mode on
      every approval screen; Settings has a "Course AI modes" section
- [x] Prompt version `scholar.assist.v2` (mode wording, course pages, source-list task); the
      mock provider cites course pages first for source lists
- [x] e2e harness: two hydration races fixed at the root. The sign-in helper changed the
      account select before React hydrated, and hydration reset it, so "Bob" was once saved as
      the first demo account (confirmed: both stored sessions mapped to the same user). It now
      waits for hydration and checks `/api/v1/me`. Mode changes in the new spec retry the choice
      until "Save" is enabled (a run hung for the full 90 s test timeout on a disabled button).
- [ ] **Owner: set each real course's mode** after connecting Canvas. Scholar AI cannot see a
      course's AI policy; "drafts on" is the owner's statement that the course allows it.

### Phase 7 gate

| Gate                                                                | Status | Evidence                                                                                               |
| ------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| Phase 4 approval tests pass with modes                              | [x]    | `approvals.test.ts`: all A11–A22 cases rewritten for modes, 43 tests                                   |
| "off" and "outline only" refuse drafts at creation (S10)            | [x]    | Integration (`course modes` block) + e2e (UI disables, API refuses)                                    |
| …and at execution (S11)                                             | [x]    | Integration: mode changed behind the service's back → worker invalidates, no model call                |
| A mode change invalidates open requests                             | [x]    | Integration (course and "No course") + e2e (Settings → request "No longer valid")                      |
| Open quiz with drafts on → source list only (S17)                   | [x]    | Unit (every mode) + integration; live 2026-12-29: an open New Quizzes quiz offers only the source list |
| Course page saying "submit now" stays data (S14)                    | [x]    | Integration: text only inside SOURCES, no script tags, submission claim rejected                       |
| Migration keeps "prohibited" as off and never upgrades to drafts on | [x]    | Manual check on a scratch database (log below)                                                         |

### Phase 7 verification log (2026-12-12, local container, PostgreSQL 16)

| Check                                          | Result                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| `npm run lint` / `type-check` / `format:check` | pass                                                                                  |
| `npm test` (unit)                              | 135 passed                                                                            |
| `npm run test:integration`                     | 114 passed, no `pg` overlapping-query warnings                                        |
| `npm run test:e2e` (mock mode)                 | 21 passed in 3 consecutive full runs after the race fixes                             |
| `npm run build`                                | pass (fails only if `NODE_ENV=development` is exported in the shell; see setup guide) |
| Data migration on seeded Phase 6 data          | prohibited → course off; permitted, unknown → default outline only; No course → off   |
| Real Claude API call                           | **not run** — no API key                                                              |

## Phase 8 — Test prep

Built on branch `claude/phase-8-test-prep` (stacked on Phase 7). Verified with the labelled mock
AI provider and synthetic Canvas/Tasks data. **No real model has been called.**

- [x] Test candidates: Canvas quiz assignments, Canvas calendar events and Google tasks whose
      title has the word test, exam, quiz or midterm (word match, not substring). Suggestions
      create nothing; the owner confirms the title, course, date (exact time, date only, or
      unknown) and topics. Migration `phase8_test_prep` (tables `tests`, `study_plans`,
      `study_items`, `study_sessions`, `study_attempts`; proposals now point at a task **or** a
      test, enforced by a CHECK constraint)
- [x] Material selection from the test's course: course pages (keyword-ranked suggestions,
      pre-checked) and assignment descriptions, plus pasted notes; at most 12 sources, sent
      whole or refused as too large
- [x] `study.generate` behind the same approval engine, budgets and checks: the approval shows
      the test, the material and the cost ceiling; the worker re-checks the material and the
      test details before the call. Course modes do not apply (owner decision 1); the prompt
      forbids claiming to know or answer the real test
- [x] Output validation: every explanation cites provided material with an excerpt that appears
      in it; generated examples kept apart; multiple-choice answers must be one of the choices;
      no claims of submitting or completing anything; one repair at most
- [x] Deterministic schedule (`packages/domain/src/study-schedule.ts`): weekly availability in the
      owner's timezone, converted per date (DST gap → later, overlap → earlier); no block ends
      after the test (date-only tests: nothing on the test day); unknown date → unscheduled; no
      availability or no time before the test → said, with the reason; sessions spread with the
      practice quiz last. "Recompute schedule" re-runs it without AI
- [x] Practice quiz: multiple choice marked by the app, free response marked by the owner after
      seeing the model answer; attempts stay in the local database; missed topics shown
- [x] UI: Test prep page (suggestions, confirmed tests, manual add), test page (details,
      material, approval cards), study pack page (schedule, concepts with citations,
      flashcards, practice quiz); weekly availability in Settings
- [ ] **Owner: set weekly availability and confirm real tests** after connecting Canvas/Tasks

### Phase 8 gate

| Gate                                                     | Status | Evidence                                                                             |
| -------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------ |
| Pack explanations cite selected material, verified (S18) | [x]    | Integration: every citation is an approved snapshot; unit: misquotes rejected        |
| No study block on or after the test (S20)                | [x]    | Unit (DST week + 300-case property check over 5 timezones) + integration + e2e (API) |
| Unknown date → unscheduled; no availability → surfaced   | [x]    | Unit + integration (unknown → unscheduled → no time → scheduled after setting both)  |
| DST change handled (S19)                                 | [x]    | Unit: New York spring-forward week keeps 18:00 local; gap and overlap conversions    |
| Changes after approval invalidate the run (S11)          | [x]    | Integration: page edit → `sources_changed`; topic edit → `test_changed`; no call     |
| Invalid pack repaired once or rejected (S16)             | [x]    | Integration: wrong MC answer repaired; twice → failed, nothing saved                 |
| Course page "submit now" stays data (S14)                | [x]    | Integration: text only in SOURCES; submission claim rejected                         |
| Practice answers local; other owners locked out (A01)    | [x]    | Integration + e2e                                                                    |

### Phase 8 verification log (2026-12-12, local container, PostgreSQL 16)

| Check                                          | Result                                         |
| ---------------------------------------------- | ---------------------------------------------- |
| `npm run lint` / `type-check` / `format:check` | pass                                           |
| `npm test` (unit)                              | 148 passed                                     |
| `npm run test:integration`                     | 125 passed, no `pg` overlapping-query warnings |
| `npm run test:e2e` (mock mode)                 | 23 passed in 3 consecutive full runs           |
| `npm run build`                                | pass                                           |
| Real Claude API call                           | **not run** — no API key                       |

Known limits: exact test times typed in the browser use the computer's timezone (fixed later in
`claude/post-v2-polish` to use the owner's saved profile timezone); the schedule targets 2
sessions per topic plus a final practice quiz, at most 30; study packs are shown as plain text,
not rendered Markdown (fixed in `claude/post-v2-followups`); deleting imported Canvas data also
deletes tests linked to its courses and their study packs.

## Follow-ups after plan v2 (2026-12-15)

Built on branch `claude/post-v2-followups`: the code-side gaps left by Phases 1–8, and the owner
setup steps that need no Google sign-in.

- [x] **CSP script nonce** (Phase 1 gap): `apps/web/src/proxy.ts` sets a per-request policy —
      `script-src 'self' 'nonce-…' 'strict-dynamic'` (`'unsafe-eval'` in development only),
      `default-src 'self'`, images and fonts from the app only, `object-src 'none'`,
      `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`. Every page was already
      dynamically rendered, which nonces need. Styles keep `'unsafe-inline'`: React `style`
      attributes cannot carry a nonce.
- [x] **Rendered Markdown** (Phase 4 and 8 limits): artifacts and concept explanations are
      formatted by `apps/web/src/components/markdown.ts` (headings, paragraphs, nested lists,
      quotes, code, rules, bold, italic) into React elements only, so all text stays escaped.
      HTML stays visible text, images are never loaded, links show text and address and are
      not clickable; nesting depth and inline patterns are bounded (unit tests). Downloads are
      unchanged Markdown files.
- [x] **AI prices rechecked** against the live pricing page: every model in
      `packages/ai/src/pricing.ts` is unchanged (Opus 5.5: $4 / $20 per million input / output
      tokens). Recheck again when the API key is added.
- [x] **Budget wording:** the request form said "spend left today" for what is a rolling 24-hour
      window; it now says "rolling 24 hours". The window itself is unchanged: plan v2 §5
      specifies it (the Phase 4 note that called it a gap predates plan v2).
- [x] **Docs:** README status (personal Canvas token instead of the removed developer-key flow;
      course modes instead of per-task rules; new safety rules), `PROVIDER_ACCESS.md` gates 1–2,
      plan §5 (artifact formatting) and §14 item 5 (school allows personal tokens, owner
      confirmed 2026-12-13), `LOCAL_SETUP.md` steps after pulling changes.
- [x] **Owner setup done locally:** `main` fast-forwarded to `dd35e53` (PR #12); Docker started;
      `20261213220000_timezone_no_utc_default` applied with `migrate deploy` (never resets);
      Prisma client regenerated (a stale client still wrote `"UTC"` for new users);
      `npm run doctor` → Ready (live mode, Google configured, Canvas token set, no AI key).
- [x] **Google redirect URIs registered:** for the owner's OAuth client, Google's authorization
      endpoint sends both `…/api/auth/callback/google` and
      `…/api/v1/integrations/google/callback` to its sign-in page, while an unregistered control
      URI goes to its `redirect_uri_mismatch` error page.
- [x] **e2e isolation** (root cause found): with a live `.env.local`, the e2e servers filled
      every unset variable from it, so `AUTH_ALLOWED_EMAILS` refused the demo sign-in (403) and
      the owner's Google client and Canvas token reached the test servers. `playwright.config.ts`
      now blanks the owner's settings, as in CI, where no `.env.local` exists.
- [ ] **Owner:** Google smoke test, Canvas smoke test, course modes, weekly availability, real
      tests — unchanged; each needs the owner's sign-in.

### Follow-up verification log (2026-12-15, macOS, Docker PostgreSQL 16)

| Check                                          | Result                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm run lint` / `type-check` / `format:check` | pass                                                                                                                  |
| `npm test` (unit)                              | 161 passed (+4 Markdown)                                                                                              |
| `npm run test:integration`                     | 127 passed (after regenerating the Prisma client)                                                                     |
| `npm run test:e2e` (mock mode, local Chrome)   | 27 passed, including the new CSP spec                                                                                 |
| `npm run build`                                | pass; every route dynamic (`ƒ`), including `/_not-found`                                                              |
| `next start` with the live config, Chrome      | `/sign-in` hydrates; 12 of 12 scripts carry the nonce; no `'unsafe-eval'`; no CSP violations; 404 page has the policy |
| Real Google, Canvas or Claude call             | **not run** — owner sign-in, owner token use, and API key                                                             |

---

## Change log

| Date       | Change                                                                                                                                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-04 | Plan created; Phase 1 implemented (mock mode).                                                                                                                                                                                                                                                     |
| 2026-11-05 | Phase 1 CI green. Phase 2 (M1) implemented and verified against a fake Google; live smoke test blocked on owner setup.                                                                                                                                                                             |
| 2026-11-05 | Phase 2 CI green. Phase 3 (M2) implemented against synthetic + fake Canvas; live Canvas blocked on institution developer key.                                                                                                                                                                      |
| 2026-12-01 | Phase 4 (M3) implemented: approval engine, budgets, validated mock-AI artifacts; live AI blocked on an API key.                                                                                                                                                                                    |
| 2026-12-12 | Plan v2 (single owner). Phases 5–6 implemented. Phase 7: course modes and source lists; mock AI only.                                                                                                                                                                                              |
| 2026-12-12 | Phase 8: test prep — confirmed tests, cited study packs, practice quiz, deterministic schedule; mock AI only.                                                                                                                                                                                      |
| 2026-12-13 | All phases merged; CI green on `main` (8506fd9). Canvas smoke checklist added. Owner smoke tests (Google, Canvas) still open.                                                                                                                                                                      |
| 2026-12-13 | PR #12: new users start with the browser's timezone (migration drops the `"UTC"` default); deterministic timezone list.                                                                                                                                                                            |
| 2026-12-15 | Follow-ups: CSP script nonce, rendered Markdown, AI price recheck, e2e isolation from a live `.env.local`, docs; owner setup checked locally (redirect URIs registered).                                                                                                                           |
| 2026-12-29 | Live checks on the owner's accounts: Google sync, Canvas read, first real AI result. Fixed from real data: New Quizzes not recognised, pages too wide on a phone.                                                                                                                                  |
| 2026-12-29 | Polish (`claude/post-v2-polish`): profile timezone for exact test times, expanded A28 checks across Phase 7–8 pages, non-breaking `npm audit fix`, Claude 5.6 pricing added.                                                                                                                       |
| 2027-01-01 | Visual redesign: full-screen front page at `/` for signed-out visitors; every page opens with the same sky, floating class pages, two-style headline and glass menu. Sidebar, WebGL background and dark mode removed; on the dashboard, Task sync moves beside the tasks. No change to data or AI. |
| 2027-01-01 | Site renamed from Scholar AI to DoMyDamnHW in everything the student sees; repository, packages, database and prompts keep the old name. Fixed a browser error when switching pages.                                                                                                               |
| 2027-01-01 | Timezone removed at the owner's request: the setting, the setup step, the notice and the labels. Dates and times follow the computer's clock; `users.timezone` stays in the database, unused.                                                                                                      |

## Polish on branch `claude/post-v2-polish` (2026-12-29)

Stacked on `claude/post-v2-followups` (merged in PR #13): the remaining code-side gaps, then live
checks on the owner's accounts and fixes for the two problems they showed.

- [x] **Profile timezone for exact test times** (Phase 8 limit): `packages/domain/src/study-schedule.ts`
      adds `instantToTimeZoneInput` and `timeZoneInputToInstant` (using the same DST rules as
      `zonedTimeToInstant`); `apps/web/src/components/study.tsx` (`ConfirmTestForm`, `EditTestForm`)
      and `/study` / `/study/tests/[id]` now label and convert `<input type="datetime-local">`
      values in the student's saved Scholar AI timezone instead of the browser's local timezone
      (unit + cross-timezone e2e tests).
- [x] **Expanded A28 phone-width & accessibility checks:** `apps/web/src/app/globals.css` wraps
      long links and badges (`overflow-wrap: anywhere`) and prevents grid items from expanding
      past their track (`min-width: 0`). `tests/e2e/responsive.spec.ts` (running after `study` in
      `playwright.config.ts`) checks zero horizontal overflow, `<main id="main">`, single `<h1>`,
      labelled visible controls, and visible keyboard focus across `/dashboard`, `/onboarding`,
      `/settings`, `/study`, `/tasks/[id]`, `/study/tests/[id]`, and `/study/plans/[id]`.
- [x] **Non-breaking `npm audit fix`:** updated `package-lock.json` (`cross-spawn`, `domutils`,
      `vite`); 0 critical advisories remain, and the remaining 11 `prisma` / `@typescript-eslint`
      CLI/dev advisories are recorded in [`STACK.md`](STACK.md).
- [x] **Live AI pricing & local configuration:** added `claude-sonnet-5-6` ($2 / $10 per MTok) and
      `claude-opus-5-6` ($4 / $20 per MTok) to `packages/ai/src/pricing.ts` after checking
      Anthropic's live pricing and `/v1/models` on 2026-12-29; owner configured
      `ANTHROPIC_API_KEY`, `AI_MODEL=claude-sonnet-5-6`, and `AI_DAILY_LIMIT_USD=2.00` in
      `.env.local` (`npm run doctor` → Ready).
- [x] **First real AI result** (M3 live gate): one outline, approved by the owner, on
      `claude-sonnet-5-6`. 1 call, no repair, 7.4 s, 1,488 input / 1,027 output tokens, $0.0133 of
      a $0.0669 ceiling; 2 citations verified; the Google task unchanged.
- [x] **New Quizzes** (found on live data): Canvas sends them as `external_tool` assignments and
      marks them only with `is_quiz_lti_assignment`, which the sync ignored. The owner's courses
      use no other kind, so 0 of 124 assignments counted as quizzes: the open-quiz rule never applied and
      Test prep never suggested them. Now 34 are recognised and the 12 open ones are limited to
      source lists. Suggestions leave out Canvas quizzes that are submitted, closed, or undated
      without a test-like title (teachers also use them for attendance and practice).
- [x] **Phone width with real names** (A28, found on live data): items in a `.row` could not shrink
      below a select's longest option, so the task page was 904 px too wide. One CSS rule covers
      every row, and the A28 check now uses long option names because the fixtures are too short.
- [~] **Live smoke tests:** Google steps 1–4, 6, 8–12 and Canvas steps 1–10 pass.
  Google step 12 was verified by disconnecting, completing the read-only consent flow and
  reconnecting successfully. Canvas step 9 was verified with a temporary invalid-token restart:
  the app reported "Canvas rejected your token", the real token was restored, and doctor returned
  Ready. Canvas step 10 was verified with the app's disconnect flow. Canvas step 8 and Google step
  8 are verified by scope, not account-side UI mutation: Canvas transport enforces allowlisted
  `GET` requests and Google Tasks uses `tasks.readonly`; neither implementation has a write request.
- [ ] **Owner:** Google steps 5, 7 and 13; each course's AI mode. The weekly study availability
      is set to Monday-Friday 17:00-21:00 and Saturday 15:00-20:00 in America/New_York.

### Verification log (2026-12-29, macOS, Docker PostgreSQL 16)

| Check                                                          | Result                                                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint` / `type-check` / Prettier on all modified files | pass                                                                                                                         |
| `npm test` (unit)                                              | 162 passed (+1 timezone input round-trip / DST / validation test)                                                            |
| `npm run test:integration`                                     | 129 passed (+2: New Quizzes, suggestion filter); both fail on the old code                                                   |
| `npm run test:e2e` (mock mode, local Chrome)                   | 28 passed (+1 cross-timezone test-time spec, expanded A28 specs with long names)                                             |
| `npm run build`                                                | pass                                                                                                                         |
| Live app on the owner's accounts                               | Google and Canvas syncs succeed; 1 paid AI call, approved by the owner ($0.0133); 5 pages fit a 390 px screen with real data |
