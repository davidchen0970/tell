# tell

Chinese version: [README.md](README.md)

<!-- Derived work: README.md is the authoritative version. -->

The smallest real-time chat web page that is actually operable: type a nickname,
enter the public room, and several parties send and receive messages at the same
time.

It is not a snapshot of an interface - reconnect, replay of what was missed while
offline, optimistic updates and rejection feedback are all implemented, and each
piece has a test that covers it. The trade-offs and their reasons are in
[docs/DECISIONS.en.md](docs/DECISIONS.en.md), the field semantics of the wire
protocol are in [docs/PROTOCOL.en.md](docs/PROTOCOL.en.md), and the current state
is in [docs/STATUS.en.md](docs/STATUS.en.md).

## Running it

Node 24 or above is required (24.x is what development uses).

```bash
npm install
npm run dev
```

Point 2 different browsers (or 1 normal window plus 1 private window) at
<http://localhost:5173> and sign in with **2 different mailbox addresses** to see each other's
messages. The 1st page is signing in: no mail is really sent in development, the code is printed in the
`npm run dev` terminal output; after signing in you set a password, choose a name once, and land on the
room list - an account without a password cannot enter any room.
2 windows of the same account are 1 person inside a room.

`npm run dev` starts 2 processes at the same time:

```
Browser
  |  ws://localhost:5173/ws  +  http://localhost:5173/verify/*
  v
Vite development server (5173) - static assets + HMR + proxy for /ws and /verify
  |  ws://127.0.0.1:4000/ws  +  http://127.0.0.1:4000/verify/*
  v
Server (4000)
  |-- hub       connection registry, room members, broadcast
  |-- history   ring buffer stored in SQLite, keeps the most recent 200 messages
  +-- accounts  mailbox verification codes and sign-in credentials, 1 database with history
```

The browser only ever connects to the same-origin `/ws` and `/verify/*`, and Vite forwards
them to 4000, so not a single place in the client source code has a port number written in it.
When you move to a production environment, hand the same path prefix to a reverse proxy and the
client needs no change. The 4 verification endpoints are same-origin with `/ws` because the
credential is a cookie, and a cookie does not cross an origin.

## Verification

```bash
npm run typecheck   # all source code, strict mode
npm test            # unit tests: pure synchronous, opens no port, finishes in seconds
npm run test:e2e    # end to end: starts its own server instance, includes graceful shutdown
npm run test:browser # browser lane: 3 engines, and it starts its own front end and server
npm run check       # text and documentation consistency, including stale state numbers
npm run build       # client bundle
```

Splitting `test` from `test:e2e` is deliberate: the first is purely synchronous and
never touches the network, so whatever you change you can run again in seconds; the
second has to start a process and open a port, so it belongs before a commit and in
CI. Both have to pass; `npm run test:all` runs the two in one go.

`test:browser` is deliberately not in `test:all`, because it needs 3 browser engines installed first
and the promise of `test:all` is that any machine that just cloned the repository can run it. It is its
own command, and CI runs that same command as its own job.

The number of tests and the coverage are not copied into this file. Copying them
once creates a 2nd truth that has to be kept in sync, and it will expire; those
numbers live in [docs/STATUS.en.md](docs/STATUS.en.md) and are produced by
`npm run status`.

What the checkers say, the CI configuration and the test titles are all English, so a CI log
is ASCII end to end, and a Chinese term that a checker catches is printed as an escaped code
point. To read the original, put `TELL_TEXT_UNICODE=1` in the environment and run the same
command again. Chinese is kept for what is read as a specification: the 6 documents, the
product's own wording, and the data inside tests (member names, message texts, the log patterns
a test parses). How that line was drawn is in [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

Step-by-step operation - starting, stopping, reading the code out of the log, the
the verification block, and running it in GitHub Codespaces - is in
[docs/TUTORIAL.md](docs/TUTORIAL.md).

One of the end-to-end cases goes through the Vite proxy (the same `WS_PATH`). It
needs Vite to be present, so when the development server is not running it reports
**skipped** rather than passed - the two must stay distinguishable, or that case
would keep handing out false reassurance. CI has 1 dedicated job that holds the
development server up and requires that case not to skip. Every other case connects
to an instance it started itself and does not depend on `npm run dev`.

## Configuration

The 6 tunable values all live in `.env` (copied from `.env.example`) and are loaded
by `npm run dev:server` through Node's native `--env-file-if-exists`:

| Variable | Takes effect in |
| :--- | :--- |
| `PORT` | the port the server listens on, which is also the default target of the development proxy |
| `ALLOWED_ORIGINS` | the allowlist of origins that may connect, comma separated |
| `WS_PROXY_TARGET` | only needed when you want to point the development proxy at a different server |
| `DB_PATH` | the SQLite file shared by history, sequence numbers, verification codes and credentials; `:memory:` keeps them alive for one process only |
| `MAIL_TRANSPORT` | the mail transport, of which `log` is the only one; naming anything else refuses to start |
| `SESSION_SECURE_COOKIE` | set it to `1` to add `Secure` to the credential. The default is off because local development is http |
| `ADMIN_ADDRESSES` | comma separated addresses; each gains the administrator role the 1st time its code is confirmed |

The connection path is deliberately not configurable. It has to be agreed by the
client, the development proxy and the server at the same time, and 3 sides each
reading 1 copy of an environment variable will diverge sooner or later - the symptom
of divergence is a page stuck on "connecting" forever while all 3 sides each look
correct. Its single source is `WS_PATH` in `shared/protocol.ts`, and
`tests/config.test.ts` asserts that the proxy uses this one value. The 4 verification paths
work the same way and share the single `WS_PROXY_TARGET` too, with the scheme prefix swapped
for its `http` counterpart.

## Commit conventions

Commit messages are always English and always ASCII. The subject is
`<type>: <summary>`, and the body says why, and which road was rejected. The rule is
written as "no non-ASCII characters allowed" rather than "use English where you can"
because the second one needs a judgement every single time, and judgement is the part
that fails when you are in a hurry. Enabling the local hook takes 1 time:

```bash
npm run setup:hooks
```

The documentation is kept in both Chinese and English: the Chinese file is the
authoritative source, `*.en.md` files are derived works, and the pairing together
with the fingerprint is recorded in `scripts/translations.json`. Changing the Chinese
and forgetting the translation is blocked by `npm run check:docs`, so it does not wait
until some English reader notices they are reading a weeks-old version. The complete
rules are in [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

Registration and verification are server-only, behind 4 HTTP endpoints:
`POST /verify/request`, `POST /verify/confirm`, `GET /verify/session` and
`DELETE /verify/session`; passing verification returns 1 httpOnly cookie. The interface has not
a single control for any of it yet, so today you call them with curl, and no real mail transport
is wired, so the code is printed to the `npm run dev` log with a line labelling it as
development output.

## Layout

```
shared/          the only shared truth between client and server: wire protocol, limits, input validation and normalisation
server/          the WebSocket server (ws). hub manages the room, history manages replay and the store (SQLite)
src/lib/         the connection state machine (never touches React, never touches the socket, which is why it can be tested completely)
src/hooks/       the only seam between the state machine and the real WebSocket
src/components/  the interface
tests/           unit tests; tests/e2e/ is end to end
docs/            state, next steps, decisions, protocol
scripts/         maintenance checks
```

`shared/` is the single most important directory in this project: the client working
out "how many characters are left to type" and the server deciding "whether to reject
this" use the same set of functions and the same set of limits. Writing one copy on
each side diverges sooner or later, and the symptom after divergence is a user who
presses send and gets rejected while both sides believe they are right.

## How the documentation is split

| File | Says only this |
| :--- | :--- |
| `README.md` | how to run it, how to verify it |
| `docs/STATUS.md` | how far it has got |
| `docs/ROADMAP.md` | next steps, and the protocol decisions that must be settled before code is touched |
| `docs/DECISIONS.md` | why it is done this way, including what is deliberately not done and the known limits |
| `docs/PROTOCOL.md` | the field semantics of the wire protocol |
| `docs/CONTRIBUTING.md` | how to write here: commit messages, paired-language documents, translation fidelity |
| `docs/TUTORIAL.md` | how to operate it: starting, stopping, troubleshooting, verification by hand, Codespaces |

The criterion for the boundary is shelf life: content that would need editing because
"one more thing got finished" does not go into a document that does not expire. So the
same piece of information has exactly 1 home, and everywhere else gives a link instead
of repeating the content.

## Known boundaries

After a reconnect a very small number of messages may be duplicated (duplicates are
preferred over silent loss), name suffixes only look at the members currently online,
the history is kept in memory only, and there is only 1 public room. The trigger
condition and the trade-off reason for each of them are listed in
[section 5 of docs/DECISIONS.en.md](docs/DECISIONS.en.md).
