# teamrig serve: the local service the app reads (design)

> **Status: proposed**, 2026-12-15, [teamrig/teamrig#3490](https://github.com/teamrig/teamrig/issues/3490), part 1 of
> the teamrig app's Phase 1. A design record, not how teamrig works today: what ships is described in the user docs.

**Contents**

- [The need](#the-need)
- [The shape](#the-shape)
- [Reads](#reads)
- [Events](#events)
- [Writes](#writes)
- [Security](#security)
- [Light with many agents](#light-with-many-agents)
- [Every AI CLI, every OS](#every-ai-cli-every-os)
- [Order of work](#order-of-work)

## The need

The teamrig app is one web page used from a browser tab and from a desktop window. A page cannot start processes, so
it cannot run `teamrig read` or follow `teamrig events` as a terminal tool does. Even if it could, every refresh would
start a process that replays the register. A small local service does that work once per change, holds what it built
and gives the page the answers of the [public interface](public-interface.md) over HTTP.

## The shape

`teamrig serve` is one process per machine, serving every team under the kit home. It is a plugin command, so every
user has it.

- It binds `127.0.0.1` only, on a free port, or on the one `--port` names. It never binds another address.
- A start mints a random token (32 bytes). A program holding it sends it as a bearer; a browser never sees it
  ([Security](#security)).
- It records itself in `<kit home>/serve.json` (port, pid, token, version), readable by the user only and a secret to
  the guards. A second `teamrig serve` finds the running one there, checks that it proves itself, and ends with its
  address instead of starting another.
- It ends on Ctrl-C or a kill signal. It also ends once `<kit home>/current` names a newer teamrig, as `events` does, so
  no service outlives its version: the app starts the new one.
- It never calls a model, and it writes no register file of its own. Writes go through the CLI's handlers
  ([Writes](#writes)).

The listen socket sits behind a port (`LocalListener`), so the specs drive the service through a fake listener with no
socket. One node adapter carries `node:http`.

## Reads

`GET /api/read` gives exactly the answers `teamrig read --json` gives, one JSON line per document, the same envelope
and interface version:

```
GET /api/read?team=<id>&documents=tasks,sessions&unless=tasks=<revision>&finished-within=14
```

- The query maps onto `read`'s flags (`documents`, `unless`, `session`, `task`, `range`, `finished-within`,
  `max-bytes`, `after`, `since`). Its validation is `read`'s own code, so a bad query gets the same words in a `400`.
- **Built once per revision.** The service keeps each answer it built, keyed by team, document and arguments, with
  its revision. A read stamps the document's files (cheap) and builds only when the revision moved. `unless` answers
  `unchanged` as `read` does. At most 256 answers are kept, least recently used first out.
- **Teams.** `team` names any team under the kit home; with none, the team of the folder the service started in.
  `read`'s rule "your own team and the teams above it" is a session's limit. The service is the owner's tool on the
  owner's machine, and every team folder it reads is the owner's own, so it reads them all. No session reaches it:
  the token that does is a secret to the guards ([Security](#security)). `inbox` needs `session`, as `read` does.

## Events

`GET /api/events?team=<id>` is a server-sent event stream with the same frames `teamrig events --json` writes: `hello`
first, then `changed` naming the documents whose revision moved. The page then calls `/api/read` with `unless`.

- The query maps onto `events`' flags (`documents`, `team`, `session`, `owner`, `since`, `conversation`, `task`,
  `range`, `finished-within`). Its validation is `events`' own code, so a bad query gets the same words in a `400`
  before any stream starts.
- One watcher per query (its team and flags, in any order), shared by every page following that query. It is the same
  `Looks` code `events` runs: folder signals, a look at most once a second, and a fallback look every 30 seconds.
- A watcher runs only while a page follows it, and stops with the last one. An idle service with no page open looks at
  nothing.
- A look that fails ends every stream of its watcher, with no reason sent, since the reason may hold register text.
  The page follows again and gets a fresh watcher.
- A comment line every 25 seconds keeps a stream open through sleep and proxies. A page that reconnects gets a new
  `hello` and reads what moved.

## Writes

Slice 2. Each button is one existing command run in-process through the handler the CLI runs (`POST /api/act` with a
command name and its arguments). Only an allowlist of commands is accepted: `decide`, `approve`, `set`, `add`,
`inbox add`, `meeting move` and the like, each with its flags checked by the CLI's own parser. There is no second
write path, so the register rules, guards and audit stay as they are.

- Who acts comes from the channel, never from a field ([Act](public-interface.md#act)), and the channel alone is not
  trusted as the owner. A browser's cookie acts as the owner only after the owner's proof in that browser (the owner's
  TOTP at `/open`, or per act for an owner-only act), held in its cookie session until it expires. Without it, every
  act that needs the owner or the lead (`approve`, `decide`, owner gates, roles) becomes a request in the owner's
  decision queue, as from an unproven command line
  ([The owner's own acts](public-interface.md#the-owners-own-acts)).
- A bearer caller is never the owner and gets no writes.
- Writes need a POST with a matching `Origin` and `Content-Type: application/json`, so a form post never reaches the
  parser. The body is read only after the gate passes, capped at 64 KiB and under a request timeout. The allowlist is
  a closed list in code, and every other command name is refused. A GET never changes anything.

## Security

The service is reached only from this machine, but `127.0.0.1` is shared by every user of it. It keeps out web pages,
other machines and other local users. It also gives an agent session nothing that session's own CLI does not: a
session is a program of the same user, and teamrig's guards confine what it reads and how it acts. So the token is a
secret to those guards, and holding the port alone gives nothing.

- **Address.** It listens on `127.0.0.1` only.
- **Host.** It refuses a request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>`, so a site
  rebound to `127.0.0.1` by its own DNS gets nothing.
- **Origin.** It refuses a request whose `Origin` (or `Sec-Fetch-Site`, when sent) shows another site. It sends no CORS
  header, so another site's script can neither read an answer nor send a write a browser would let through.
- **Credentials.** Every call but two carries one, compared in constant time:
  - a program sends the start's token as `Authorization: Bearer <token>`;
  - a browser never sees the token. `teamrig serve --open` opens it at `/open?c=<code>`: a random code, good once and
    for 60 s, so once the browser has spent it, a command line other local users can list, or the browser's history,
    keeps nothing that still opens the service. One window remains before then: on Linux without `hidepid`, another
    local user can read the code from the opener's or the browser's command line and spend it first. The browser
    then gets a 401: run `--open` again, and suspect another user. Closing that window in code (a user-only file
    that redirects to `/open`) changes how `Sec-Fetch-Site` and the `SameSite=Strict` cookie behave, so it is a
    later design step;
  - `/open` spends the code, mints a cookie value for that browser, sets it in an `HttpOnly`, `SameSite=Strict` cookie
    named for the port, and redirects to `/`. The service keeps codes and cookie values only as sha256 hashes, at most
    64 cookies, oldest out;
  - a browser's write needs its page's own `Origin` too, as a browser sends a cookie unasked. A bearer is never sent
    unasked, so a program's call needs none.
- **The record.** `serve.json` is created user-only in one step: written to a temporary file opened with mode 0600,
  then renamed into place, never loosened and then tightened. On Windows it takes the ACL of the kit home, so a start
  first judges the kit home at the folder it resolves to and refuses when any account besides the user, SYSTEM and
  Administrators can read it, or when its access list cannot be read (T7185, F2); doctor's `kit-home-open` flags the
  same home with the line that fixes it. It is on the secret guard's paths, at the kit home's default place and where
  `TEAMRIG_HOME` moves it, so neither a session's file tools nor its shell lines read it. A session never needs it: its
  `teamrig` calls read the register directly.
- **The hook key.** A start also mints a second random key (32 bytes) for hook calls alone and writes it to
  `<kit home>/serve-hook.key` the same user-only way, before the record names the start, so a client that reads this
  start's record never finds a former start's key. It is on the secret guard's paths beside the record. A hook call
  never sends it: the call carries a fresh nonce and HMAC-SHA256 of the key over a request label, the nonce and the
  sha256 of the body; the answer carries the same over an answer label, which the client checks before it prints a
  byte (T7567, M1). The same file holds the hook route's variable allowlist (its names, the `TEAMRIG_` prefix and
  whether names are read in any case), and the client sends only the variables it lets through, so a token or key in
  the client's environment never crosses the socket: a `TEAMRIG_` name ending in `_TOKEN`, `_KEY`, `_SECRET` or
  `_PASSWORD`, in any case, passes only when the list names it (T7732, S2). A file with no whole list is a fallback
  (T7731, C1). The file also names, as one number, the contract its service keeps: the rules of the hand-back below.
  A client takes only the number it knows, so beside a service that an older or a newer teamrig started it sends
  nothing and runs the hook in its own process (T8481, C2). At its end a start removes the key only while the file
  still holds its own.
- **The hook route.** `POST /api/hook` checks that MAC before it parses a byte of the body, runs only a
  `hook <name>.. --host <id>` line whose names are all `teamrig hook` commands, and passes the client's variables
  only when the hosts' session variables, the terminals' inside variables, the system ones or a `TEAMRIG_` name
  allow them (M2). Each call runs on a pool of worker threads that keep the CLI loaded: at most 4 (fewer on a machine
  with fewer cores) run at once, the rest wait first in, first out, and a call gets 10 s from its ask, wait included.
  A call past that ends its thread, and a thread that fails is replaced. A waiting call whose client closed its
  connection is not started. The call says until when its client waits (`waitsUntil`, in epoch milliseconds, the
  moment the client's own request gives up), signed with the rest of the body; one that is no whole number is a 400,
  and the service cuts it to at most 3.5 s from now (T8481, C5). Each run reads its client's folder, process
  and variables, never the service's, and no module keeps one run's state for another (M3). A timed-out (504), failed
  (502) or refused call is answered unsigned, so the client runs the hook in its own process: a server's answer never
  stands in for a guard that did not run.
- **The hand-back.** A client that gave up waiting runs the hook itself while the service may still be running it, so a
  served run never does a thing that may happen only once: post a message, record a hold, take a wake ask, run a
  line. It asks `CliRuntime.mayActOnce` right before it, which in a hook thread always says no and hands the call back:
  409, unsigned, whatever the run then printed, its thread kept for the next call. The client then runs the hook in
  its own process, where the port always says yes (T7732, S3).
- **Late writes.** State that a later event also writes, such as a tab's state file, is written only while the client
  waits: `CliRuntime.mayWriteState` is asked right before each attempt to write or remove it, each repeat of a rename
  included. In a hook thread it says no once the client's connection closed or 500 ms before `waitsUntil`, the time one
  small write is given to land; a no stays a no to the run's end and hands the call back. In a hook's own process it
  always says yes (T8481). What a served run may still write is listed per hook in
  `src/cli/served-hook-writes.test.ts`, each path it may write after its client left with the reason beside it; a hook
  added to the served ones must join the list.
- **The hook client.** `main.js` and `guard-main.js` ask the service first, before they load the CLI, for a line of the
  hooks every tool call or prompt runs (the guards, the allows, the `after` set, `tool-end`, `tab-status` and the
  like). A hook that changes a session's state once (`session-start`, `stop`, the subagent hooks), waits long
  (`refresh-wake`) or carries `--host-event` always runs in its own process. The client reads the record, checks the
  service's proof of the token, signs the call and checks the answer's MAC, all within 3.5 s. The call goes on the
  connection that carried the proof, and none of it is sent once that connection is lost (T7732, S1). A missing record,
  a failed proof, a lost connection, a refusal, a call handed back, a timeout or an answer without the MAC each make it
  run the hook in its own process, as before. Nothing starts the service for the hooks yet: with no `teamrig serve`
  running, every hook runs in its own process (T7567, slice 3).
- **Reuse after proof.** A second start trusts a recorded service only when its pid is alive and it answers
  `GET /proof?n=<nonce>` with the HMAC-SHA256 of a fresh nonce under the token. `/proof` takes no credential and its
  answer gives the asker nothing. Another local user may have taken a dead service's port: then the proof fails, and
  the start begins a new service with a new token, so `--open` never hands a code to a stranger.
- **Never printed.** The token and the codes are never logged or printed. `teamrig serve` prints the address alone.
- **Headers.** Every answer carries `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Resource-Policy: same-origin`. API answers also carry `Cache-Control: no-store`.
- **Pages.** `/` and its files come from the app's own folder alone: the path is normalised, `..` and drive-letter
  forms are refused, and the `Content-Type` comes from a fixed map of extensions.
- **Outside text.** Outside text stays data. Answers are the interface's documents, already scanned for secrets and
  marked outside, and the page draws text as text, never as HTML.

The security reviewer's verdict on this shape (T7185) asked for the record on the guard's paths, the one-time code,
the user-only record, the proof before reuse and this threat model before slice 1 ships, and for the owner's proof per
browser, the write's body rules and the page route before slice 2 does.

## Light with many agents

The cost does not grow with the number of sessions: there is one service, and a team's watcher runs only while a page
follows that team. Each document is built once per change, not once per page or per refresh. The proof, measured on
the build: idle CPU near 0, under 100 MB with 50 sessions and 10k tasks, and a change on screen within 2 s.

## Every AI CLI, every OS

- **Claude Code, Codex CLI, Antigravity CLI: covered.** The service reads the register and knows of no AI CLI. Writes
  run the same handlers each host's sessions run.
- **Windows, macOS, Linux:** `node:http` on `127.0.0.1` and the folder signals `events` uses already run on each. The
  browser is opened by the system's own opener.

## Order of work

1. Slice 1: `teamrig serve` with reads, events and the static page route (the page itself comes with the app shell,
   [#3491](https://github.com/teamrig/teamrig/issues/3491)).
2. The security reviewer's spec pass on slice 1's head.
3. Slice 2: writes through the allowlisted handlers, behind the owner's proof per browser.
4. The measured proof on a team of 50 sessions and 10k tasks.
