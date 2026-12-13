# Canvas Personal-Token Smoke Test (Phase 6 gate)

Run this on **your own computer** after [`LOCAL_SETUP.md`](LOCAL_SETUP.md) sections 3 and 4:
you are signed in with Google, and `.env.local` has `CANVAS_BASE_URL` and
`CANVAS_ACCESS_TOKEN`. `npm run doctor` must say **Ready.** and must not print the token.
Nothing here is deployed anywhere, and Scholar AI only sends `GET` requests to Canvas.

Before you start, write down two or three of your Canvas courses and one assignment from each,
with its due date as Canvas shows it, so you can compare.

## 1. Checks (write down pass/fail for each)

| #   | Step                                                                                          | Expected                                                                                                |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | `npm run doctor`                                                                              | "Canvas: personal token set for https://…" with your school's origin; the token is never printed        |
| 2   | Settings → **Connect Canvas (read-only)**                                                     | Canvas card shows "read-only courses, assignments, pages and calendar"; no "Canvas rejected your token" |
| 3   | Wait about a minute, reload Settings                                                          | "N courses imported" on the Canvas card; **Course AI modes** lists them, each at "Outline only"         |
| 4   | In the same browser, open http://localhost:3000/api/v1/courses                                | JSON with your courses (names and codes match Canvas)                                                   |
| 5   | Open http://localhost:3000/api/v1/assignments                                                 | JSON with your assignments; the ones you wrote down are there with the same due dates                   |
| 6   | Open a Google task that matches an assignment → **Canvas assignment** section                 | A likely match is suggested, or the picker lists your assignments; confirm one and see its details      |
| 7   | Open **Test prep**                                                                            | Canvas quizzes or exam calendar events appear as suggestions (if your courses have any)                 |
| 8   | In Canvas, check your submissions, discussions, inbox and calendar                            | Nothing was submitted, posted, sent or changed by Scholar AI                                            |
| 9   | Put a wrong value in `CANVAS_ACCESS_TOKEN`, restart both processes, press Canvas **Sync now** | "Canvas rejected your token"; your Google tasks still work. Put the real token back and restart         |
| 10  | Settings → **Disconnect** Canvas                                                              | Notice says Scholar AI no longer uses the token and tells you to delete it in Canvas                    |

If step 2 says Canvas is not set up, the two variables are missing or the processes were not
restarted. If step 3 shows no courses after a few minutes, check the worker terminal for errors
(it never prints the token).

## 2. Report

Send back which steps passed or failed and any error code shown in the UI. **Do not** paste
the token, `.env.local`, or screenshots that show either.
