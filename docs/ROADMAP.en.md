# tell - What comes next

<!-- Derived work: docs/ROADMAP.md is the authoritative version. -->

This file holds 3 things: the defects that have been found and where they ended up, the acceptance checks
that only a person can do, and the protocol questions that 2 features have to settle before any code
is written.

The items already decided against, with their reasons, are in
[DECISIONS section 4](DECISIONS.en.md); the limitations kept on purpose are in
[section 5](DECISIONS.en.md); neither of the two repeats the other's content, they only
point at each other.

## 1. Acceptance checks only a person can do

The criterion is "needs a real browser or real perception", not "not automated yet".
Walk every item once whenever anything touches the connection, identity or optimistic
updates.

* [ ] 2 different browsers exchanging messages, with no stutter in either direction by
      feel, and a spot check that the round-trip time is below 100 ms.
* [ ] Reloading the page keeps the same identity (`tempId` and the nickname live in
      localStorage).
* [ ] In the browser's network panel, not 1 message is visible that shows as sent without
      being confirmed by the server.
* [ ] 1 complete observation of disconnect and reconnect, done in the browser: the status
      bar moves from the lost-connection state, through the reconnecting state, until it is
      gone, with history filled back in and in the right order.

Half of 2 of these 4 are now driven by the browser lane instead: that a message sent from 1 page
**arrives** at the other (stutter and round-trip time stay human), and that after the server is
killed and started again the old message is on screen **once** and the connection still carries a
new one. The item above says "until it is gone" rather than "back to ready" because the
implementation removes the whole status bar once the connection is ready, so there is no
"connected" state on screen to wait for. The remaining 2 stay human only: identity surviving a
reload means seeing the 2 values in local storage, and "nothing shows as sent without the server
confirming" needs network events, which this lane keeps as a trace on failure rather than turning
into an assertion.

## 2. Protocol questions to settle before code

Neither of the 2 remaining features is much work in the source; the real cost is that each
one changes assumptions already written into the protocol. The order reversed this round to
accounts -> multiple rooms: once every room requires a login, a finished room feature would
have no way to be accepted at all, and the previous ordering therefore stops holding.

### The product shape that is settled, and its implementation status

The 14 lines below are decisions, not a to-do list. Do not quietly change them while coding:
change them here first, and move each one into DECISIONS in the phase that delivers it -
this file is filed by shelf life, and the semantics of protocol fields do not live here.

This section used to be labelled "not implemented", which stopped being true, so it now states the
status item by item.

**Implemented and tested**: all 14 items. That covers creating and deactivating rooms with invitations
(data kept), the 3 admission modes, caps with their refusal codes, showing the reason inside a room before
removing people, 1 sequence and 1 restart token per room, exporting the old history before rebuilding,
signing in as the door to every room (a broken credential, a signed-out one and no credential all answer
`sign_in_required`), the nickname carried by the account, and the home page itself. Item 3's "public or
private" is realised by the 3 values of item 7. The quick start and tutorial passages that promised "open
2 tabs and you will see each other" now say "2 different mailbox addresses".

**The forced conversion in item 1 has landed, at the room door**: an account with no password is answered
`password_required` by the real-time connection and by the room endpoints, so the 3 account states collapse
into 2. The cost is recorded in DECISIONS - an account activated by code before this rule, never given a
password (including the ones this development machine still holds), has to set 1 before it can enter a room.

1. Accounts with passwords: the password is the everyday login, the one-time code retreats to
   activation and reset. An existing verified account has to set a password the next time it
   logs in with a code, and that transition needs an end date - 3 account states must not
   coexist forever.
2. There are many accounts, and each account can create and delete its own rooms.
3. Every room is public or private, chosen when it is created.
4. Deleting means deactivating; the data is kept forever, and the protocol offers no erase.
5. Entering any room requires a login, and a person who is not logged in gets 1 page: sign in
   or register. The original premise of "open the page and talk" ends here, and the quick start
   and the walkthrough passages about "open 2 tabs and see each other" have to change with it.
6. The 1st administrator is named by an environment variable read at startup; later promotions
   are performed by an existing administrator.
7. A room has 3 admission modes, chosen when it is created: `public` is listed on the home page and
   any signed-in person may enter, `link` is unlisted and the handle is the permission, `invite` is
   unlisted and only the named list may enter. The earlier "public or private" therefore expands
   into these 3 values - 2 switches would leave 1 combination nobody can describe, 3 values cannot.
8. Public rooms are listed on the home page for anybody to pick, and the home page is also the sign-in
   page: a person who is not signed in sees no room list at all.
9. The existing single history is cleared and rooms start fresh - no move, and no preserved "old
   lobby". In implementation the old rows are **exported to a file before the clear**, because the
   history table's primary key has to gain the room dimension and SQLite cannot alter a primary key -
   the table is rebuilt either way, so the old data leaves behind something that can be read back. That
   file guards against a wrong migration, not against disk loss (it sits on the same disk), and no
   document should describe it as a backup system.
10. An account may hold 20 **active** rooms and a room may hold 50 members; an owner is never subject
    to their own room's member cap. Testing surfaced 1 side effect: deactivating returns the slot, so
    "deactivate then reopen" really does allow 1 more room. That is accepted here because it is
    reversible and the owner could reach the same result anyway.
11. The moment a room is deactivated, the people still inside are shown the reason and then removed.
    The protocol carries 1 close reason today, so this needs a new field.
12. Reactivating a deactivated room whose name somebody else took in the meantime is refused with
    a request to rename, rather than taking the name back by force.
13. The sequence space and the "the server restarted" token both become **1 per room**: re-entering
    the same room tells the client accurately that this room restarted, and rooms do not interfere.
    This is a protocol change and lands together with the sequence split - it cannot be done twice.
14. The order is **sign in first, then choose a name**, and the name belongs to the account: the same
    account keeps its name across browsers, so "rename" becomes 1 entry in account settings instead of
    a step repeated on every entry. This overturns today's assumption that a name is a display label
    living in a browser, which is why it lands in the same phase as the home page - there will be no
    half-committed intermediate state.

### Nothing about the room phase is undecided any more

The 2 questions that were listed here are closed by items 13 and 14. What remains is implementation
and migration only, and that makes the real risk plain: it is the single act of splitting the
sequence numbers and the restart token at the same time, whose symptoms show only on reconnect, so
it has to land with its tests and its documents in the same phase.

3 of the previous 4 questions converged, and 1 of them converged differently than expected, which is
written down so the documents and the code cannot drift apart: the room identifier rides on the
**upgrade URL** (`/ws?room=...`) rather than inside `hello`, presence is 1 list per room, and the
**rate limit still counts per connection - it was not changed to count by identity**. The 1st 2 are
this phase's implementation result; the 3rd is still an open decision and is pinned by the case
"the rate limit is computed independently per connection" in `tests/hub.test.ts` - changing it means
changing that test and its reason together, not changing it as a side effect of a protocol edit.

### Putting a verified identity in front of the interface

The credential and the room semantics are done: passing verification issues 1 httpOnly cookie,
several connections from one account count as 1 member in the room, and the presence list
carries 1 `verified` field. Of the 3 decisions that took "there is no trusted identity" as their
premise, items 1 and 2 have been rewritten accordingly in DECISIONS and item 3 is kept as it was
on purpose. 3 pieces of work remain, and the 2nd has since been done:

1. The entry point exists: requesting a code, entering it and signing out are all done from the
   verification block at the top of the page, and `verified` is visible. What accounts will grow in
   that same place are the 3 groups of fields for signing in, registering and setting a password -
   not a 2nd entry point beside it.
2. ~~Name ownership: a verified account does not own its name.~~ **Done**: a name is now registered, and
   1 name belongs to 1 account at a time. Renaming is a write that can refuse (`409 name_taken`) and the room
   page says so instead of looking like it worked. The trade-offs (no unique index, no reclaiming or
   transfer) are in the DECISIONS entry "Ownership of a name is registered at the account layer", which also
   replaces the known-limitation row that used to describe this as missing.

3. Revocation: the list shows which credentials the account has (a handle, when it was made, how many
   days are left, and which row is the one in hand), and any of them except the one in hand can be
   revoked. What is missing is "which machine is this row", because the protocol never recorded that.

The trade-offs for items 2 and 3 sit in the known-limitations table of DECISIONS; read those
2 rows before touching either.

## 3. Defects found and where they ended up

All 3 of these were reported by a person or came out of the browser lane, not from speculation, and each says
how far the cause has already been narrowed. 2 are fixed; the 3rd has 1 of its 2 routes closed and is still
open. And 1 of the causes recorded here at the time was a wrong inference - the corrected account is kept
below, because that inference is what kept the defect open.

* A message that was stored and receipted can be sent a 2nd time after the server restarts. **1 route into it
  is closed, the symptom is not** - still being chased. What was fixed: the cause really was inside the state
  machine, not in the layer around it: a receipt reaches the client by 2 routes - a
  `chat` frame while the connection is up, and the same row arriving inside the `welcome` replay after a
  reconnect, carrying the same `clientMsgId`. Only the 1st route claimed the receipt, so a receipt delivered by
  the 2nd left the record sitting in the not-yet-sent list, where the reconnect handed it out again - which is
  how the room and the store each gained a 2nd row (1 `clientMsgId`, 2 sequence numbers). **The inference
  recorded here at the time was wrong, and instructively so**: the state machine had been ruled out by tests
  proving that an acknowledged message is not resent once its receipt lands, but those tests exercised the 1st
  route only. Proving 1 route correct is not proving both routes correct. Why it appeared only when several
  pages and several files ran together is explained by the same thing - the disconnect has to land inside the
  very short window before a receipt is delivered, and more concurrent connections means more attempts at
  that window. What guards that route is a state-machine case claiming a receipt that arrives by way of replay.

  What is still open: with that route closed, the restart browser case still shows the same sentence twice
  occasionally (so far only on Firefox, not every run) on the page of the person who was merely watching
  it. A bystander seeing a sentence they never sent appear twice points at the sentence being accepted
  twice rather than at the screen drawing 1 row twice - though that is not yet confirmed from the store,
  which the browser lane cannot read. So the next step is a probe at the end-to-end layer: send, wait for
  the receipt, restart, reconnect, then count how many rows share that 1 clientMsgId. Until then the case
  deliberately asserts "nothing vanished" instead of "exactly once", in the form that prints every copy it
  finds, so the evidence lands in the log on the day the 2nd route is closed.

* ~~Restarting renumbers members, and old messages change owner with them.~~ **Fixed, in 2 halves**. On the
  server: history records a long-term identity reference **kept at the server only**, and a replay resolves it
  per reader into a token they understand - the id the presence list gives that person if they are in the room,
  otherwise a stand-in that cannot collide with one - so no field was added to the wire and no comparable
  long-term fingerprint either. On the client: rows already on screen are never resent, so "is this mine" is
  now computed once at receipt by the state machine and stored on the row instead of being derived from the
  current id at every render - without that half, Firefox still moved somebody else's sentence into your
  bubble. Trade-offs and the degraded case are in the DECISIONS entry "History keeps a server-side reference
  and resolves it per reader"; what guards this are the presence-list tests, the state-machine tests, the
  end-to-end restart case and 1 browser case that a restart must not move somebody else's sentence into your
  own bubble.

* ~~After typing the verification code and pressing its confirm button the page did nothing at all, and
  never reached the password step.~~ **Fixed**. The whole credential chain was healthy: the server issued the cookie, the
  browser stored it, and `/verify/session` honestly answered "verified, no password yet". What was broken
  was the page itself. The callback that announces "signed in" is rebuilt by its parent on every render and
  sat in an effect's dependency list, so finishing the code started an unbounded self-refresh, and each
  refresh cancelled the session read still in flight - the answer that would have moved the page forward
  could never land. The person watching got no error and no progress, just a screen that would not move.
  **Why every test missed it**: the other browser cases drop an already-earned credential straight into the
  cookie jar, which steps over exactly the part that broke - what happens after a credential is earned -
  and the end-to-end lane does not render anything. There is now 1 case that really requests a code, really
  types it, and asserts the loop as a number (a settled page reads its session a few times), which is the
  only form this defect can be caught in.


## 4. Maintenance loose ends

Ordered by "leaving this out makes the 2 sections above harder":

1. **Create a remote repository and push.** The number of remotes is in STATUS.en.md.
   Before anything is pushed, every commit exists in 1 copy only, and branch protection is
   not even possible yet.
2. **Protect the main branch.** This needs a remote before it can be switched on; the
   checks are already in CI, what is missing is only "red means it cannot be merged".
3. **Automated dependency updates.** Dependabot or Renovate, one of the two. This project's
   production dependency set is small (the count is in STATUS.en.md), so the value of
   turning it on is mainly that the workflow itself can be verified regularly, not the
   time saved watching security advisories.
4. **The 1st tag and a change log.** The current version number and tags are in
   STATUS.en.md. The suggestion is to cut the 1st tag when the persistence protocol
   decision lands, so that a version number corresponds to "the protocol is stable" rather
   than "I committed something again".
5. **Pre-commit checks.** Type checking and the unit tests only - those 2 are seconds
   apart, which is worth blocking on at commit time; the end-to-end suite stays in CI,
   because running it before every commit is what makes people start using
   `--no-verify`.
6. **A suspect list for the one-to-many glyph cases.** The simplified-character check now
   uses a character set produced by reverse lookup through a conversion library (2732
   characters, see `scripts/simplified-chars.json`), and it catches the characters that
   should not appear in traditional Chinese in the first place. What it cannot catch is the
   1-simplified-to-many-traditional class: the same 1 simplified character that has to be
   written as different traditional characters depending on the meaning of the word. The
   one that becomes either the character for "dry" or the one for "to do", the one that
   becomes the character for "after", and the one that becomes either the character for
   "annotate" or the one for "pour" are all of this class. That 1 class can only ever produce
   a suspect list to be judged place by place, and it is exactly where a global replace has
   gone wrong 2 times: the word for "injection" was rewritten using the annotate variant of
   its first character, and the word for "account" was rewritten using the ledger-shell
   variant of its first character. This kind of wrong character is harder to spot than a
   missing one: every character involved is a legitimate traditional character and the
   resulting word still reads like a word. The approach is to use the s2t reverse lookup of
   opencc to list every suspicious place, and the script is allowed only to output the
   list, never to edit the files.
7. **Branch workflow and merge strategy.** 1 branch per feature is in use: mailbox
   verification and the credential each got their own branch. The machinery does not exist
   yet, and 3 things have to be decided: a naming rule to check branches against, the merge
   method, and main-branch protection. The merge method carries 1 constraint: squash-merging
   collapses the several trade-offs inside 1 feature into a single paragraph, and the value of
   this repository's history lives in exactly those paragraphs, so it is not an option. All 3
   need a remote before they can land anywhere.
8. **Review the cost of keeping 2 copies regularly.** The basis for the judgement is
   simple: if several cycles in a row all require `docs:stamp` to legalise a translation
   that has fallen behind, then the assumption that "two copies are affordable" does not
   hold in reality, and what should be done is to narrow the bilingual scope (keep the
   README in 2 copies only, for example) instead of continuing to push the red light
   further back.
9. **A real mail transport.** `server/mailer.ts` currently has 1 implementation, the one
   that prints the code to stdout, and asking for another transport refuses to start rather
   than pretending. Wiring a provider is its own piece of work: credentials, retries, and
   what "failed" means once the code is already stored.
10. **The checker rules have no regression tests.** The 4 scripts are validated by hand
   today: plant 1 landmine, watch it report, clean it up, watch it go quiet. That is how
   the 2 false positives fixed this round were confirmed as well. Making it repeatable
   needs the checkers to accept a target file first; until then a test could only scan the
   whole repository, and its result would drift with the content.
11. **Interface components have no render tests.** What changed this round is which row
   appears in which state, and it was verified by rendering the component to a string once
   per state and then throwing the script away - the test pattern is `tests/*.test.ts`, so a
   file containing JSX is outside it. There are 2 ways to close this: widen the pattern to
   include `.test.tsx`, or bring in a DOM environment. Whichever comes first lands the 1st
   component-level test, so one of them eventually gets picked.
