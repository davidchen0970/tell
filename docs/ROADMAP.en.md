# tell - What comes next

<!-- Derived work: docs/ROADMAP.md is the authoritative version. -->

This file holds 2 things: the acceptance checks that only a person can do, and the
protocol questions that 3 features have to settle before any code is written.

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

None of the 3 features is much work in the source; the real cost is that each one changes
assumptions already written into the protocol. The order is persistence -> multiple
rooms -> accounts, and the last of the 3 comes last because it overturns the premises of
the first 2.

### Message persistence

What already exists is real: `server/history.ts` is already an interface of 6 methods,
and swapping in another implementation does not touch the hub.

What has to be settled first is **whether sequence numbers continue across restarts**.
The protocol currently states that "in-memory storage resets the sequence numbers to zero
after a restart", and the message id is `<epoch>.<seq>` with a randomly generated `epoch`
on every start - both of these 2 designs rest on the premise that "a restart means a
different instance".

| Option | What you get | The price |
| :--- | :--- | :--- |
| A: sequence numbers continue across restarts | The real meaning of persistence: replay still works after a restart, so clients do not have to redraw everything | The encoding semantics of the id have to be redefined; the sequence number becomes a counter that itself must be persisted, and incrementing it and writing the message have to land in the same transaction; all 3 rows of the replay decision table in PROTOCOL.en.md have to be rewritten |
| B: keep resetting to zero and store only the content | Not 1 line of the protocol changes, and content stops disappearing on restart | After a restart every client redraws everything, so in the restart scenario the replay mechanism is effectively disabled; what is saved is content, not traffic |

B is the natural extension of the current state, but it narrows the value of persistence
to the single item "do not lose history". This is a choice a person has to make; it should
not be settled by default while writing code.

The tests that would be deliberately changed (not fixed in passing):

* the 3 cases about message id encoding in `tests/protocol.test.ts`
* the 5 cases about the history window in `tests/hub.test.ts`, plus the one that reads "a
  different epoch means another server instance, switch to the full history"
* the case in `tests/socket-machine.test.ts` that reads "when the server has changed its
  epoch the client still reports its own cursor, and the server decides to fall back to
  the full history"
* the case in `tests/e2e/room.test.ts` that reads "after reconnecting, only the part that
  was not received is replayed"

Change PROTOCOL.en.md first and then the code, otherwise the tests go red first, and
a red test cannot tell you which side is the correct one.

### Multiple rooms

The hub currently holds only 1 Map keyed by socket, with no room dimension. "Group by
roomId" describes a data structure, not the full amount of work. 4 things have to be
decided before starting:

1. Whether `hello` carries a room identifier, and whether requesting 1 room that does not
   exist is rejected or creates it automatically.
2. Once the presence list becomes per-room, the field semantics of `welcome` and `members`
   change with it - that is a protocol change, not an internal refactor.
3. Whether the rate limit is counted per connection, per room or per identity. The current
   behaviour is that every connection is independent, and that choice is pinned by the
   case "the rate limit is computed independently per connection" in `tests/hub.test.ts`.
4. Whether the sequence number is global or 1 per room. This decides the id encoding, it
   pulls on item 1 in both directions, and it is directly related to option A of the
   persistence decision above.

### Accounts and trusted identity

3 of the current decisions take "there is no trusted identity" as their premise, and
adding accounts flips all of them at once:

1. `tempId` is not a credential - which is why nothing that could serve as a credential is
   stored in localStorage.
2. The same person opening 2 tabs counts as 2 members.
3. Name suffixes look only at the members online right now, and a name is released once
   everyone who held it has left.

Item 3 is pinned by 3 cases, and item 1 has a case that covers localStorage being
unavailable; **item 2 is currently pinned by no test at all**, so changing it will not
turn anything red and you have to add 1 yourself.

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
7. **Branch workflow and merge strategy.** 1 branch per feature is a stated intent, but
   the mechanism has not been built. 3 things need deciding: the check rule for branch
   naming, the merge method, and main branch protection. 1 of the 3, the merge method,
   comes with 1 constraint: a squash merge compresses the several paragraphs of trade-off
   reasoning inside 1 feature into 1 paragraph, and the historical value of this repo lies
   precisely in those paragraphs, so it is not among the options. All 3 need a remote to
   exist before they have anywhere to land.
8. **Review the cost of keeping 2 copies regularly.** The basis for the judgement is
   simple: if several cycles in a row all require `docs:stamp` to legalise a translation
   that has fallen behind, then the assumption that "two copies are affordable" does not
   hold in reality, and what should be done is to narrow the bilingual scope (keep the
   README in 2 copies only, for example) instead of continuing to push the red light
   further back.
