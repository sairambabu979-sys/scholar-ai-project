# Running DoMyDamnHW on your computer

DoMyDamnHW runs only on your machine. The web app listens on `127.0.0.1` (your computer alone)
and only your Google account can sign in. Nothing is deployed anywhere.

## 1. Install (one time)

You need [Node.js 22 LTS](https://nodejs.org/), [Docker Desktop](https://www.docker.com/)
(for the database) and git.

```bash
git clone https://github.com/sairambabu979-sys/scholar-ai-project.git
cd scholar-ai-project
npm ci
cp .env.example .env.local
docker compose -f infra/compose.yml up -d db
npm run db:migrate
npm run doctor
```

All phases are merged, so the clone's default branch (`main`) is the one to run.

**After pulling new changes**, update the packages, the generated database client and the
database before starting the app:

```bash
git pull
npm ci                     # also regenerates the database client
npm run db:migrate:deploy  # applies new migrations; never resets your data
npm run doctor
```

Skipping `npm ci` keeps the old database client, which can write values the updated database
no longer expects (for example a "UTC" timezone for new accounts).

## 2. Try it in mock mode (no accounts needed)

`.env.local` starts in mock mode: synthetic tasks, synthetic Canvas and a mock AI that never
calls a model. Start the two processes in two terminals:

```bash
npm run dev
```

```bash
npm run worker:dev
```

Open http://localhost:3000 and sign in as a demo student (password `scholar-demo-local`).

## 3. Connect your real Google Tasks

### Google Cloud (one time)

In your Google Cloud project (`scholar-ai-dev`):

1. **APIs & Services → Library:** enable the **Google Tasks API**.
2. **Google Auth Platform → Audience:** user type **External**, publishing status **Testing**,
   and add your own Gmail under **Test users**. Nobody else.
3. **Data Access:** add `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile` and
   `https://www.googleapis.com/auth/tasks.readonly`. Do **not** add `.../auth/tasks` (that one
   can edit tasks).
4. **Clients → Create client → Web application** with exactly these two redirect URIs:
   - `http://localhost:3000/api/auth/callback/google`
   - `http://localhost:3000/api/v1/integrations/google/callback`

### `.env.local`

Edit `.env.local` (never commit or share it):

```dotenv
INTEGRATIONS_MODE=live
AUTH_ALLOWED_EMAILS=<your gmail address>
AUTH_SECRET=<output of: node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))">
TOKEN_ENCRYPTION_KEY_BASE64=<output of: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))">
GOOGLE_CLIENT_ID=<from the client you created>
GOOGLE_CLIENT_SECRET=<from the client you created>
```

Run `npm run doctor` and fix anything marked ✖. It also prints the redirect URIs to register.
Then restart `npm run dev` and `npm run worker:dev`, open http://localhost:3000 and choose
**Continue with Google**.

### About the weekly reconnect

While the Google app is in **Testing**, Google expires its permission about every 7 days
(_recheck in Google's documentation_). DoMyDamnHW then shows **Reconnect required**; press
**Reconnect Google Tasks** and approve again. Your imported tasks stay visible meanwhile.

### Faster daily use (optional)

`npm run dev` rebuilds pages as you use them. For everyday use, build once and run the
production server (still bound to your computer only):

```bash
npm run build
npm start
```

with `npm run worker:start` in a second terminal. Run these as they are: Next.js reads
`.env.local` itself, and exporting it into your shell first (`NODE_ENV=development`) makes
`npm run build` fail. Production mode requires the live settings
above (`AUTH_SECRET`, `TOKEN_ENCRYPTION_KEY_BASE64`, `AUTH_ALLOWED_EMAILS`) and refuses mock
mode.

## 4. Connect your Canvas (optional)

DoMyDamnHW reads Canvas with **your own personal access token**. First check that your school
allows students to create one for their own use.

1. In Canvas: **Account → Settings → Approved integrations → + New access token**. Name it
   "Study planner" and **set an expiry date**. Copy the token (Canvas shows it only once).
2. In `.env.local`:

   ```dotenv
   CANVAS_BASE_URL=https://<your school>.instructure.com
   CANVAS_ACCESS_TOKEN=<the token>
   ```

3. Run `npm run doctor`, restart both processes, then press **Connect Canvas** in Setup or
   Settings. There is no box in the app to paste the token into: it is read from `.env.local`
   only, so it never passes through the browser. The checks to run are in
   [`CANVAS_SMOKE_TEST.md`](CANVAS_SMOKE_TEST.md).

The token can do anything your account can, including submitting work. DoMyDamnHW's Canvas
code refuses every request except a short list of read-only `GET`s, never stores the token,
and never sends it anywhere but your school's Canvas. When the token expires, Canvas shows
**Canvas rejected your token**: make a new one, replace it in `.env.local` and restart. To stop
completely, press **Disconnect** and delete the token in Canvas.

## 5. Set each course's AI mode

Open **Settings → Course AI modes** (or the mode selector on a task page). Each Canvas course
starts at **Outline only**: outlines, source lists from that course's pages, and feedback on
your own draft. **Drafts on** also allows full drafts, shown only to you. **Off** turns AI
assignment help off for that course (test prep still works). Tasks that are not linked to a
Canvas assignment use the **No course** mode.

DoMyDamnHW cannot read your course's AI policy. Choosing "drafts on" is your statement that
the course allows it, so check the syllabus first. Whatever the mode, an open quiz or test only
gets a source list, never answers, and changing a mode cancels that course's open requests.

## 6. Test prep

1. In **Settings → Weekly study availability**, enter when you can study each day (for example
   `18:00-20:00, 21:00-22:00`, in your timezone).
2. Open **Test prep**. DoMyDamnHW suggests tests from Canvas quizzes, Canvas calendar events and
   Google tasks that mention a test, exam, quiz or midterm. Check the date before you confirm —
   Google Tasks only gives a date, and a Canvas quiz's due time is used as its time. If you
   don't know the date, say so: you still get a study pack, just no schedule.
3. On the test's page, tick the course pages to study from (suggestions are pre-ticked) or paste
   your notes, prepare the request, check exactly what will be sent and the cost ceiling, and
   approve it.
4. The study pack has explanations with quotes from your material, flashcards, a practice quiz
   (practice questions, never the real test's), and a schedule that stops before the test. If
   you change your availability or the test date, press **Recompute schedule**.

## 7. Keep it safe

- `.env.local` holds your secrets. It is git-ignored; never paste it anywhere.
- DoMyDamnHW only ever reads Google Tasks (`tasks.readonly`) and Canvas (`GET` only).
- No AI request runs without your approval, and no real AI model is called until you add an
  `ANTHROPIC_API_KEY` yourself.

Something not working? Run `npm run doctor` first; it names the problem and the fix.
