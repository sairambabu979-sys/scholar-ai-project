# Provider Access Checklist and Scope Inventory

Status as of 2026-12-29 (plan v2: single student, local). Update this file whenever a gate changes. Mock mode passing is **not**
evidence that any provider granted access.

## Gate status

| #   | Prerequisite (SCHOLAR_AI_PLAN.md §3)                                | Status                                                                                                                                                                                                                                                                                                                                                                                            | Owner action needed                                                                                                                                    |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Google Cloud project, Tasks API enabled, OAuth consent + redirects  | **Working (owner's account, 2026-12-29)** — sign-in asks for identity only; the separate Tasks grant is `openid` + `tasks.readonly`; the chosen lists import and sync. Live smoke tests verified the reconnect/disconnect flow and read-only scope. Google steps 5, 7 and 13 remain owner confirmation items                                                                                      | Reconnect about once a week while the Google app is in Testing; complete remaining Google confirmations ([GOOGLE_SMOKE_TEST.md](GOOGLE_SMOKE_TEST.md)) |
| 2   | Canvas base URL and the owner's personal access token               | **Working (2026-12-29)** — the personal token read 14 courses and 124 assignments, `GET` only. Of the due dates teachers also typed into titles, 48 of 48 match to the minute. An invalid-token smoke test returned "Canvas rejected your token" and the real token was restored; the app disconnect flow was also verified. The transport hard-refuses every non-GET and non-allowlisted request | Complete the remaining owner confirmation in ([CANVAS_SMOKE_TEST.md](CANVAS_SMOKE_TEST.md)); replace the token when it expires                         |
| 3   | AI API credential, model ID, spend limits                           | **Working (2026-12-29)** — `claude-sonnet-5-6` with a $2.00 limit per rolling 24 hours (owner's choice); prices rechecked. One approved outline: 1 call, no repair, 1,488 input / 1,027 output tokens, $0.0133 against a $0.0669 ceiling, 2 verified citations                                                                                                                                    | Recheck prices in `packages/ai/src/pricing.ts` when changing the model                                                                                 |
| 4   | Node.js LTS, PostgreSQL, locked package versions                    | **Done**                                                                                                                                                                                                                                                                                                                                                                                          | — (see [STACK.md](STACK.md))                                                                                                                           |
| 5   | Production URL, host, secret store, encrypted backups, worker model | **Cut** (plan v2: runs on the owner's machine only)                                                                                                                                                                                                                                                                                                                                               | —                                                                                                                                                      |

**Canvas availability:** established 2026-12-29 (the owner's personal token, read-only).

- **Institution host (provided by the owner, 2026-11-05):** `https://northallegheny.instructure.com`
  (set as `CANVAS_BASE_URL` — origin only).
- **Access method (plan v2):** the owner's personal access token, created in Canvas under
  Account → Settings → Approved integrations. No developer key or administrator is involved.
  The owner confirmed on 2026-12-13 that the school allows personal tokens. Without a token,
  manual assignment details are the fallback (already built).
- Automated tests never contact this host: they use synthetic data and a fake Canvas server.

## Scope inventory

### Google — application sign-in (verified on the owner's account, 2026-12-29)

| Scope     | Why                                                  |
| --------- | ---------------------------------------------------- |
| `openid`  | Identity                                             |
| `email`   | Account email; matched against `AUTH_ALLOWED_EMAILS` |
| `profile` | Display name                                         |

Redirect URI: `{APP_URL}/api/auth/callback/google`. No Tasks scope is ever requested at sign-in.

### Google — Tasks integration (implemented in Phase 2; live sync verified 2026-12-29)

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

### Canvas — personal access token (implemented in Phase 6; live read verified 2026-12-29)

A personal token carries the owner's full Canvas permissions, so read-only is enforced by
DoMyDamnHW's transport (`packages/integrations/src/canvas/read-only.ts`): any method other than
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
