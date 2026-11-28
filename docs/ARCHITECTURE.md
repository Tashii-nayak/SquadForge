# Quorum architecture

## 1. System overview

```mermaid
flowchart LR
  subgraph Phone["Android / iOS app (Expo native shell)"]
    direction TB
    N[Biometric lock · QR scanner · voice · push · offline · native profile]
    BR{{Typed bridge<br/>shared/bridge.ts}}
    WV[WebView<br/>locked to our origin]
    N --- BR --- WV
  end
  Browser[Browser] --> WEB
  WV --> WEB[React web app<br/>query cache + live stream client]
  WEB -->|REST: commands and queries| API
  API -->|Server-Sent Events| WEB
  Phone -->|REST| API
  subgraph Server["API (stateless Node.js + Express)"]
    direction TB
    CMD[Commands<br/>change state, emit events]
    QRY[Queries<br/>read models]
    AG[Concierge<br/>LangGraph agent]
    HUB[Stream hub]
  end
  CMD --> DB[(PostgreSQL)]
  QRY --> DB
  AG --> DB
  DB -.->|event log| HUB
  AG -.->|optional| LLM[Claude API]
  CMD -.->|after commit| PUSH[Expo push]
```

Three deployables. Three ideas shape the design:

| Idea | What it means here | Why |
|---|---|---|
| **Commands and queries are separate** | Each feature has `commands.js` (writes) and `queries.js` (reads) over a `store.js` (SQL) | A write has rules, a transaction and consequences; a read has none of those. Keeping them apart keeps both simple. |
| **State changes are events** | A command appends to an event log inside its own transaction. The inbox, the live stream and push are all fed from that log | One place decides who hears about what. Nothing is announced unless it was committed. Clients can resume from any point. |
| **The model fills in a plan; code does the work** | The LLM produces a typed plan (roles, constraints, scope). Code validates it, decides the steps, matches the team | The parts that must be correct and explainable are deterministic. The model is used for language only. |

## 2. API structure

```
api/src
  config.js               environment parsed and validated once; refuses unsafe production config
  app.js / server.js      Express wiring; graceful shutdown (ends open streams first)
  db/                     driver adapter (pg | embedded PGlite), transaction() with afterCommit hooks, migrations, seed
  middleware/             auth (JWT), validate (zod), rate limits, single error handler
  lib/                    errors, logger, pagination, domains, kickoff (labels and .ics)
  features/
    auth  users  projects  teams  messages  notifications  dashboard
      http.js             routes: validate input, call a command or a query, shape the response
      commands.js         state changes: rules, authorisation, one transaction, emit()
      queries.js          read models, including what each viewer is allowed to see
      store.js            SQL only
    events/
      emit.js             append an event (+ inbox rows) in the caller's transaction; deliver after commit
      hub.js              in-memory fan-out to open streams
      http.js             GET /events (JSON) and GET /events/stream (Server-Sent Events, resumable)
    agent/
      planner.js          words → typed plan (model or rules), sanitised (used by the understand node)
      graph/              the LangGraph workflow: state, nodes, tools, evaluator, policy, checkpointer, runner
      actions.js          approve and reject (the only code that sends, invites or books)
      team.js             individual fit, team score, optimiser, kickoff choice (pure functions)
      skillGraph.js       related-skills map
      writer.js           messages, role split, next steps (model or templates)
      commands.js         run, refine, approve (the gate), reject
```

## 3. The event log and live updates

```mermaid
sequenceDiagram
  participant I as Invitee
  participant A as API (command)
  participant D as PostgreSQL
  participant H as Stream hub
  participant O as Owner's browser
  O->>A: GET /events/stream (stays open)
  A-->>O: ready { latestId }
  I->>A: POST /teams/:id/invite/respond { accept: true }
  A->>D: BEGIN · lock project · activate member
  A->>D: INSERT event (team.invite_accepted) · INSERT notification
  A->>D: COMMIT
  A->>H: publish(event)   (afterCommit hook)
  H-->>O: id: 42 · event: team.invite_accepted
  O->>O: mark query cache stale · show toast
  O->>A: GET /projects/:id (refetch)
  Note over O,A: If the connection drops, the client reconnects with ?after=42 and the server replays what it missed
```

- **`emit(tx, { type, notify, watchers, payload, title, body })`** is the only way to tell someone else that
  something happened. `notify` gets an inbox notification, a toast and a push; `watchers` only have their open
  screens refreshed (for example the other members of a team).
- **Transactional outbox.** The event row and the notification rows are written in the caller's transaction.
  Delivery is registered with `tx.afterCommit` and runs only if the transaction commits: the stream is written
  immediately, and push is sent in the background so a slow push service never delays the response.
- **Privacy.** Every event lists its recipients; the stream and `GET /events` only return events that include the
  caller.
- **Resumable and ordered.** Events have increasing ids. The client remembers the last id it handled and asks
  for everything after it on reconnect. The server subscribes the client first and holds live events back until
  the whole backlog has been written (in pages of 100), so nothing falls in the gap and nothing arrives out of
  order. Because an id is assigned at insert but a row only becomes visible at commit, the server replays a
  small overlap before the cursor, and the client keeps a set of handled ids rather than a high-water mark.
- **Connection budget.** Browsers allow about six HTTP/1.1 connections per site across all tabs, and a stream
  holds one. Each account is capped at three streams; a fourth retires the oldest, which is told so and falls
  back to polling instead of reconnecting. A page that is hidden into the back/forward cache releases its
  stream and reconnects if it comes back.
- **Dead connections.** The server sends a keep-alive every 25 seconds. The client drops a stream that has been
  silent for 45 seconds, or as soon as the browser reports it is offline, and reconnects with backoff.
- **Fallback.** While the stream is down the web app polls every 20 seconds. The mobile shell polls
  `GET /notifications?since=` for local notifications, exactly as it would with no stream at all.
- **Scale.** The hub is in memory, which is right for one instance. With several instances, `hub.publish` is
  replaced by Postgres `LISTEN/NOTIFY` or Redis pub/sub; the log, the replay and the clients do not change.

On the client, all server state lives in one TanStack Query cache keyed by API path (`useLoad`). An event simply
marks the cache stale, so whatever is on screen refetches. No screen has its own update logic.

## 4. The concierge: a LangGraph agent

The concierge is a [LangGraph.js](https://langchain-ai.github.io/langgraphjs/) `StateGraph` running inside the
API process. One orchestrating agent chooses which tools to call, the tools wrap existing backend logic, a
deterministic evaluator checks each team, and the graph pauses with `interrupt()` until a human approves.

```mermaid
flowchart LR
  S((start)) --> U[understand<br/>goal or change → typed plan]
  U --> A{agent<br/>model or rules<br/>chooses tools}
  A -->|tool calls| T[tools<br/>search · details · match · availability]
  T -->|team changed| E[evaluate<br/>requirements check]
  T -->|otherwise| A
  E --> A
  A -->|finish, limit or budget| C[compose<br/>messages · role split · save version]
  C --> R[/review<br/>interrupt: wait for a human/]
  R -->|approve| X[execute_approval<br/>existing approval logic]
  R -->|reject| J[record_rejection]
  R -->|refine| U
  X --> Z((end))
  J --> Z
```

**State.** One typed state per thread (`graph/state.js`): the goal, the plan, the candidate pools found so far,
the current team, the latest evaluation, loop counters, the step log and the waiting proposal. It is
checkpointed after every node.

**The agent node** decides the next step from the state. With a model configured it sends the goal, the plan,
what has been found, the latest evaluation and the remaining budget, and the model answers with tool calls.
Every call is checked against the tool's zod schema; an unknown tool or invalid input discards the whole answer
and the rule-based policy decides that step instead. With no model the rule-based policy decides every step
from the same state. The run log records which one decided each step.

**Tools** (`graph/tools.js`) are LangChain tools with zod schemas. Each wraps existing code and returns a summary
for the agent plus a state update:

| Tool | Wraps | What the agent can control |
|---|---|---|
| `search_candidates` | `usersStore.findCandidatesBySkills` + the related-skills map | which role; narrow to some of its skills; include related skills; only people who share a slot with the requester; how many |
| `get_candidate_details` | candidate profiles already found | which candidates (only ids a search returned) |
| `match_team` | `rankForRole` + `optimiseTeam` (whole-team scoring) | how many candidates per role to combine |
| `check_availability` | `chooseKickoff` | nothing |
| `finish` | ends the loop | the stated reason |

The user's constraints (experience level, people left out, people pinned, weekends only) are applied inside the
tools, so no choice of the agent can loosen them. There is no tool that writes, sends or books anything.

**Evaluation** (`graph/evaluate.js`) is code: roles filled, skills covered across the team, shared free time,
every explicit constraint re-checked, and shared interest. Each problem is marked fixable or not, with a hint
(a skill nobody has: search for it; no common time: search for people who share a slot; a role left open:
compare more teams). A search that already found nobody at all is a dead end and is not offered again.

**Limits.** At most three evaluations of new teams per version, that is the first attempt plus two refinement
rounds; at most 10 decisions and 16 tool calls; a 60-second time budget, after which the agent stops choosing
steps and the messages fall back to templates if little time is left (an abort is only a distant backstop). If
the agent stops after searching but before building a team, the team is built in code from what was found. When a limit is hit, the code stops the loop (the model cannot
override it) and the proposal lists what could not be done. Nothing is invented to fill a gap.

**Human in the loop.** `review` calls `interrupt()`. The thread is saved in Postgres and the HTTP request returns
the proposal. Approve, reject or refine resume the thread with `Command({ resume })`. Approval runs the existing
approval transaction (`actions.js`); an invalid approval sends the graph back to `review`, so the proposal keeps
waiting. A refinement goes back to `understand` and produces the next version.

**Persistence and concurrency.** `PostgresCheckpointSaver` (`graph/checkpointer.js`) extends LangGraph's
`MemorySaver`, writing every checkpoint and pending write to `graph_checkpoints` / `graph_writes` and reloading a
thread from Postgres before it is read. It uses the app's own database layer, so it works on embedded and hosted
Postgres alike. `agent_threads` holds each thread's status and the checkpoint it is paused at:

- a request must move the thread from `waiting` to `running` before resuming it, so two requests cannot drive
  one thread at once (the second gets 409); a claim left by a crashed process expires after three minutes;
- every resume starts from the exact paused checkpoint, so a resume that fails halfway (model timeout, provider
  error) leaves the proposal waiting, and the next attempt starts clean;
- a finished thread's checkpoints are deleted; the proposals and the step log are kept;
- where a thread is paused is recorded by the runner only after the graph has checkpointed it. If a run is
  cut off after a proposal was saved (tested by aborting mid-save), that proposal is not stranded: when its
  thread is not paused on it, approve and reject act on it directly, and only changing it is refused.

**Progress.** Every step is also appended to the event log as an `agent.step` event for the requester only, so
the concierge screen shows the agent's steps as they happen. Those events alert nobody and refresh nothing.

**Models.** `llm/index.js` is the only entry point: `structured()` for typed answers (the plan, the messages)
and `decide()` for tool choices. `LLM_PROVIDER=auto` uses Claude when `ANTHROPIC_API_KEY` is set, otherwise
Gemini when `GEMINI_API_KEY` is set, otherwise none (rules). Each provider sits in its own file.

| Decision | Why |
|---|---|
| One agent, specialised tools | The task is one goal with one output. Several agents would add coordination without a clear benefit. |
| The model chooses tools; code enforces rules | Search strategy is where judgement helps. Constraints, scoring and approval must be exact, so they are code. |
| Evaluation is code, not the model | "Does this team meet the requirements?" has a precise answer; it should not vary between runs. |
| Matching is code | "Why this team?" has an exact answer in `team.js`. Same input, same output. |
| Every change is a new version | A refinement supersedes the waiting version in the same transaction, so one version per thread is pending. |
| Swapping a person is a refinement | Pinning an alternate rebuilds the rest of the team around them and is recorded. |
| Approve accepts only what that version proposed | One person per role, and it must be the proposed one. The endpoint cannot be used to message anyone else. |
| `pending → approved` is a conditional UPDATE | A double tap, a retry or a second device updates zero rows and is rejected. |
| Candidate free text never reaches the model | It sees a first name reduced to letters, ids, role titles and catalogue skill names. |
| Every step is stored | `agent_steps` records what ran, how (AI, rules, code, you) and for how long. |

### The scores

```
individual fit = 0.60 × skills        each required skill: 1 if they have it, 0.5 if they have a related one
               + 0.25 × interest      1 if the project's domain is one of their interests
               + 0.15 × experience    (level − 1) / 4

team score     = 0.50 × average individual fit across roles (an unfilled role counts as 0)
               + 0.30 × schedule      slots everyone shares / 3, capped at 1, scaled by the share of
                                      the team that has posted availability (unknown is not "free")
               + 0.20 × coverage      share of required skills someone on the team has (related = half)
```

The optimiser takes the five strongest candidates for each role, plus "leave this role open", and scores every
combination that does not repeat a person (at most 6⁵ = 7,776 teams, a few milliseconds). A team that fills
more roles always wins, so a role is only left open when nobody qualifies; after that the team score decides,
then total fit, then names, so the result is reproducible. A person the user pinned is the only option for that
role, and a pin is released (and reported in the run log) if that person stops qualifying.

Why this matters: the best individual for a role is often not on the best team. In the demo data, a frontend
developer with a 100% individual fit loses to one with 89%: with the first, the team shares two free slots
instead of three, and the team score drops from 88 to 81.

### Related skills

`skillGraph.js` is a hand-written list of about 30 pairs (React and Next.js, Node.js and Express, Figma and
Prototyping). It is used in two places: the candidate search also returns people who have a related skill, and the
score gives them half credit, naming the skill that earned it. It is deliberately a lookup table: no embeddings,
no second provider, and every credit can be read off the card.

### Kickoff

Slots are (day, morning / afternoon / evening). The kickoff is the earliest slot shared by the requester and every
picked person. If none exists it is a partial slot, preferring one the requester can attend and then the one
where most are free, and it is labelled "x of y confirmed free" and not pre-ticked. It only counts as "everyone
is free" when every person has posted availability. With "weekends only" set, only weekend slots count. On
approval the slot and its calendar date are stored on the team, existing members are notified, the time is
mentioned in the invite and shown to members and invitees, and it is available as a calendar file (floating
local time). The date is fixed at booking, so everyone's file shows the same day.

### The rule-based planner

With no model, a keyword parser fills in the same plan. It matches whole words, reads a negation as the
opposite ("not on weekends", "less formal", "do not drop Aman"), removes a person only when their name follows
a removal word ("replace Aman with Priya" removes Aman only), and treats the first goal differently from a
follow-up, so "a weekend hackathon" or "short on time" is not taken as an instruction. It cannot remove a role
or undo an exclusion; an instruction it cannot act on, or one that would change nothing, is reported instead of
guessed.

## 5. The hybrid shell and the bridge

The same web build is the public website and the content of the WebView. Native owns what needs the device:
sign-in and biometric lock, token storage, QR scanning, speech recognition, notifications, the offline screen and
the profile editor. Start-up state is injected before the page loads, and re-sent when the load finishes.

| Direction | Message | Purpose |
|---|---|---|
| Native → Web | `AUTH`, `THEME`, `VOICE_TEXT`, `QR_RESULT`, `NAVIGATE` | Sign-in result, theme switch, recognised speech, scanned team code, tab or notification tap |
| Web → Native | `OPEN_SCANNER`, `START_VOICE`, `CACHE_PUT`, `AUTH_EXPIRED`, `ROUTE` | Trigger native features, hand over data for offline, report an expired session, report the current route |

Both sides validate messages with a runtime guard. The shell accepts messages only from the exact configured web
origin, refuses to navigate anywhere else, and injects the token only into a page on that origin.

## 6. Data model

```mermaid
erDiagram
  USERS ||--o{ USER_SKILLS : has
  SKILLS ||--o{ USER_SKILLS : tagged
  USERS ||--o{ AVAILABILITY : posts
  USERS ||--o{ PROJECTS : owns
  PROJECTS ||--o{ PROJECT_ROLES : needs
  PROJECTS ||--|| TEAMS : forms
  TEAMS ||--o{ TEAM_MEMBERS : includes
  USERS ||--o{ TEAM_MEMBERS : joins
  USERS ||--o{ AGENT_PROPOSALS : requests
  AGENT_PROPOSALS ||--o{ AGENT_PROPOSALS : "refined into"
  AGENT_PROPOSALS ||--o{ AGENT_STEPS : "audited by"
  AGENT_PROPOSALS ||--o{ MESSAGES : "creates on approval"
  USERS ||--o{ MESSAGES : receives
  EVENTS ||--o{ NOTIFICATIONS : "projected to"
  USERS ||--o{ NOTIFICATIONS : gets
  USERS ||--o{ DEVICE_TOKENS : registers

  TEAMS { uuid id PK
          uuid project_id FK
          text join_code UK
          int kickoff_day
          int kickoff_slot }
  TEAM_MEMBERS { uuid team_id FK
                 uuid user_id FK
                 text role
                 text status }
  AGENT_PROPOSALS { uuid id PK
                    uuid user_id FK
                    uuid root_id FK
                    int version
                    text instruction
                    jsonb result
                    text status }
  AGENT_STEPS { uuid proposal_id FK
                int seq
                text tool
                text mode
                int ms }
  EVENTS { int id PK
           text type
           uuid actor_id FK
           uuid_array recipients
           jsonb payload }
  NOTIFICATIONS { uuid id PK
                  uuid user_id FK
                  text type
                  jsonb data
                  bool read }
```

Indexes follow the queries: `user_skills(skill_id)` for candidate search, GIN on `project_roles.skills` for the
feed filter, GIN on `events.recipients` for the stream and its replay, `teams(join_code)` unique for QR joins,
`agent_proposals(root_id, version)` for history.

`agent_proposals.status` is `pending → approved | rejected | superseded`. `team_members.status` is
`requested → active | declined` (owner decides) and `invited → active | declined` (invitee decides). Activation
locks the project row, re-counts members, then inserts, so a team cannot exceed its size under concurrent joins.

## 7. Performance, scalability, security

| | Built | How it grows |
|---|---|---|
| **Performance** | Indexed queries; pagination without COUNT; candidates narrowed in SQL, at most 100 per role, then 5 per role into the optimiser; the whole run takes tens of milliseconds without a model; one query cache on the client, refreshed by events instead of per-screen polling | Redis for the feed and catalogue; CDN for the web bundle; cap or sample the combination search if roles or K grow |
| **Scalability** | Stateless API with JWT; any instance serves any request; the event log is the source of truth, so streams can be resumed against any instance | `LISTEN/NOTIFY` or Redis pub/sub behind `hub.publish`; a queue and workers for model calls; read replicas for queries (the command/query split already separates them) |
| **Security** | bcrypt hashes; JWT with pinned algorithm; token in the device keystore, released after biometrics; helmet; CORS allow-list enforced in production; zod on every route; parameterised SQL only; rate limits on auth, messaging and the concierge; events and proposals visible only to their owner or recipients; join code and kickoff visible only to the team; WebView locked to the exact origin | Refresh-token rotation; httpOnly cookies in the browser; a stream ticket instead of a bearer header; audit log export |
| **AI safety** | No tool that sends; approval gate; one pending version; plan validated and scope checked; candidate free text never sent to the model; per-user rate limit; full step log; rule-based fallback | Per-user cost budgets; an evaluation set for plans; weights tuned from accepted invites |

Known limits: rate limits and the stream hub are in memory (one instance); the browser token is in `localStorage`;
no email verification or password reset; remote push needs an EAS project id and Firebase credentials; the
biometric lock is enforced by the app, not bound to the keystore entry; push is best effort with no retry
queue; more than three open tabs per account fall back to polling; the live stream has not been tested behind a
hosting proxy.

## 8. Testing

All API tests run the real Express app over HTTP against a real, in-memory PostgreSQL.

- `graph.test.js`: the LangGraph workflow. A scripted model chooses tools in its own order and the run
  follows; an unknown tool, invalid input or failed call falls back to rules for that step; the model cannot
  finish before searching, search outside a role's skills, or ask about people no search returned; the
  refinement loop stops after two extra rounds with the gaps reported and constraints intact; a dead end is
  recognised; a paused thread is read back from Postgres by a fresh saver and resumed; two simultaneous
  resumes give one success and one 409; a resume that fails halfway leaves the proposal waiting; an invalid
  approval keeps the thread paused; an abort mid-save leaves a proposal that can still be approved; the time
  budget stops the agent and the team is built from what was found; names never appear in a prompt;
  progress events reach only the requester.

- `team.test.js`: both formulas, related-skill credit, common slots, the optimiser choosing a team that can meet
  over the strongest individuals, no repeated person, pins, unfillable roles, coverage, kickoff choice.
- `planner.test.js`: goal parsing, constraint words, negations and partial words, a first goal versus an
  instruction, merging, tone-only versus team changes, unrecognised and no-op instructions, sanitising model
  output, a wrong scope claim, model failure.
- `agent.test.js`: a run sends nothing; determinism; the kickoff really is free for everyone; refine honours
  constraints and supersedes; tone-only refine keeps the team; pin; bad refinements; approve once, with kickoff;
  approve only the proposed person; isolation between users; invite, calendar file, acceptance; push only after
  approval.
- `events.test.js`: stream auth; a live event on join; privacy; replay after reconnect with its overlap; a
  130-event backlog replayed in full and in order; watchers are not alerted; a rolled-back transaction emits
  nothing; the per-user stream cap and eviction; out-of-range cursors; a per-user position; streams close on
  shutdown.
- `teams.test.js`: auth, validation, join by code, team size, owner-only decisions, role checks, hidden pending
  counts, deleted accounts, the notification cursor, feed filters.

In a real browser (headless Chrome): the full flow at two widths and two themes, live update and offline replay,
the bridge with a simulated native shell, and horizontal overflow on every page.

## 9. Likely questions

**Why did it pick this team?** Show the team score: three numbers with their weights, the coverage chips and the
availability grid. Then a member card: matched skills, related credit, reasons.

**Why not the person with the highest fit?** Because the team is scored together. A higher individual fit can lose
to someone the whole team shares a free slot with. The alternate is one tap away, and pinning them is recorded.

**Is the related-skills feature semantic search?** No. It is a hand-written map of about 30 pairs with half
credit. It is explainable and needs no extra service. Embeddings would feed the same skill term later.

**Is it really an agent, or a fixed pipeline?** It is a LangGraph state graph with one agent. Each turn the
agent looks at the state and chooses which tools to call: which roles to search and how, when to build the team,
when to check availability, and how to respond to the evaluation. The order differs between runs; the run log
shows each decision. What is fixed is the frame: the limits, the evaluation and the approval step.

**What if the model is wrong or down?** Every tool call it makes is validated against a schema; an invalid
answer is discarded and rules decide that step. Its plan is validated and its scope claim is checked. The
constraints are enforced inside the tools, so no choice of the model can break them.

**How do live updates work?** Commands append to an event log in the same transaction as the change. After commit
the event goes to open streams. Clients mark their cache stale and refetch. A reconnecting client replays from the
last id it saw.

**What if a message is sent but the transaction fails?** It cannot be: delivery runs in an after-commit hook. A
rolled-back transaction leaves no event, no notification and no push. There is a test for it.

**How does it scale past one server?** The API is stateless and the event log is in the database. Only the
in-memory fan-out is per instance, and it is one function to replace with pub/sub.

**How is the kickoff time chosen?** The earliest slot everyone, including the requester, has marked free. If
there is none, the slot with the most people, shown as partial.
