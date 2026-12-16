# Manual operation walkthrough

This page is only about operating the thing: how to bring the development environment up, how
to see the room rules with your own eyes, and how to walk through account verification by hand
while the interface has no control for it. Protocol details are in [PROTOCOL](PROTOCOL.en.md),
reasoning in [DECISIONS](DECISIONS.en.md), current numbers in [STATUS](STATUS.en.md). Starting,
stopping and the errors you will hit are here.

## 1. Starting the development environment

### What you need

* Node 24 or newer: `node -v` must report 24 or above, because history and credentials live in
  SQLite through the built-in `node:sqlite`.
* Dependencies: `npm ci` (use it while `package-lock.json` exists, so the result is reproducible).
* No `.env` is required. A missing settings file does not fail startup; every value has a
  working default.

### Starting

```bash
npm run dev
```

That brings up 2 processes in one terminal: the client development server on 5173 and the
real-time server on 4000. To keep the two outputs apart, open 2 terminals and run
`npm run dev:web` in one and `npm run dev:server` in the other - section 4 reads a verification
code out of the server output, so splitting them is the more comfortable way to work.

### How to tell it actually came up

The server prints 3 lines, the first of which names the address it bound to. Those lines are
product text and therefore Chinese; the literal copy is in the Chinese version of this page:

```
[ws] <the line naming the bind address>  http://127.0.0.1:4000/ws
[ws] <the line naming the epoch and the origin allowlist>
[ws] <the line naming where history is stored>
```

The client side prints `VITE v8.4.3  ready in ...` and one line `Local:
http://127.0.0.1:5173/`. The address it prints is the value of the `DEV_HOST` and `DEV_PORT`
constants, not a guess: the bind address, the development proxy and the tests all read the same
pair of constants, so the printed address and the reachable address are always the same one.

Both http://127.0.0.1:5173/ and http://localhost:5173/ open the same room. Those 2 spellings are
2 different sites to a browser, and cookies do not cross between them - section 4 uses that fact.

For a machine to read the same thing:

```bash
curl -s http://127.0.0.1:4000/health
```

```json
{"ok":true,"epoch":"<8 character token>","members":0,"connections":0,"historySize":0,"rooms":0}
```

`members` counts people, `connections` counts connections, and those are different things: 2
tabs of one account are 2 connections and 1 member. `rooms` counts **live rooms**: only a room
that at least 1 connection has entered is counted, so a server that just started and has nobody
in it reports `0` even though the database already holds rooms. `members`, `connections` and
`historySize` are all **totals across every room**, not the figure for 1 room. `/health` exists on
4000 only, the proxy does not forward it, so asking 5173 for it returns the page HTML rather than
JSON - that path belongs to the client development server and nothing is broken.

### Stopping

`Ctrl-C` once is enough: the runner that starts both tears the other one down when either
receives the signal. The real-time server tells every client before it closes, so the browser
shows "the server is about to close" instead of a silent drop.

## 2. The 3 things that block a start

### 1. The port is already taken

Starting the server a 2nd time prints:

```
Error: listen EADDRINUSE: address already in use 127.0.0.1:4000
```

Find out what holds it before deciding which one to keep:

```bash
ss -ltnp | grep -E ':4000|:5173'
pgrep -af 'tsx watch|vite'
```

To move, set `PORT=4321` in `.env` or in the environment; the development proxy target follows
automatically and there is no 2nd place to edit. Do not kill processes with a wide `pkill -f`
pattern: that pattern also matches the command line you are typing, and it has been measured
taking its own shell down.

### 2. A second client development server for the same project

The client development server holds a project lock, so a 2nd one refuses to start instead of
quietly moving to another port:

```
Error: Found another Vite dev process for this project at http://127.0.0.1:5173/ (PID 123456).
Pass --bypass-lock to bypass this check.
```

That is the design, not a fault. Use the one already running, or stop it and start again.
`--bypass-lock` is for the one occasion where you genuinely need to know whether two can run.

### 3. You edited .env and nothing changed

Settings are read once, at start (`--env-file-if-exists`), so the process has to be restarted.
The `EADDRINUSE` above is the same family: it can mean you believed you changed the port while
that process was still using the old value.

## 3. Seeing the room rules for yourself

### The 1st page is signing in, not a room

Opening <http://127.0.0.1:5173> shows the sign-in page and no room list at all - the list belongs to
the account, so no sign-in means no list. Nothing is really mailed in development: press "sign in with
a code" and the code is printed in the `npm run dev` terminal output, on the line naming your address.
After signing in you set a password (the code only activates the account; the password is what you use
every day), then choose a name once (it belongs to the account, so another browser shows the same name), and
only then comes the room list. The server is what asks for that order: an account without a password cannot
enter any room, so the home page renders the password form first.

Seeing "each other" takes **2 different mailbox addresses**: 2 tabs of the same account are 1 person
inside the room.

### A repeated name gains a suffix

When 2 **different accounts** pick the same name, the 2nd gets a suffixed name while the 1st is
untouched. The suffix exists because a name is only for display - rejecting it would keep the 2nd
person out of the room entirely. The 2nd tab of the same account never reaches this rule: it is the
same member.

### Renaming from inside the room

"Rename" sits at the top right of the room page and only brings up a field once it is pressed - it is
not a button that writes on click. The name belongs to the account, so confirming it does 2 things at
once: this page's heading changes, and the presence list in everybody else's room follows, without
anybody reloading. "Cancel" or Escape puts it away and writes nothing back to the server.

### Joins and leaves go to everybody else

You never see your own join announcement, but the others do; closing 1 tab shows the others
"so-and-so left the room". When 1 person has 2 tabs, closing 1 of them produces **no** leave
announcement - that person is still in the room, and only the last connection ending announces a
departure.

### Restarting the server does not wipe the history of the same room

History and sequence numbers live in SQLite, and they are **1 set per room**: every room owns its
sequence and its own restart token. After a server restart, reloading the browser receives **all** of the
history again: a reload is a brand new connection, it carries no cursor, and there is nothing to replay
from. Replaying only the gap is what a reconnect inside the same page does - that connection knows how far
it has read and asks for the difference. The 2 have 1 thing in common: `historySize` in `/health` does not
return to zero. To see the difference from a clean slate, `rm -f server/data/tell.db` and restart - that file
is development data and is always safe to drop.

The 1st start on the new format adds 2 lines to the log: the history table was rebuilt as 1 sequence
per room, and which file the old rows were exported to. Those 2 lines appear once and no later start
mentions them again.

### The home page manages rooms, the URL still reaches them straight

Creating a room, the public list, invitations, deactivating and reopening all happen on the home page.
To skip it and go straight to a room, put the query parameter on the address:
`http://127.0.0.1:5173/?room=<handle>` (the same works on the protocol address,
`ws://127.0.0.1:4000/ws?room=<handle>`); without it you get the system room, the lobby every signed-in
account starts in. If the account is not complete yet (a password or a name is still missing), that address
does not drop you into a room that refuses you on the spot - the home page asks for the missing step first,
then takes you into the room you were heading for.

Opening a protocol address without signing in answers 1 `error` frame with `sign_in_required` and then
closes with code 1008; a live credential whose account has no password answers `password_required`, and a
handle that does not exist answers `room_not_found`. Those 3 codes mean 3 different things, and the
end-to-end suite walks all 3 paths instead of leaving them inferred.

## 4. Walking through account verification by hand

The button at the top of the page reads "not signed in" until there is a credential, and that button is
the verification control; everyday use
means clicking it. This section is for 3 occasions: wanting to see what the endpoints actually do,
writing automation, and telling an interface fault apart from an endpoint fault when the page
misbehaves. The steps below exercise the 4 endpoints, the life of a verification code, the rate
limit, and what looks different in the room once an identity is verified.

### The 4 endpoints

| Endpoint | Method | On success |
| :--- | :--- | :--- |
| `/verify/request` | `POST` | `202` with an empty body, whether or not this address asked before |
| `/verify/confirm` | `POST` | `200 {"verified":true}`, plus 1 `Set-Cookie` handing out a credential |
| `/verify/session` | `GET` | `200 {"verified":true,"passwordSet":...,"role":...}` with a credential, `{"verified":false}` without |
| `/verify/session` | `DELETE` | `204`, and the credential expires |

The details of the address and the code (lengths, lifetime, the shape of a failure) are in
[PROTOCOL](PROTOCOL.en.md). Passwords, password changes, the credential list and the
administrator reset add 5 more endpoints, and their request and response shapes also live only
in that 1 document.

The block at the top of the page now does all 6 things: activate with a code, sign in with a
password, set the 1st password, change it, list and revoke your own credentials, and sign out; an
administrator gets 1 more, resetting somebody else's password. The 4 commands below hit the same
endpoints, and the only difference is who holds the credential.

### Step by step

These 4 commands assume the server on 4000 and the address `you@example.com`; `-c` and `-b` let
curl keep the cookie file.

1. Ask for a code:

   ```bash
   curl -is -X POST http://127.0.0.1:4000/verify/request \
     -d '{"address":"you@example.com"}' | head -1
   ```

   Expect `HTTP/1.1 202 Accepted`. The code is not sent over the network: it is printed in the
   server's own output, on a line labelled as development output. If you redirected that output
   to a file, this reads the code back out without depending on the wording of that line:

   ```bash
   npm run dev:server > /tmp/tell-dev-server.log 2>&1 &
   grep '\[mail\]' /tmp/tell-dev-server.log | tail -1 | grep -oE '[0-9]{6}$'
   ```

2. Confirm the code and collect the credential (replace `123456` with the 6 digits from step 1):

   ```bash
   curl -is -c /tmp/tell-cookies.txt -X POST http://127.0.0.1:4000/verify/confirm \
     -d '{"address":"you@example.com","code":"123456"}' | grep -iE '^HTTP|set-cookie'
   ```

   You get `200` and one `set-cookie: tell.session=...; Max-Age=2592000; HttpOnly;
   SameSite=Strict; Path=/` line. `HttpOnly` means client code cannot read it, and
   `Max-Age=2592000` is 30 days.

3. Ask about the current state, then try the same code a 2nd time:

   ```bash
   curl -s -b /tmp/tell-cookies.txt http://127.0.0.1:4000/verify/session
   curl -s -X POST http://127.0.0.1:4000/verify/confirm \
     -d '{"address":"you@example.com","code":"123456"}'
   ```

   The first answers `{"verified":true,"passwordSet":false,"role":"member"}`; the second answers
   `403 {"verified":false,"reason":"invalid_code"}`, because a code is spent once used.

4. Sign out:

   ```bash
   curl -is -b /tmp/tell-cookies.txt -X DELETE http://127.0.0.1:4000/verify/session \
     | grep -iE '^HTTP|set-cookie'
   ```

   `204`, and the same `set-cookie` line now says `Max-Age=0`. `GET /verify/session` afterwards
   returns `{"verified":false}`.

### The 3 rules you will hit in person

* **A 2nd request within 60 seconds answers 429**, and the body carries `retryAfterMs`. That is
  how long to wait, not a suggestion.
* **A bad shape and a missing permission are different answers**: an invalid address is
  `400 invalid_request`, an origin outside the allowlist is `403`, and only the limiter is `429`.
  None of the three answers whether an address exists.
* **A code lives 10 minutes, is spent on use, and asking again invalidates the older one.** So
  the usual reason step 2 fails is that you requested again and the one in your hand is already
  void, not that you mistyped it.

### Verifying in the interface, then reading the presence list

The panel calls those same 4 endpoints; the only difference is that the browser keeps the cookie.
After requesting, the code is still printed in the server's output - development does not send
mail, and a button did not change that.

What you see afterwards (this part was measured): the 2 tabs of one account are 1 entry in the
presence list, that entry carries `verified: true`, and an unverified member has no such field at all.
Closing one of the 2 tabs announces nothing; closing the last one announces the leave. The presence list
shows neither your address nor any account identifier that could be tracked across name changes.

1 detail reads like a fault: the real-time connection was opened before verification, so at the
moment the code is accepted your own presence list entry does not look changed yet. The interface rebuilds
that connection once the identity changes; if it does not catch up, reload the page. `127.0.0.1` and
`localhost` are also 2 cookie stores, so verifying on one does not change the other.

## 5. What to run before committing

| Command | What it does |
| :--- | :--- |
| `npm run typecheck` | type checking over all source, strict |
| `npm test` | unit tests, no ports opened, finishes in seconds |
| `npm run test:e2e` | end-to-end tests, each suite spawns its own server |
| `npm run test:browser` | the browser lane: Chromium, Firefox and WebKit, each driving the real page |
| `npm run check` | text rules, Chinese/English document sync, stale state numbers |
| `npm run status` | regenerates the state numbers (never edit that block by hand) |
| `npm run build` | bundles, and type checks on the way |

Stop `npm run dev` before the browser lane: it starts its own client and server, and it takes the 2 ports
the protocol names (5173 for the client, 4173 for the real-time server). Every run uses its own temporary
database and never `server/data/tell.db`, so what you tested by hand stays out of its way and nothing it
creates stays behind on your machine. The trace, screenshot and video of a failing case land in
`.playwright-artifacts/` (ignored), and CI uploads that directory when the lane is red, so a failure can be
read instead of guessed at.

One end-to-end case goes through the client development proxy, so it only runs when both that
server and the real-time server behind it are present, and otherwise reports **skipped** rather
than passed, naming in that same line which of the 2 is missing. Skipped and passed have to be told
apart, or that case spends its life supplying false reassurance; a skip that cannot explain itself
is how "you left 1 service down" gets read as a red light.

## 6. When something is wrong, in this order

| Symptom | Check first | Most of the time it means |
| :--- | :--- | :--- |
| The page stays on "connecting" | does `curl -s http://127.0.0.1:4000/health` answer | the server is not up, or it bound an address the proxy is not aiming at |
| The home page says the answer was not room data, and names the proxy as the usual cause | `curl -si http://127.0.0.1:5173/rooms \| head -1` and read content-type | that path is not forwarded by the development proxy, so the browser got the client HTML back - not unreachable, just unwired |
| The home page says it cannot reach the server | `curl -s http://127.0.0.1:4000/health` | the real-time server really is not running |
| A refused-origin line appears in the server output | is that origin in the allowlist in the startup banner | the page was loaded from an address the list does not name, so the connection is refused at the handshake |
| `EADDRINUSE` | `ss -ltnp \| grep 4000` | a server is already running; stop it or move port |
| Startup refused by a project lock | the PID in the message | another client development server owns this project |
| Requests keep answering `429` | `retryAfterMs` in the body | the limiter, not a defect |
| Verification keeps answering `invalid_code` | did you request again, did 10 minutes pass | the code in your hand is already void |
| Verified, but the presence list does not change | are the page you verified on and the page you watch the same site, did you reload | the sites differ (2 cookie stores), or that connection has not been rebuilt with the new credential |
| Editing `.env` does nothing | was the process restarted | settings are read once, at start |

## 7. Running it in GitHub Codespaces

### Creating one

On the repository page use `Code` -> `Codespaces` -> `New codespace`. It has to be a real
codespace (it needs compute and port forwarding); the browser-only editor is not enough. The
container ships Node 24, and the dependencies are installed by the time it is created.

### What the container already did

* It uses a Node 24 image, because `node:sqlite` is the minimum (see section 1).
* It ran `npm ci`.
* It writes 1 `.env`, and only when both conditions hold: this really is a codespace, and `.env`
  did not exist before. What goes in is this codespace's public origin **plus** the 4 built-in
  same-machine addresses, because naming a list replaces it rather than extending it - the reasoning
  is in [DECISIONS](DECISIONS.en.md) - and a `Secure` marker on the credential. The meaning of each
  variable stays in the configuration section of [README](../README.en.md) and is not repeated here.
* An existing `.env` is never overwritten, so anything you added there is safe. Outside a
  codespace the step does nothing at all, so local behaviour is exactly what it was.

### Starting and which address to open

Run `npm run dev` in the terminal inside the container. There are 2 ways to open the page, and what
the allowlist has to recognise is **the address in the browser's URL bar**, not the address the
server bound to:

* The editor's own port forwarding presents the page at `https://localhost:5173`. That origin is
  already in the built-in list, so the room works with no configuration at all.
* The preview URL copied from the PORTS panel presents the page at
  `https://<codespace name>-5173.<forwarding domain>`. That origin can only be known at creation
  time, so it has to come from `.env`; without it the page loads normally and the real-time
  connection is the part that fails.

4000 deliberately does not open a preview: the client only ever connects to `/ws` on the same site,
so a preview of 4000 shows you the server's own paths and tells you nothing about operating the room.

Which one you are on is visible in the origin list the server prints: `localhost` and `127.0.0.1`
only means `.env` did not take effect, and opening the preview URL then produces the refused-origin
line; an extra external address in that list means it did. The usual reasons for `.env` not taking
effect are that the file already existed, or that this codespace was created before the container
configuration existed - in that case the container has to be rebuilt for the creation step to run.

### The 2 messages that will block you

| Message | What it means | How to check |
| :--- | :--- | :--- |
| `Blocked request. This host ("...") is not allowed.` | the client's host guard does not know this public address | does the port in the `.env` line match the port in the URL bar |
| The page stays on "connecting" while the server is clearly running | the origin allowlist refused the real-time connection | compare the origin in the server's refused-origin line with the list in its startup banner |

### 4 things that differ inside a codespace

* The preview URL is https, so the generated settings mark the credential `Secure`. If you change
  that port's protocol to http, the credential stops travelling with requests and section 4's
  manual cookie looks like it does nothing.
* In section 4 the site you add the cookie on is whichever origin you opened the page from:
  `localhost` for the editor's forward, `<codespace name>-5173.<forwarding domain>` for the preview
  URL, and a browser does not let those 2 see each other's cookies.
* A forwarded port is private by default: only a browser carrying your own GitHub identity gets
  through. Testing with another person means making that port public or organization-visible, which
  also means anyone who knows the URL can enter the room.
* `server/data/tell.db` lives on the container disk, so it survives stopping and restarting the
  codespace. Deleting the codespace deletes it with everything else, so download the file first if
  you want the record.

### What this section measured and what it did not

The line has to be drawn clearly, because the first version of this section carried 1 assumption
that was never tested and that assumption then turned out to be wrong. 4 things are measured. The
first is the wrongness itself: a real codespace was started, its page came from the editor's own port
forward, so its origin was `https://localhost:5173`, and that origin was refused at the time. The
second is the fix: after the https same-machine addresses joined the built-in list, the same origin
is accepted while an external one still gets 403. The third is the whole path: with that same
codespace running again, the room connected from that origin and the real-time server's health
endpoint read 1 member and 1 connection. The fourth is the public channel itself: the 4000 preview
URL of that workspace answers the root path with a 404 carrying no body and answers `/health` with
JSON, so the forward on that machine works. 1 thing is still not measured: opening the room page from
the 5173 preview URL, which needs `.env` to be in effect - the section above is how to tell whether it
is. The client's host guard and the origin allowlist answering 200/403 and 202/403 for this
codespace's address versus someone else's was measured here with a simulated header, not inside a
codespace.

## 8. Facts this page deliberately does not repeat

One fact keeps exactly one home, so this page does not carry: the list of configurable
environment variables (the configuration section of [README](../README.en.md)), the limit values
([PROTOCOL](PROTOCOL.en.md)), the test counts and coverage ([STATUS](STATUS.en.md), generated by
a command - transcribing them once creates a 2nd truth that goes stale), and the reasoning behind
each choice ([DECISIONS](DECISIONS.en.md)).
