# tell - What comes next

<!-- Derived work: docs/ROADMAP.md is the authoritative version. -->

This file holds 2 things: the acceptance checks that only a person can do, and the
protocol questions that 2 features have to settle before any code is written.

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
      bar moves from the lost-connection state, through the reconnecting state, back to
      ready, with history filled back in and in the right order.

## 2. Protocol questions to settle before code

Neither of the 2 remaining features is much work in the source; the real cost is that each
one changes assumptions already written into the protocol. The order reversed this round to
accounts -> multiple rooms: once every room requires a login, a finished room feature would
have no way to be accepted at all, and the previous ordering therefore stops holding.

### The product shape that is settled (not implemented)

The 6 lines below are decisions, not a to-do list. Do not quietly change them while coding:
change them here first, and move each one into DECISIONS in the phase that delivers it -
this file is filed by shelf life, and the semantics of protocol fields do not live here.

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

### The 4 multiple-room questions still open

1. How a private room admits people: the owner invites named accounts, or anyone holding the
   room identifier gets in. The first needs a member list and invitation endpoints, the second
   needs 1 unguessable identifier, and they are different data models.
2. Where the 1 existing single history goes: merged into a public room produced by renaming the
   administrator's room, or kept in place as the 1st room with its sequence space intact. This
   decides whether the move touches sequence numbers, and whether the "a restart does not wipe
   history" acceptance check has to be redone.
3. What the people still inside see at the moment a room is deactivated. The current protocol
   has 1 close reason, and distinguishing them is a protocol change.
4. The cap on rooms per account and members per room. A resource with no cap has no usable
   refusal code at the protocol layer.

3 of the 4 questions that used to be listed here are still open, they just moved: whether
`hello` carries a room identifier, what `welcome` and `members` mean once presence is per room,
and whether the sequence number is global or 1 per room. The first 2 are the room phase's
protocol change list; the 3rd decides the id encoding and has to be answered together with item
2 of this section. The rate limit already has a direction: count per identity, because an
anonymous connection is no longer the normal case - that choice is currently pinned by the case
"the rate limit is computed independently per connection" in `tests/hub.test.ts`, so changing it
means changing the test and its reason together.

### Putting a verified identity in front of the interface

The credential and the room semantics are done: passing verification issues 1 httpOnly cookie,
several connections from one account count as 1 member in the room, and the presence list
carries 1 `verified` field. Of the 3 decisions that took "there is no trusted identity" as their
premise, items 1 and 2 have been rewritten accordingly in DECISIONS and item 3 is kept as it was
on purpose. 3 pieces of work remain:

1. The interface has no entry point at all: requesting a code, entering it, and signing out can
   only be called from a terminal today, and `verified` has no visual representation. Once
   accounts land, what belongs here is sign in, register and set a password - and it is phase 1
   work either way, because otherwise every later phase has nothing to click.
2. Name ownership: a verified account does not own its name, because the "rename" action does
   not exist yet, and half-building it would strand an account that grabbed a name forever.
3. Revocation: there is only "sign out of this 1 credential", not "show me my devices".

The trade-offs for items 2 and 3 sit in the known-limitations table of DECISIONS; read those
2 rows before touching either.

## 3. Maintenance loose ends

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
