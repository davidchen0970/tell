# tell - Current state

Chinese version: [STATUS.md](STATUS.md)

<!-- Derived work: docs/STATUS.md is the authoritative version. -->

This is the only place that says how far the project has got. No other file
carries state; they link here.

The numbers are produced by `npm run status`. Do not edit them by hand: a
hand-copied number cannot update itself after the next change, and
`npm run check` rejects one that has gone stale.

<!-- npm:status:start -->

| Item | Value |
| :--- | :--- |
| Unit tests | 372 cases, 69 suites, 0 failed |
| End-to-end tests | 74 cases, 15 suites, 0 failed |
| Browser tests | 3 cases, 3 engines, 1 files |
| Product code | 6903 lines |
| Test code | 7103 lines |
| Production dependencies | 3 packages |
| Development dependencies | 12 packages |
| Minimum Node version | 24.0.0 |
| Version | 0.0.0 |
| Tags | 0 tags |
| Git remotes | 1 remote |

<!-- npm:status:end -->

## What runs

`npm run dev` starts two processes: the Vite development server and the
WebSocket server. The browser only ever connects to the same-origin `/ws`, and
Vite forwards it, so nowhere in the client source is a port number written
down. The commands and what each one is responsible for are in
[the README](../README.en.md).

Reconnect, replay of what was missed while offline, optimistic updates and
rejection feedback are all implemented, and each of them has tests. The
end-to-end suite starts its own server instance, waits for its health check and
shuts it down again; it does not depend on `npm run dev` running. One of them puts the
store in a temporary directory, kills the process and starts it again, to confirm that
after a restart replay still returns only the gap.

History and sequence numbers live in SQLite (`DB_PATH`), so restarting the server no
longer wipes history: the lineage `epoch` and the counter `seq` both carry over, and a
reconnecting client still receives a delta.

## A check that can be skipped

One end-to-end case goes through the Vite proxy, so it only runs when the
development server is present; the others connect to instances they started
themselves. When the development server is absent it reports **skipped** rather
than passed, so a pass and a skip stay distinguishable in the report. One CI
job starts the development server and requires that case not to skip.

## What does not exist yet

- No git remote: every commit exists on one machine only.
- No tags and no change log: the version is still 0.0.0.
- No branch protection: the checks run in CI, but nothing yet says "red means
  it cannot be merged".
- No identity in the interface: the credential and the room semantics are live (several
  connections from one account are 1 member), but a user in a browser can neither see nor
  press a single verification control.
- No rooms: see section 2 of [ROADMAP](ROADMAP.en.md), where one protocol decision still has
  to be taken before code.
