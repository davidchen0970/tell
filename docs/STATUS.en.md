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
| Browser tests | 9 cases, 3 engines, 2 files |
| Product code | 6903 lines |
| Test code | 7508 lines |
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

The 3rd lane drives real browsers, Chromium, Firefox and WebKit once each, and it only takes
what cannot be shown without 1: whether page script can read the credential, whether the person
is still signed in after a reload, where the screen stops when a direct room link is refused, and
where the presence list sits at a wide and a narrow width. Every run of this lane uses its own
temporary store rather than the development one.

## A check that can be skipped

One end-to-end case goes through the Vite proxy, so it only runs when the
development server is present; the others connect to instances they started
themselves. When the development server is absent it reports **skipped** rather
than passed, so a pass and a skip stay distinguishable in the report. One CI
job starts the development server and requires that case not to skip.

The browser lane is not part of `npm run test:all`, because it needs 3 browser engines installed
first and the promise of that command is that any machine which just cloned the repository can run
it. CI runs it as its own job, and inside that job it is a required check rather than a bonus.

## What does not exist yet

- No tags and no change log: the version is still 0.0.0 and no tag exists.
- No branch protection: the checks run in CI, but nothing yet says "red means
  it cannot be merged".
- No renaming from the room page: the button is on screen, but it brings up no field to type
  into, and pressing it writes the current name back unchanged; a name is still only set in the
  naming step on the home page.
- No notice when revoking the credential in hand: the sentence saying it was signed out is
  written, then overwritten by the next update in the same place, so nobody can read it.
- No rooms: the 2 protocol questions that had to be taken first are settled, what is left is the
  implementation and 1 data migration, see section 2 of [ROADMAP](ROADMAP.en.md).
