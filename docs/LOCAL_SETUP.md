# Running Scholar AI on your computer

Scholar AI runs only on your machine. The web app listens on `127.0.0.1` (your computer alone)
and only your Google account can sign in. Nothing is deployed anywhere.

## 1. Install (one time)

You need [Node.js 22 LTS](https://nodejs.org/), [Docker Desktop](https://www.docker.com/)
(for the database) and git.

```bash
git clone https://github.com/sairambabu979-sys/scholar-ai-project.git
cd scholar-ai-project
git checkout claude/phase-5-google-real
npm ci
cp .env.example .env.local
docker compose -f infra/compose.yml up -d db
npm run db:migrate
npm run doctor
```

`git checkout` picks the newest phase branch until the pull requests are merged; after that,
use `main`.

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
(_recheck in Google's documentation_). Scholar AI then shows **Reconnect required**; press
**Reconnect Google Tasks** and approve again. Your imported tasks stay visible meanwhile.

### Faster daily use (optional)

`npm run dev` rebuilds pages as you use them. For everyday use, build once and run the
production server (still bound to your computer only):

```bash
npm run build
npm start
```

with `npm run worker:start` in a second terminal. Production mode requires the live settings
above (`AUTH_SECRET`, `TOKEN_ENCRYPTION_KEY_BASE64`, `AUTH_ALLOWED_EMAILS`) and refuses mock
mode.

## 4. Keep it safe

- `.env.local` holds your secrets. It is git-ignored; never paste it anywhere.
- Scholar AI only ever reads Google Tasks (`tasks.readonly`).
- No AI request runs without your approval, and no real AI model is called until you add an
  `ANTHROPIC_API_KEY` yourself.

Something not working? Run `npm run doctor` first; it names the problem and the fix.
