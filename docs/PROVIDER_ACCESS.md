# Provider Access Checklist and Scope Inventory

Status as of 2026-12-15 (plan v2: single student, local). Update this file whenever a gate changes. Mock mode passing is **not**
evidence that any provider granted access.

## Gate status

| #   | Prerequisite (SCHOLAR_AI_PLAN.md §3)                                | Status                                                                                                                                                                                                                                                                                                      | Owner action needed                                                                                                                  |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Google Cloud project, Tasks API enabled, OAuth consent + redirects  | **In progress (owner)** — OAuth client in `.env.local` (`npm run doctor`, 2026-12-15); Google accepts both redirect URIs for it (2026-12-15: both reach its sign-in page, an unregistered control URI gets `redirect_uri_mismatch`). Tasks API enablement and the test user are confirmed by the smoke test | Run the smoke test ([GOOGLE_SMOKE_TEST.md](GOOGLE_SMOKE_TEST.md))                                                                    |
| 2   | Canvas base URL and the owner's personal access token               | **Token set, not yet used** — `https://northallegheny.instructure.com`; the school allows personal tokens (owner, 2026-12-13); `npm run doctor` sees the token (2026-12-15); no request has been made to Canvas                                                                                             | Run the smoke test ([CANVAS_SMOKE_TEST.md](CANVAS_SMOKE_TEST.md))                                                                    |
| 3   | AI API credential, model ID, spend limits                           | **Not started.** The app is ready for one (Phase 4): Claude adapter, default model `claude-opus-5-5`, `AI_DAILY_LIMIT_USD` enforced. Without a key, live mode reports AI as unavailable (no mock fallback)                                                                                                  | Provision an Anthropic API key for the app (a Claude Code subscription is not one); choose the model and daily limit; recheck prices |
| 4   | Node.js LTS, PostgreSQL, locked package versions                    | **Done**                                                                                                                                                                                                                                                                                                    | — (see [STACK.md](STACK.md))                                                                                                         |
| 5   | Production URL, host, secret store, encrypted backups, worker model | **Cut** (plan v2: runs on the owner's machine only)                                                                                                                                                                                                                                                         | —                                                                                                                                    |

**Canvas availability:** _not established_ until the owner's smoke test reads their courses.

- **Institution host (provided by the owner, 2026-11-05):** `https://northallegheny.instructure.com`
  (set as `CANVAS_BASE_URL` — origin only).
- **Access method (plan v2):** the owner's personal access token, created in Canvas under
  Account → Settings → Approved integrations. No developer key or administrator is involved.
  The owner confirmed on 2026-12-13 that the school allows personal tokens. Without a token,
  manual assignment details are the fallback (already built).
- No request has been made to this host; the code path is exercised only against synthetic
  data and a fake Canvas server.

## Scope inventory

### Google — application sign-in (implemented, untested against a live Google project)

| Scope     | Why                                                  |
| --------- | ---------------------------------------------------- |
| `openid`  | Identity                                             |
| `email`   | Account email; matched against `AUTH_ALLOWED_EMAILS` |
| `profile` | Display name                                         |

Redirect URI: `{APP_URL}/api/auth/callback/google`. No Tasks scope is ever requested at sign-in.

### Google — Tasks integration (implemented in Phase 2; live gate pending)

| Scope                                            | When                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `openid`                                         | With the Tasks grant, to identify which Google account was connected (`sub`)       |
| `https://www.googleapis.com/auth/tasks.readonly` | On "Connect Google Tasks" (separate grant, `include_granted_scopes=false`)         |
| `https://www.googleapis.com/auth/tasks`          | **Not requested.** Only on explicit upgrade for approved task completion (Phase 6) |

Redirect URI: `{APP_URL}/api/v1/integrations/google/callback`. Offline access is required for
background sync. **Known constraint:** for External apps in Testing status, refresh tokens for
these scopes generally expire after ~7 days, so background sync would require reconnecting
weekly until the app is verified/published. Recheck Google's current rules before relying on
this.

### Canvas — personal access token (implemented in Phase 6; live check pending)

A personal token carries the owner's full Canvas permissions, so read-only is enforced by
Scholar AI's transport (`packages/integrations/src/canvas/read-only.ts`): any method other than
`GET`, any request body, any host other than `CANVAS_BASE_URL`, any endpoint outside this list,
and the parameters `_method`, `access_token` and `include[]=read_status` are refused before a
request is sent. Redirects are refused; pagination links are re-checked before the token is
attached; the origin's DNS answers are checked against private and metadata ranges.

| Endpoint (GET only)               | Used for                                                                |
| --------------------------------- | ----------------------------------------------------------------------- |
| `/api/v1/users/self`              | Verifying the token and identifying the owner's Canvas account          |
| `/api/v1/courses`                 | The owner's active student courses                                      |
| `/api/v1/courses/:id/assignments` | Assignments with effective dates; `include[]=submission` for own status |
| `/api/v1/courses/:id/pages`       | Course pages (course material), `include[]=body`                        |
| `/api/v1/calendar_events`         | Course calendar events in a −14/+180-day window (test dates)            |

The token is read from `.env.local` at request time. It is never stored in the database,
logged, shown in the UI, put in a URL, or sent to the AI provider (tests scan every table and
the logs for it). Disconnecting stops its use; only the owner can delete the token in Canvas.

## What mock mode is

`INTEGRATIONS_MODE=mock` serves synthetic fixtures from `packages/testing`. Every page shows a
"Mock mode" banner, mock integrations are stored with `mode = mock`, and the worker refuses to
serve fixtures to a live integration or in live mode. Production mode refuses mock mode.
