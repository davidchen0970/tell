# tell - Decisions and trade-offs

<!-- Derived work: docs/DECISIONS.md is the authoritative version. -->

This file holds only what was thought through, then decided, and why.

* Where the project stands now: [docs/STATUS.en.md](STATUS.en.md)
* What is not done yet, and what has to be decided before code: [docs/ROADMAP.en.md](ROADMAP.en.md)
* The meaning of every field on the wire: [docs/PROTOCOL.en.md](PROTOCOL.en.md)

The test for whether a piece of information belongs in this file: would it need
editing because one more thing got finished. If it would, it belongs in STATUS or in
ROADMAP, not here.

## 1. Scope and technology choices

### No passwords, one public room, a bounded history

The scope stops at "enough to validate the architecture", not at "enough to ship".
No passwords does not mean no identity: `tempId` lets the same browser recognise the
same person after a reload, and that is already enough to validate the room, the
presence list and the replay mechanism.

### Our own WebSocket server on the bare `ws` package

The price is 4 things to implement ourselves:

1. Reconnecting after a drop: exponential backoff starting at 0.5 s, doubling to a
   ceiling of 8 s, plus 0 to 250 ms of jitter.
2. Heartbeat and reclaiming dead connections: the ws control layer and the application
   layer run side by side, each doing its own job.
3. Message validation: there is no schema mechanism to rely on, so the type guards are
   handwritten in `shared/validate.ts`.
4. Replaying what was missed after a reconnect: the client carries a cursor, the server
   sends the increment or falls back to the full history.

These 4 are listed here rather than as a feature list because the symptom of missing
any 1 of them is never an error message, it is something that looks normal and behaves
wrong: a browser with no network holds its place on the presence list forever, and
messages vanish into thin air. PROTOCOL.en.md carries the implementation landing point
and the contract of each.

### The client is Vite + React, using the Vite ws proxy

The browser only ever connects to the same-origin `/ws`, and Vite forwards it to the
server's port. So nowhere in the client source is a port number written down; when this
moves to production you hand the same path to a reverse proxy and the client needs no
change.

That is something Next.js cannot do: its rewrites do not handle socket upgrade requests.

### One-time codes for identity, not passwords

Each of the 3 designs has a price. A click-through link needs a location a real browser can
reach, so both local development and CI have to arrange one, and links get prefetched by mail
scanners often enough to matter. Passwords bring hashing, reset flows, lockout and breach
handling as a bundle, none of which is needed to prove control of one mailbox. A one-time
code keeps the whole flow inside the application, so the end-to-end suite can run it. The
price is explicit: every verification sends mail, which makes rate limiting and expiry
requirements rather than polish, and an offline environment needs an implementation that
sends nothing.

### No zod

The protocol has 3 upstream and 6 downstream types only, and the discriminated union is
itself the definition. Writing one more schema creates a 2nd truth that has to be kept
in sync, and the symptom of it forking is validation letting through a combination of
fields the types do not admit. The guards are handwritten in `shared/validate.ts`
instead, with the types in `shared/protocol.ts` as the authority.

### No state management library and no UI component library

The interface is 5 components in total; the dependencies and theme overrides one UI
library brings cost more than it saves. State management is the same: all state lives
inside the connection state machine, so there is no source that has to be passed across
a component tree.

### Flat directories, no monorepo split in advance

With 1 consumer only, the build pipeline that packaging brings costs more than the
confusion it saves. Split when the 2nd consumer appears (a mobile client, for example);
at that point `shared/` is the only thing that has to come along.

### Tests written together with the code, not added at the end

Every edge case in the protocol and in the room logic belongs to the class of things
that stay invisible unless you write the test. Leaving them to the end has 2
consequences: the tests become homework handed in after the fact, and whoever writes
them later can no longer tell which behaviour was a deliberate choice, so the chance to
freeze the trade-offs into assertions as well is missed.

## 2. Structural conventions

Break any one of these and the symptom will not appear in an error message.

### `shared/` is the only truth the server and the client share

The client working out "how many characters are left" and the server deciding "whether
to reject" use the same set of functions and the same set of limits. One copy on each
side forks sooner or later, and the symptom of the fork is the user pressing send and
being rejected while both sides' own tests are still green.

### The protocol and transport length limits must stay in 2 layers

When the 2 layers share one number, the stricter layer hides the other layer's distinct
error categories completely: over-long text is treated as a parse failure, and the
reason the user sees has nothing to do with the real reason. The two numbers differing
by one order of magnitude is deliberate; the layering invariant in
`tests/protocol.test.ts` freezes it into an assertion, so turning either side down
turns a test red first.

### The server depends on a narrow socket interface of 4 methods

`SocketLike` does not consume `ws`'s types. Tests can therefore substitute a plain
object for the socket, and the room logic does not leak transport details. This layer
was not in the original plan; it was added during implementation.

### The connection state machine touches neither React nor the socket

Decisions of the kind "when should we reconnect" all stay on the side that can be tested
synchronously, so testing the whole state machine needs no browser and opens no port.
`useChatSocket` is the only seam between the state machine and a real WebSocket, and
carries almost no business judgement itself.

### Anything the client sends is treated as untrusted

Every upstream message passes validation before it enters the broadcast. Parsing returns
a brand new object literal, so a key name like `__proto__` cannot get in and no separate
round of prototype pollution blocking is needed. The edge cases are tested one by one in
the connection state machine tests: after feeding in a malformed frame, a `welcome` with
missing fields, an unrecognised message kind, the test still asserts that the existing
state was not silently cleared - an interface that still looks connected is a harder
failure to notice than a crash.

### A verification response may not reveal whether an address exists

The request endpoint always answers `202` with an empty body. The confirmation endpoint
collapses 5 failures - unknown address, wrong code, expired, already used, attempts exhausted -
into the single `invalid_code`. The same reasoning applies in both places: if a response could
answer "does this address exist", it is an enumerable list, and the contents of that list are
mailboxes. So `reason` keeps 2 values, and the other one, `rate_limited`, is a fact the client
can observe anyway; hiding it would only make integration a guessing game.

### Codes are stored hashed, only one is live, and wrong guesses burn it

The database sits on disk, so storing codes in plaintext writes a "know the address, get in"
window into every backup. A 10 minute expiry, a budget of 5 wrong attempts and invalidating
the previous code on re-request each block a different path: reading old data and guessing
slowly, replaying one captured code, or letting several codes live at once so an attacker can
pick the convenient moment. Comparison is constant time, because otherwise the duration of a
wrong guess leaks how many digits were right.

### Sending mail is an injected interface and the local implementation sends nothing

This is the same move as the server depending on 4 socket methods and history depending on 6:
shrink an uncertain external dependency to a small interface, and tests can then observe what
would have been sent without sending it. The local implementation writes the code to stdout
with every line labelled as development output. A real transport is deliberately **not**
written while we are at it: an SMTP client written without a provider or credentials is code
nobody has exercised, and it would ship the illusion that it works.

### The credential lives in an httpOnly cookie, never in JavaScript

The obvious move is to keep the token in localStorage, which costs the client one layer of
code. Rejected for 3 reasons. Every character this application renders comes from untrusted
user input, so a single XSS carries off a 30 day sign-in identity. The project has held one
invariant deliberately until today - nothing that could serve as a credential is stored in
localStorage - and putting a token there breaks it permanently, after which every later
addition gets easier rather than harder. And a cookie is attached by the browser to both the
handshake and the requests, so the connection state machine gains no new state; that machine
is the most expensive part of the client, and 1 fewer state is 1 fewer class of bug.

The price is the CSRF surface, held by 2 barriers that already existed: every endpoint checks
the `Origin` allowlist, and the cookie is `SameSite=Strict`. Neither was added for the
credential, which is exactly why both work on the first day.

### 1 credential is worth 1 member, grouped by account not by connection

1 entry in the presence list stands for 1 person, so the grouping key is the account - not the
connection, not the tab, not the credential itself. Grouping by connection is the status quo,
where one more tab is one more member. Grouping by credential would count a phone and a laptop
as 2 people, and that is an accident of 1 credential per device, not what a room means.

In the implementation a member hangs off a presence group, and connections join and leave that
group instead of owning a member. That is what makes dropping 1 connection announce nothing and
only the last one announce `left` - the thing grouping by connection cannot express.

### Downstream carries 1 boolean for "verified", not an account id

The presence list gains `Member.verified`, absent rather than `false` when anonymous. A stable
account identifier was considered, because with it a client could recognise its own people
reliably. But a stable account id in the presence list lets anyone watching it for a few days
link one person's connections under different names. Mailbox verification buys "this address
belongs to this person", not "everyone may track this person", so the presence list keeps 1
boolean with no identifying power.
### Ownership of a name is registered at the account layer, not in the room

The name used to be a thing of the room: whoever arrived first kept the plain name and everyone after them got a
suffix. What that measured into is "a verified account does not own its name" - an account holds 1 name, and the room
shows it with a ` (2)` suffix on the end because somebody else happened to be inside first. The room layer cannot
solve it, because the presence list covers only the people in the room right now: once somebody leaves, their name is
free, and anybody still online can pick it up the next time they walk in.

So the registration lives on the account: `account.display_name` is the record, renaming is a write that
can refuse (`409 name_taken`), and the room only reads the result. 3 trade-offs are worth stating:

1. **No unique index.** A database written before this rule may already hold 2 accounts with the same name,
   and `create unique index` would fail at startup - 1 old row would then keep the whole service from
   starting. What is done instead is asking before writing; nothing is awaited between the check and the
   write, so no other rename can slip inside 1 process. The index is what to add if 2 processes ever have
   to share 1 database file.
2. **No reclaiming and no transfer.** The rule is that the name belongs to whoever holds the registration,
   and there is no appeal path - that would need an administrator who intervenes, and that flow is not
   built. The refused side can always pick another name and is never stuck. 2 accounts that already share
   a name keep it as it is (the room still adds a suffix); the only difference is that once 1 of them moves
   away, it cannot move back.
3. **Re-saving your own name is not stealing it from yourself.** This looks redundant until the legacy
   database case: when the row already carries that value it counts as no change, otherwise the screen
   would say "this name already belongs to somebody else" and that somebody else would be the same account.

The matching obligation on the screen is that a refusal has to be said out loud. Before registration
existed this request answered 200 for everybody, so "it worked" and "your name was overwritten by somebody
else" were the same sight; the room page now shows the refusal and leaves the field where it is so the
person can fix it in place.

### History keeps a server-side reference and resolves it per reader

The `m1`, `m2` on the presence list are minted by the process and renumbered after a restart. Letting history
record that token as "who spoke" did not produce a cosmetic problem: after a restart the first person back
into the room holds `m1`, and `m1` in the old rows was somebody else, so part of the conversation the screen
had shown as theirs becomes "me" and their own sentences become a stranger's.

There were 3 roads; the 3rd is what was built:

1. Store the account or a hash of it in the history. The most stable option, but it turns "whose message is
   this" into a fingerprint that can be compared from outside, which contradicts the decision not to put an
   account id downstream.
2. Carry a long-term reference on the wire (`self.ref`, `entry.senderRef`). Cheapest to implement and it does
   fix ownership - and it is still a fingerprint: inside a room it never changes, so it survives a person
   renaming themselves, which reintroduces road 1 through the side door. This road was taken and then backed
   out; it is recorded here so nobody has to walk it twice.
3. The server issues 1 random long-term reference per (room, identity) and **keeps it at the server**, then
   resolves it per reader when history is replayed. Nothing about the shape or the number of downstream
   fields changes, and because every connection of 1 account shares the reference, "several connections are
   1 member" still holds.

Two consequences of resolving rather than forwarding are worth stating. An author who is in the room is named
by the id the presence list gives them now, so colours and names line up with the presence list. An author who is
absent is named by a stand-in beginning with `x`, the same stand-in for every reader. Rows written before this
change carry no reference and go out with the id they were written under, displaying exactly as they did.

There is a 2nd half to this, and it is not on the server: **the rows a client is already showing**. A
replayed row is resolved by the server, but a row that was on screen before the break is never sent again,
and the presence list renumbers everybody when the process comes back. So if the display re-derives
"is this mine" by comparing my id right now against the id that row recorded back then, 1 restart is enough
to move somebody else's sentence into my bubble - sides included. Whether a row is mine is therefore
1 fact decided at the moment it was received, computed by the state machine and stored on the row; the
display reads that and does not judge a 2nd time.

The browser lane found this on Firefox, and the end-to-end lane cannot see it at all: an end-to-end client
honestly receives a fresh replay, while the rows in question are the ones kept on screen. The server half
was already fixed when this showed up, because the 2 halves act on different rows.

Joining a room now reads that table once, and writing to it must not become a condition for entering: a room
whose database somebody else has locked is still a room people can read and talk in, so when the write fails
the identity gets a value valid for this process only and the failure is said out loud. The degraded case is
1 identity briefly holding 2 references until the store accepts a write again, which beats shutting the door.

### A receipt arrives by 2 routes and both of them count

`clientMsgId` is what a client uses to claim a receipt. A receipt arrives by 2 routes: a `chat` frame while
the connection is up, and - after a break - the very same row coming back inside the `welcome` history,
carrying the same `clientMsgId`.

Honouring only the 1st route does not merely put an extra row on screen. The record stays in the
not-yet-sent list (reconnecting clears its in-flight mark on purpose, so that a message which truly never
arrived can be tried again) and the end of the reconnect hands it out a 2nd time, which is how 1 sentence
becomes 2 rows in the room and 2 rows in the store with different sequence numbers.

So the boundary is stated here: **a message that already appears in the history is never sent again** - only
one the history does not have yet may be retried. That is the same fact as the "duplicates are preferred over
silently losing anything" limitation, seen from the other end, which is why each end has its own test: 1
proves a message with no receipt is tried again, the other proves a receipt arriving by way of replay is
taken for a receipt.

### Sequence numbers and lineage survive restarts

Once there is a store, one question has to be settled: does `seq` keep counting after a
restart? It does. If persistence kept the content but invalidated the cursor, replay would
stop existing in exactly the scenario it was built for, which is the server coming back.
The rejected alternative was to keep resetting to zero: not one line of the protocol would
change and there would be less code, but after a restart every client redraws everything,
so what persistence saves is content rather than traffic.

The price is written into the protocol as well. The meaning of `epoch` moves from "another
instance" to "another database", so it has to be generated on first start and stored there
instead of drawn again on every start; `seq` becomes a counter that itself needs
persisting, and taking a number is not guaranteed to commit together with writing the
message. The protocol therefore has to allow gaps out loud, and gap detection compares
values rather than relying on contiguity.

### Unit tests and end-to-end tests are 2 separate commands

The first is purely synchronous, touches no network, and is worth running after every
changed line; the second has to start processes and open ports, so it is left for
pre-commit and CI. The practical consequence of merging them into 1 command is that
people stop running even the unit tests.

### The 3rd test lane only takes what a browser is needed for

Unit tests guard pure functions and the end-to-end lane guards the protocol and the endpoints; neither opens
a browser, so a whole class of promises had no layer at all: whether a page can read the credential, what a
`?room=` link actually ends up doing with navigation and the stored intent, what the page receives when the
development proxy does not forward a path, and whether a layout overflows at some width. That class produced
2 real incidents recently, both found by a person **looking at the screen**, and the same class should not
stay a matter of looking.

So there is a 3rd lane, with its entry rule stated as 1 sentence: only a fact that cannot be verified without
a real browser belongs in it. Protocol fields, refusal codes, rate limits, sequence numbers and lineage are
already guarded by something cheaper and steadier, and moving them up would turn 1 defect into 2 red marks.

The costs, stated:

* It is not part of `npm run test:all`. That command promises that any machine which just cloned the
  repository can run it, and this lane needs 3 browser engines installed first; a machine without them should
  not be blocked by it. CI runs this same command as its own job.
* 3 engines times the number of cases is a linear cost. If that ever hurts, the move is to push down cases a
  node lane could verify, not to drop an engine.
* Flakiness. The policy is no retries locally and at most 1 retry in CI, and a case that only passes after a
  retry is listed in the job summary. A hidden flake is worse than an occasional red, because the next real
  defect gets written off as "it wobbled again".

This lane differs on purpose in 2 ways: every run uses a temporary database instead of the development one,
and it starts its own 2 services instead of asking the reader to stop the development server first. Same
reason both times - it runs on the machine somebody is using, and sharing any piece of state would collapse
"the test is red" and "my data is broken" into the same message, which is the last thing a test lane should
cause.


One more boundary, learned from a person reporting a bug: **putting a credential in the cookie jar is not
the same as earning one**. Almost every case in this lane injected a ready-made credential, so the stretch
of road after a credential is earned - which step the screen should move to - was never walked, and a render
loop that only appears when somebody really presses the confirm button lived there. The question that
decides whether a case belongs in this lane is therefore: **is this failure only visible once the screen is
actually running?** When it is, the case has to include how the person reaches that step, not just the end
state it lands on.

### The connection path is a protocol constant, not an environment variable

The path only works when the client, the development proxy and the server all agree on
it, so 3 sides each reading 1 configuration file forks sooner or later, and the symptom
of that fork is a page stuck on "connecting" forever while each of the 3 sides looks
correct on its own. Nor is it a tunable parameter: changing the path means the client
and the server change it together, and that is itself 1 protocol decision. So it has
exactly 1 source, `WS_PATH` in `shared/protocol.ts`, and `tests/config.test.ts` asserts
that the development proxy uses that same value.

### Configuration loads through Node's native env-file mechanism, no dotenv

1 more dependency buys "load several files" and "interpolate values", neither of which
is used here, and the price is that everyone after us has 1 more thing to understand,
and it hides the fact that nobody was loading `.env` in the first place - which is
exactly why 3 settings never took effect from beginning to end. The degradation when
loading fails has to be explicit: an empty string counts as unset, otherwise you
assemble half a URL and what it reports is a connection failure, not a configuration
error.

### The source carries no comments

Design judgements land in this file, in PROTOCOL.en.md and in the commit messages.
Comments forking away from the code is worse than no comments, because the reader cannot
tell which of the two is true.

### Tool output and CI speak English, and so do test titles

The language boundary follows who reads a thing, not who wrote it. Anything read top to
bottom in a terminal or a CI log is English: commit messages, the CI configuration, what the
checkers say in their own voice, and test titles. Anything read as a specification or as
product content stays Traditional Chinese: the 6 product documents, the product's own output
(the join announcement, the rejection labels), and the data inside tests (member names,
message texts, the log patterns a test parses).

A test title is the least intuitive item on that boundary: it is a specification that gets
printed in rows in the CI log. With titles in English, the role of "the Chinese
specification" moves to the documents, and the Chinese left inside a test file is data, not
narration.

The price, stated plainly: when a checker catches a Chinese term, the log shows an escaped
code point rather than the word, because the log as a whole has to stay ASCII. To read the
original, put `TELL_TEXT_UNICODE=1` in the environment and run the same command. That second
reading is for the person editing the line, not for CI.

### Every kind of information has 1 home, and documents cite no commit hashes

State lives only in STATUS.en.md, protocol meaning only in PROTOCOL.en.md, everywhere
else gives a link and does not repeat the content. Duplicating 1 copy means 2 places to
keep in sync, and syncing across commits does not happen in practice.

The reason for not citing hashes is structural: a hash marks a position in history, not
the content of history, and any single branch rewrite breaks the reference.
Traceability is carried by the commit messages - every commit says why, so `git log` is
the construction record. This rule is blocked by `scripts/check-text.mjs` in CI rather
than left to people remembering it.

### Document wording is held by a single glossary owned by a script

When one concept has 2 spellings, the reader spends effort checking whether they are
really 2 concepts. The mixing comes from bulk glyph conversion and the habits of many
hands taking over, not from judgement, so a script aligns it instead of self-discipline.
The glossary lives inside `scripts/check-text.mjs` and is maintained only there; this
file does not repeat 1 copy of the mapping table.

The simplified-character check uses 1 character set produced by reverse lookup through
a conversion library, not a hand-copied list - the hand-copied list left out 1 character,
and that was noticed only after it had slipped past the check. The set admits only
characters that map to exactly 1 traditional form. It deliberately does not touch the
1-simplified-to-many-traditional cases (where the same 1 simplified character has to be
written as the character meaning "dry" or the character meaning "to do", depending on the
word), nor the traditional variant pairs (2 spellings of the character for "curtain", and
2 spellings of the character for "to travel"), because getting those right depends on the
meaning of the word and is not a verdict a script should be handing down. The set, the
allowlist and where they come from are written up in `scripts/simplified-chars.json`.

### The room is chosen at the upgrade, not carried by `hello`

The protocol has 2 places to put "which room do I want": the upgrade URL, or the 1st `hello` after
the upgrade. The URL won, because the 2 facts admission needs (who this is, which room is wanted)
are both present at that moment - the credential is a cookie and the browser sends it during the
handshake. Carrying the room in `hello` instead would mean adding a connection to a room's broadcast
set, waiting for `hello` to decide whether it may stay, then removing it and emitting a leave notice
to cover the tracks; inside that window, a connection that was never admitted is receiving that
room's messages.

The cost is stated rather than skipped: a URL is earlier and harder to change from inside a program.
A client that wants a different room has to reconnect, so "switch rooms on the same connection" is
not possible. That is the wanted behaviour, because changing rooms should re-run admission instead
of quietly retargeting a connection that was already permitted.

### 1 hub per room, with a registry instead of rewriting the hub

The hub's (`server/hub.ts`) interface is "the broadcast, presence and history of 1 room", and after
rooms that sentence is still true. So the room phase did not turn the hub into something that manages
many rooms; it added a `handle -> hub` registry. The hub's dimension is untouched and the 64 existing
hub tests still stand.

That choice concentrates the complexity in 3 places, all in the registry: health has to total across
rooms (`members` and `connections` are sums, `rooms` counts the live ones), the heartbeat has to sweep
every opened room, and deactivating a room is the registry's job - show the reason inside, remove the
people, forget the room.

Forgetting is deliberate, and worth separating from an emptying: the registry does not drop a room
when its last person leaves, because each room's history and restart token are long-lived state and
closing then reopening would buy 1 extra full redraw for nothing. Only deactivation removes a hub.

### A write that fails costs 1 record, not everybody's connection

An end-to-end suite had the server and the test process open the same SQLite file, and what that
exposed was not a slow feature but **the whole process dying**: announcing that somebody left needs 1
sequence number written, the write threw `database is locked`, the throw came out of a socket close
handler where nothing caught it, and every room on that server dropped every person in it. 1 lost record
in 1 room was amplified into a site-wide outage.

The decision has 3 layers, all following 1 principle - the cost should land on the thing that actually
failed. Bookkeeping writes (a visit, an announcement, the heartbeat sweep) log 1 line and skip that
step. When the decision itself cannot be made (admission cannot read what it needs), only that 1
connection is closed, with 1011, and every other connection is untouched. Only a startup failure is
allowed to end the process, because at that point there is nobody to harm.

The same reasoning sets the lock wait at 500 milliseconds rather than longer: writes through
`node:sqlite` are **synchronous**, so waiting on a lock stalls the whole process event loop - "how long
do we wait for the lock" is really "how long do we freeze everybody". 500 ms absorbs the normal brief
contention (another process holding the file open to look at it, or a millisecond-scale write) while
keeping the worst case under half a second.

The cost is written here because it is not free: when the database really is broken, a user sees 1
announcement missing, or their own visit never listed, rather than a clear error screen. This choice
keeps other people connected and leaves the anomaly to the log and the health endpoint. That is
availability ahead of integrity, and there are situations where the opposite is right - which is exactly
why it is recorded instead of being treated as obvious.

### Signing in is the door to every room; anonymous connections have no exception left

The protocol carried 1 transitional rule: an unsigned-in connection could still enter the system room,
because at the time no part of the interface offered a way to sign in and closing everything would have
locked people out of the only path to signing in. The phase that shipped the home page deleted that
exception. What remains is not a preference for being stricter but a concrete consequence: while any 1
room can be entered anonymously, "the room list belongs to the account" has a hole that can be walked
around, and presence, history and invitation seats all have to handle 2 kinds of identity at once.

3 points of the resulting contract are worth writing down: a broken credential, a signed-out credential
and no credential answer with the same `sign_in_required` (the difference is not leaked); the `?room=`
default decides only "which room if none was picked" and is no longer a passage right; and signing out
now closes the room instead of downgrading the same connection to anonymous - otherwise a user believes
they signed out while the room keeps broadcasting to them.

The cost is stated too: development and testing can no longer "open a tab and be in a room", so the
end-to-end suites now **write the credential into the database the server is about to open** rather than
loosening a rate limit or leaving a test-only back door. The verification flow keeps its own end-to-end
coverage.

### A password is mandatory, and the door is the room rather than the verification step

The `passwordSet` field has been in the responses since accounts landed, but nothing anywhere enforced the
"somewhere you must set a password" sentence: an account that had only ever used a code got a credential,
read its own session state, chose a nickname, and was then admitted as an ordinary account. The documents
described 2 account states; the database held 3.

Landing the rule offered 2 places to put it: the verification flow (force a password as soon as the code
passes) or the room door (no password, no entry). The door won. That 1 verification step means exactly 1
thing - "this mailbox address is yours" - and bundling a password into the same request means the half most
likely to fail (a password too weak, refused) teaches the person that mailbox verification is unreliable,
which is the last path that should end in that conclusion. At the door, the verification answer stays
simple and the interface merely learns 1 more fact, "a password is still missing", and decides what to
render.

Ordering the steps in the interface is not enough on its own: an interface can be walked around by calling
an endpoint directly or by opening a connection from another entry point, and the standing rule here is that
the server says no. So both doors report the same code, `password_required`, and it is in
`TERMINAL_REJECT_CODES` - asking again does not change the answer, so a client takes the person to set a
password instead of reconnecting.

The 2 costs, both written down:

* An existing account is refused the next time it arrives. Accounts activated by code before this rule and
  never given a password (including the ones a development database still holds) cannot enter any room until
  they set 1. The home page puts that step before choosing a name, so a refused person sees a form rather
  than an error message.
* 1 condition enforced by 2 doors can drift. What holds them together is 1 end-to-end case that takes the
  same passwordless credential to the real-time connection and to a room endpoint, requires both to refuse,
  and requires both to admit after the password is set. A suite that tests only 1 door keeps passing while
  the other one is broken.

### A too-long room name is refused, not shortened

Member names use "cut it down if it is too long", because a nickname is a display label and a shorter
one is merely uglier. The 1st version of room names reused that same rule and produced 2 bugs: the cut
happens **before** the length check, so the 32 code point limit was dead code, and the name a user
typed was silently rewritten, leaving 1 room in the list under a name nobody entered.

Room names are therefore **refused when too long**. The difference from a nickname is that a room name
is chosen by the owner and appears in a list other people pick from; after a silent cut, "where did the
room I just created go" becomes a half-day question, while a refusal costs 1 more keystroke. The price
is that the interface has to check up front with the same constant, otherwise the user learns the name
was too long only after pressing.

### An invitation and a visit are 2 different records

Admission decides whether entry is allowed and then writes 1 membership row, which made "walked in on
their own" and "named by the owner" look identical in the same table. Testing showed the crack
immediately: after a stranger entered and left once, the owner's invitation list contained somebody
they had never invited.

The membership table therefore carries an `invited_by`: only `invite()` fills it, a self-service entry
leaves it NULL, and `pendingInvites` lists only the former. The correct behaviour that follows is that
`uninvite` revokes an invitation and never removes somebody who is inside - cancelling an invitation
that never existed should not also edit a membership.

Both of the bugs in this phase were found by writing tests before endpoints, not by reasoning about the
design: the room-layer tests surfaced that deactivating returns a slot, the end-to-end tests surfaced
the invitation list being polluted by visits.

### Sequence numbers and restart tokens are per room, so ids need no room field

There are 2 ways to add rooms: keep 1 global sequence and tag messages with a room, or give each room
its own sequence. The second was chosen because it is the less misleading of the two: with a global
sequence, "I have read up to 8 in this room" becomes a number shared with every other room, and the
replay logic has to handle a gap that straddles rooms - a state that should not exist in the first
place. One sequence per room lets "how many did I miss" speak inside the range where the question has
meaning.

The cost is stated rather than skipped: a person in 5 rooms has no global message number, and
cross-room search, ordering and counting need their own indexes. This project has no such need today,
so the right time to build them is when the need arrives, not now paid for in a model that is harder
to get right.

It also settles whether ids must carry a room. Because every room draws its own random `epoch`,
`<epoch>.<seq>` cannot collide across rooms, so the client, the history table and the presence list
keep using the same id format instead of changing the wire format once more for the room dimension.

### The migration writes the old rows to a file, then rebuilds the table

The history table's primary key has to go from `seq` to `(room_handle, seq)`, and SQLite cannot alter a
primary key - the table is rebuilt. Since a rebuild is unavoidable, the old rows are exported to a
JSON file first, which downgrades "the migration was wrong" from lost data to something a person can
read back.

Its limits are written here because it is easy to oversell: the file lands in the same directory on the
same disk, so it guards against **this migration** going wrong and against nothing else, and it is not
a backup system. One more honest limit: an in-memory database (tests, and `:memory:`) has no directory
to write into, and that path says so in the startup log instead of reporting success.

### The device list shows a hash prefix, not a credential

The "which devices do I have" feature has 1 side effect that is easy to miss: the list needs
something that identifies a credential, and the laziest correct-looking choice is to use the
credential value, or a prefix of it, as that identifier. This project uses the first 10 hexadecimal
characters of the stored SHA-256 instead, because that one choice satisfies 3 requirements at once:
it is not reversible (a leaked list buys nobody a session), it is stable (reloading does not rename
the same credential), and it needs no new column (the hash is already stored).

2 decisions come with it. Handle comparison is **scoped by account**, so another account's handle
revokes nothing of yours and answers `{"revoked": false}` rather than an error - which also removes
the last reason to probe for handles, and the interface shows that sentence. And revoking the credential
in hand is allowed at the endpoint, with the answer carrying `current: true` to say the row asking is the
row being revoked - but the **list does not offer that action**, because signing out already does the same
thing and does it more completely, clearing the cookie along with it. Leaving a cookie that is guaranteed to
fail for the page to run into is not the path taken here.

### The 4 non-leaking choices inside password login

**3 failures share 1 value, and the missing 2 are padded.** A wrong password, an address nobody
registered, and an account that has no password yet answer identically; the last 2 still cost the
server 1 real key derivation. The price is that "nobody here" also spends the full cost of 1 real derivation - which is
what that path deliberately costs, not an accident - and what it buys is that response time is
not an enumerable list. Same reasoning as the verification endpoints refusing to say whether an address
exists - and worth more here, because a password is something an attacker is willing to keep trying.

**The attempt budget counts per account, so an attacker can lock a person out of their own account
for 15 minutes.** The trade-off is written down because it is real: counting per source instead
would first punish the users behind a shared exit address or a reverse proxy, and a distributed
guesser does not care about sources at all. The damage of a lockout is bounded (the window passes,
and a success clears the counter) while the damage of offline guessing is not. The bounded one was
chosen.

**Omitting `currentPassword` answers 403, not 400.** If an account that already has a password is
told "your request shape is wrong" for not carrying the old one, an attacker gains a probe without
ever guessing a password: watch the difference between 400 and 403. A malformed request and an
insufficient identity are 2 different facts, and here they are deliberately made the same fact to
anyone watching from outside.

**The administrator is named by the startup configuration instead of being requested through the
interface or handed to the oldest account.** The first is reproducible, testable, and can be written
down in a document; "the oldest account is automatically the administrator" leaves who holds the
highest permission in the system to something nobody decided, once data has been moved around. The
1st grant writes an audit row, because every later action by that role needs somebody able to ask
who gave it.

### The default origin allowlist means "this machine", not "http on this machine"

`Origin` is written by the browser from the page address and page code cannot change it, so the one
fact the allowlist can read from it is where the page was loaded from. The `localhost` and
`127.0.0.1` origins can only appear when the page really was loaded from a port on the user's own
machine, which makes trusting them the same judgement as trusting the http entries that were already
there - and "the same" understates it, since an http entry is plaintext on a shared network and an
https one is not. The https form is not a theory either: remote development tooling presents a
development port it forwards itself as `https://localhost:<port>`, and that is what was measured
inside a codespace. What the allowlist exists to stop is a page living on somebody else's machine,
and same-machine addresses do not change that.

`ALLOWED_ORIGINS` **replaces** the built-in list rather than extending it, and that stays deliberate:
a real deployment should carry 1 complete list instead of adding 1 entry to a development default and
assuming the rest of it disappeared. The price is that 1 settings file has to name both the
development and the external origins, which is why the codespace generation step writes out both
halves instead of assuming the built-in list is still in effect.

## 3. The 3 traps handled in advance

### React StrictMode double mounting

In development mode an effect runs 2 times, so the WebSocket opens and closes again. The
usual remedy is to lift the state machine outside the effect and keep it in a ref, but
that makes the 2nd mount reuse the connection state of the 1st: the 1st socket has
already been closed by cleanup, the state machine has scheduled a retry because of the
disconnect, and at the same time it receives the open event of the 2nd socket - the
symptom is a duplicate connection and one duplicate welcome frame. The choice is to
build a new state machine on every mount: the behaviour matches a real page reload, and
no special case has to be written for the double mount.

### A WebSocket is not governed by CORS

Any web page can start a connection to the server's port. Even when this is local
development only, the server still checks the `Origin` allowlist of the upgrade request,
because otherwise moving to the public network leaves a ready-made
self-inflicted denial-of-service surface.

### Automatic scrolling

When the user has scrolled up through history, new messages must not drag the view
forcefully back to the bottom. The rule is "scroll only when within 80 px of the
bottom". Without this rule nobody can read older content while somebody is talking, and
that is the most common and most irritating defect in a chat interface.

## 4. What we deliberately do not do

Why it is not done is written here; the protocol decisions that would have to take
effect first before any of it plugs back in are in ROADMAP.en.md, and neither side
repeats the other's content.

| What is left out | Reason |
| :--- | :--- |
| Signing in with a password | A one-time code already proves control of a mailbox; a password would import hashing, reset flows, lockout and breach handling as a bundle |
| Multiple rooms | 1 room already validates every path through the hub, the presence list and replay |
| Horizontal scaling | A single local process; the external state multiple instances would need is bigger than the whole project |
| Image and file upload | A different transport channel: uploads belong on HTTP, while ws carries only the pointer that locates what was uploaded |
| Read receipts and typing indicators | No effect on the architecture: add a message kind and throttle it |
| Editing and deleting messages | They need a versioning and permission model first, and neither of those is in the status quo |

## 5. Known limitations

These were kept on purpose, they are not omissions. "Not done" and "thought about it and
decided against it" look the same in the code; only writing them down tells them apart.

| Limitation | Trigger condition | Trade-off that accepts it |
| :--- | :--- | :--- |
| A very small number of messages may be duplicated after reconnecting | In 1 window only: disconnecting after sending while the history does not have the message yet (anything already in the history is never resent - see "A receipt arrives by 2 routes") | Duplicates are preferred over silently losing anything; resending costs nothing, de-duplication needs extra state. The value of this row is that it gets mistaken for a bug: the usual fix is to stop resending altogether, and that is the worse behaviour |
| Name suffixes consider only the members online right now | What still reaches this path is 2 cases: an account with no nickname yet, and a database that already held duplicates before registration existed | No mapping from `tempId` to a name to maintain, which avoids 2 classes of bug: stale entries and concurrent registration; accounts that do have a name no longer collide |
| Rows received before a restart can have colours that no longer line up with rows after it | The presence list renumbers everybody, and a row on screen is never resent | The name and the "is this mine" answer are fixed at receipt and stay right; only the colour is derived from the id as an index. Making colours line up across a restart needs a stable speaker key on the wire, which is the identity fingerprint the entry above refuses |
| A name that was registered elsewhere cannot be appealed for | 2 accounts want 1 name, or a name was already stored by another account before registration existed | The rule is that the name belongs to whoever holds the registration, and moving it needs an administrator who intervenes - that flow is not built. The refused side can always pick another name and is never stuck, and a room never shows 2 accounts under 1 name |
| A new verification does not invalidate credentials on other devices | A mailbox is briefly in someone else's hands and then taken back | Turning a new verification into a kick-everyone-out event pretends it is a password reset. Changing a password and an administrator reset do revoke the other credentials, but the "which devices do I have" list with its controls is still an unfinished feature rather than 1 flag |
| Whether the credential rides the ws handshake depends on the browser | A browser that does not treat a same-site WebSocket as same-site | The server has verification when it reads the header, and when it does not the connection is refused with `sign_in_required` exactly like a missing credential, with no extra error. The browser lane now drives that half on Chromium, Firefox and WebKit instead of leaving it to the end-to-end suite's hand-written header, so an engine that decides differently shows up as 1 red row rather than as an unknown |
| The server does no HTML escaping | If the client starts rendering with `innerHTML` | Doing it on both ends turns typing `&` into seeing `&amp;`. Keeping React text nodes is enough; change the rendering method and this has to be added back |
| Chinese still reaches the CI log | An end-to-end failure prints the server's own log, or an assertion diff carries Chinese data | That is product output and test data; translating it would mean changing the wording a user sees. Converging it needs bilingual product text first |
| History is retained only for the most recent 200 messages | The conversation outgrows the ring buffer | Keeping the retention bounded is what avoids designing a second pagination protocol |
| One public room | Always | 1 room is enough to validate the architecture |
| Source-based rate limiting stops working behind a reverse proxy | Deployed behind a reverse proxy | Doing it right means naming which proxy is trusted and forwarding the real source; a half version only buys false confidence |

1 constraint deserves a prominent place, because both the client and the server depend
on it at the same time: `clientMsgId` and `tempId` must match `ID_PATTERN`
(`[A-Za-z0-9_-]{1,64}`), which is another way of saying an id cannot be written in
Chinese. The 2 ids are not treated alike: a broken `clientMsgId` only reports
`invalid_type`, which does not say whether the id or the whole message is at fault,
while a broken `tempId` has its own `invalid_temp_id`. The case actually hit this round
was a non-ASCII `tempId` - the server did answer with an error, but the connection then
stayed open until the hello timeout, so from outside it reads as "cannot connect" rather
than "the id was rejected".

## 6. Version control conventions

* **Write `.gitignore` before running the 1st commit.** `.env` gets read, so one
  accidental commit means cleaning history. The ignore rules also block command dumps in
  the root directory: a file made by `git log > log.txt` is 1 step away from 1 pass of
  `git add .`
* **1 commit per step that can be accepted on its own.** `git init` alone is not
  tracking - if it ends up as 1 commit that "adds the whole project", that is the same as
  having no history.
* **Commit messages say why, not only what was done.** Once this file retired its own
  predecessor, the trade-off reasons left in history are the only source of traceability.
* **Pushed history is not rewritten.** If a rewrite really is needed (a text fix across
  all branches, for example), every positional reference has to be re-aligned in the same
  pass - documents citing no hashes exist precisely so that such a rewrite does no
  damage.
* **Commit messages are always English, always ASCII.** The documents are for Chinese
  readers, while code identifiers and the wire format are English already; messages are
  English because people quote them and tools read them. The price is that a message
  cannot quote the wording shown on screen, so it cites the identifier
  (`server_closing`) together with a link to the protocol document. The rule is stated as
  "must not contain non-ASCII" rather than "use English where you can": the second one
  needs a judgement about the situation every single time, and judgement is what fails
  when someone is in a hurry.
* **Documents exist in 2 languages, and the English version is a derived work.** This is
  a willing exception to "every kind of information has 1 home", so the reason goes on
  record: 1 set of judgements that only one language can read keeps half the readers out
  of the trade-offs. The exception holds only on the condition that the two copies cannot
  fork in silence, so the English version carries a source fingerprint and checks guard
  it: a fingerprint behind the source is blocked, section and table-row counts that
  disagree are blocked, Chinese text or expired numbers inside an English file are
  blocked. The fingerprint is recorded in the mapping table rather than inside the
  document, which is the same 1 reason documents cite no commit hashes - a positional
  marker is not content, and it goes stale in silence. Machine translation output is not
  committed, for the same reason as bulk glyph conversion: a batch tool may produce a
  suspect list, the judgement is a person's job, and this project has precedent for that.
* **Licensed MIT.** The intent of this project is for people to read and understand the
  trade-offs and take it away to modify, and copyleft obligations do not help that intent.
