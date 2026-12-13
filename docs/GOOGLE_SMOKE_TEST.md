# Google Tasks Live Smoke Test (Phase 5 gate)

Run this on **your own computer** after finishing [`LOCAL_SETUP.md`](LOCAL_SETUP.md) section 3:
the consent screens need your browser and your Google account. `npm run doctor` must say
**Ready.** before you start. Nothing here is deployed anywhere.

Before you start, create a **disposable task list** in Google Tasks (e.g. "Scholar smoke
test") with: one task due tomorrow, one with no date, one completed task, and one task you will
delete during the test.

## 1. Checks (write down pass/fail for each)

| #   | Step                                                                             | Expected                                                                                                |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | Open http://localhost:3000 → **Continue with Google**                            | Google asks only for name, email, profile picture — **no Tasks access**                                 |
| 2   | Setup → **Connect Google Tasks (read-only)**                                     | Google's consent lists **"View your tasks"** only (no "create, edit, delete")                           |
| 3   | Approve                                                                          | Back on Setup with "Google Tasks connected (read-only)"; your lists appear within ~30 s                 |
| 4   | Select only the disposable list → **Save list selection**                        | "Imported"; dashboard shows its tasks, nothing from other lists                                         |
| 5   | Check the task due tomorrow                                                      | Dashboard shows tomorrow's date (no off-by-one)                                                         |
| 6   | In Settings change timezone (e.g. to `Asia/Tokyo`), reload dashboard             | The task's **due date text does not change**; only "today" may shift                                    |
| 7   | In Google Tasks, delete the throwaway task; press **Sync now**                   | It disappears from the dashboard                                                                        |
| 8   | In Google Tasks, confirm nothing was modified by Scholar AI                      | No task edited, completed, or created                                                                   |
| 9   | Settings → **Disconnect…** (tick "delete imported tasks") → Confirm              | Notice says access was revoked at Google (or tells you to remove it manually if Google did not confirm) |
| 10  | https://myaccount.google.com/connections                                         | Scholar AI's Tasks access is gone (sign-in access may remain)                                           |
| 11  | Connect Google Tasks again, then revoke it at the link above; press **Sync now** | Sync status shows **Reconnect required**; your tasks stay visible                                       |
| 12  | Press **Reconnect Google Tasks** and approve                                     | Sync works again                                                                                        |
| 13  | (If you have a second Google account) sign out and try to sign in with it        | Refused — by Google (not a test user) or by Scholar AI (not the allowed email)                          |

If step 3 shows "Google Tasks API is not enabled", enable it in Cloud Console and press Sync.
If sync later says Google rejected the stored permission (often ~7 days in Testing status),
press **Reconnect Google Tasks**.

## 2. Report

Send back: which steps passed/failed and any error codes shown in the UI. **Do not** paste
client secrets, tokens, or screenshots of `.env.local`.
