# SquadForge<<<<<<< HEAD
# Quorum

Team formation for student hackathons. Quorum does not just rank individuals: it compares whole teams and picks
the one whose skills are covered and whose members can actually meet, then explains the choice.
A hybrid mobile app (native shell + WebView) and a web app that share one web codebase and one API.

Built for the Microland hackathon challenge, scenario "Team Builder + Skill Match".

| Concierge: team score, coverage, shared schedule, refinement history | A member card with related-skill credit |
|---|---|
| ![Team](docs/screenshots/concierge-team.png) | ![Member](docs/screenshots/concierge-member.png) |

## What is distinctive

1. **Whole-team optimisation.** Every combination of the strongest candidates is scored as a team: individual fit,
   a shared schedule, and skill coverage across members. A slightly weaker individual wins if the team can meet.
2. **Related-skill credit.** A hand-written skill map gives half credit for adjacent skills (Next.js for React,
   Express for Node.js), and the card says so. It is a lookup table, not embeddings or a learned model.
3. **Kickoff scheduling.** The concierge finds the first slot everyone shares, shows the team's availability grid,
   and on approval books it and offers a calendar invite (`.ics`).
4. **Refine in plain words.** "More senior", "weekends only", "without Aman", "add a designer", "more formal".
   Each change creates a new version; exactly one version can be approved; the history is kept.
5. **Live updates from an event log.** State changes append to an event log in the same transaction. A resumable
   stream pushes them to open screens: when an invitee accepts, the owner's page updates and a toast appears.
6. **Audited runs.** Every step of every run is stored: what it did, whether AI, rules or code did it, and how long
   it took.
7. **Command palette** (Ctrl/Cmd + K): jump to a page, find a project, or hand a sentence to the concierge.

Nothing is ever sent, invited or booked until the user approves, and the approve step only accepts the people that
version proposed.

```
quorum/
  api/      Node.js + Express, PostgreSQL. src/features/<name>/{http,commands,queries,store}.js
  web/      React + Vite + TanStack Query (runs in a browser and inside the app's WebView)
  mobile/   Expo (React Native) shell: biometrics, QR scanner, voice, push, offline, native profile
  shared/   bridge.ts, the typed contract between the native shell and the web layer
  docs/     ARCHITECTURE.md (diagrams, decisions, scaling, security, likely questions)
```

## Run it locally

Needs Node.js 22 or newer. No database to install: the API uses an embedded Postgres for local development.

```bash
npm run setup        # installs api, web and mobile, then seeds demo data
npm run api          # terminal 1: API on http://localhost:4100
npm run web          # terminal 2: web app on http://localhost:5273
```

Open http://localhost:5273 and press **Use the demo account** (`demo@quorum.test` / `demo1234`; every seeded student
uses the same password, for example `riya@quorum.test`).

`npm run seed` resets the demo data at any time, including while the API is running (the running API reseeds
itself). After a reset, signed-in browsers are signed out, because the accounts are recreated.
`npm test` runs the API tests and typechecks both clients.

To see live updates, sign in as the demo account in one browser and as an invitee in another (or a private
window), approve a proposal in the first, and accept the invite in the second.

Each account keeps at most three live connections. With more tabs open than that, the oldest tab stops being
live and refreshes every 20 seconds instead (its sidebar says so). For a demo, do not put more than three
sessions on the same account. This is deliberate: browsers allow
only about six connections per site, and a live stream holds one.

### The concierge and its model

The concierge is a LangGraph.js agent (see `docs/ARCHITECTURE.md`, section 4). It can run on Claude or Gemini,
or on no model at all. Put a key in `api/.env` (copy `api/.env.example`) and restart the API:

| Setting | Effect |
|---|---|
| `GEMINI_API_KEY=...` | Gemini chooses the agent's steps and writes the plan and messages (`GEMINI_MODEL`, default `gemini-3.8-flash`) |
| `ANTHROPIC_API_KEY=...` | Claude does (`LLM_MODEL`, default `claude-opus-5-5`). If both keys are set, Claude is used unless `LLM_PROVIDER=gemini` |
| neither | A rule-based policy chooses the steps, a keyword parser reads the goal, templates write the messages. Everything else is identical |

Team matching, the requirements check, the refinement limit and approval never use the model.

A run is given 60 seconds: after that the agent stops choosing new steps and the proposal is written with what
was found (with templates if time is short). With a model, a run makes a dozen or so model calls and the request
waits for all of them, so time one before a demo. The API log says
which mode it started in (`agentMode`), and the run log on each proposal shows, per step, whether AI, rules or
code ran. If a model call fails or times out, rules stand in for that step and the log says so.

## Run it on an Android phone (from Windows, macOS or Linux)

No Android Studio is needed. The phone runs the app inside **Expo Go**, a free app from the Play Store.

1. **On the phone:** install **Expo Go** from the Play Store.
2. **Same network:** connect the phone and the computer to the same Wi-Fi. If it is a college or office network
   that blocks devices from seeing each other, turn on the phone's hotspot and connect the computer to it.
3. **On the computer**, in the `quorum` folder, run once:
   ```bash
   npm run setup
   ```
   Then start three things, each in its own terminal:
   ```bash
   npm run api      # the API, port 4100
   npm run web      # the web app, port 5273
   npm run phone    # the mobile app; prints a QR code
   ```
4. **On Windows**, the first time, a firewall window asks whether Node.js may use the network: tick
   **Private networks** and allow it. (If you missed it: Windows Security → Firewall → Allow an app.)
   The Wi-Fi network itself must be set to **Private** in Windows network settings.
5. **On the phone:** open Expo Go and scan the QR code. The app opens; press **Use the demo account**.

Nothing needs configuring: the app finds the API and the web app on the computer that served it.

**What works in Expo Go:** everything except voice input. Sign-in, biometric unlock (with a fingerprint set
up on the phone), QR scanning, the concierge, live updates, notifications while the app is open, the offline
screen and the profile. The mic button says voice needs the full build.

**If it does not connect:** check that `http://<computer's IP>:5273` opens in the phone's browser. The IP is
shown above the QR code. If that page does not open, it is the network or the firewall, not the app.

**If Expo Go says the project is incompatible**, the Expo Go on the phone supports a different Expo SDK. Use the
full build below instead.

### The full build (adds voice input and real push notifications)

This compiles an installable app. Either build it in Expo's cloud with a free Expo account, with no Android
tools on your computer:

```bash
cd mobile
npx eas-cli login
npx eas-cli build --profile development --platform android   # gives a link to an .apk; open it on the phone
npm start                                                     # then open the installed app and scan the QR
```

or build it locally with Android Studio installed: `cd mobile && npx expo run:android` with the phone connected
by USB (USB debugging on).

Remote push needs two things the repo cannot contain: an EAS project id (`npx eas-cli init`) and Firebase
credentials (`google-services.json`). Without them the app polls for new notifications while it is open and
shows them as local notifications.

## Deploy

| Part | Where | Notes |
|---|---|---|
| API + database | Render (`render.yaml`), or any Node host / the `api/Dockerfile` | Set `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGINS`. Migrations run on boot. For demo data run `npm run seed -- --force` once from `api/` with the production `DATABASE_URL` set. The host must not buffer responses (the live stream is Server-Sent Events). |
| Web | Vercel or Netlify, root `web/` | Build `npm run build`, output `dist`. Set `VITE_API_URL` to the API URL. SPA rewrites are included. |
| Mobile | `npx expo run:android`, or `eas build` | Set the two `EXPO_PUBLIC_*` URLs to the deployed API and web app. |

## What has been verified, and what has not

| Area | Status |
|---|---|
| API | 80 automated tests pass against a real embedded Postgres: team optimiser, related skills, kickoff, planner, refinement and versions, the approval gate, the event log and live stream, teams, auth, and the LangGraph workflow (model-chosen tools with a scripted model, invalid model answers, the two-round refinement limit, resume from Postgres, concurrent resumes, a failed resume, an abort while saving, the time budget, an invalid approval, names kept out of prompts) |
| Web | Typechecks, production build succeeds. The full flow (run, two refinements, approve, project, dashboard) was exercised in headless Chrome at desktop and phone width in light and dark, with no console errors and no page overflowing at 360 or 390 px |
| Agent progress | Tested in a real browser: the concierge shows each step of a run as the agent takes it |
| Live updates | Tested in a real browser: a page updates by itself when another user acts, a toast appears, an event missed while offline is replayed on reconnect, and 13 page loads in a row do not exhaust the browser's connections |
| Bridge (web side) | 17 checks pass in headless Chrome with a simulated native shell (every message type) |
| Mobile | Typechecks, `expo-doctor` passes 20/20, Android JS bundle exports, and the web app loads and signs in when opened by the computer's network address, as the phone does. **Not yet run on a phone, in Expo Go or as a build** (no phone was available) |
| LLM mode | Tested with scripted model answers. The Gemini request and response shapes were checked against a local stand-in server, and the Claude schemas convert offline. **Neither live API has been called** (no keys on the build machine). With a key set, check the run log says "AI agent" and watch the API log for `llm_call_failed` or `llm_decision_failed`; on failure the rules take over for that step |
| Hosted Postgres | Same SQL runs on the embedded Postgres used in tests. **Not run against a hosted database** |
| Live stream behind a proxy | **Not tested** on a real host; some platforms buffer or time out long responses |
=======
# SquadForge
>>>>>>> 516cc5523e765772cac570ae2a5479da66dc594d
