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
- A start mints a random token (32 bytes). Every call must carry it, except the one call that hands it to the browser
  ([Security](#security)).
- It records itself in `<kit home>/serve.json` (port, pid, token, version), readable by the user only. A second
  `teamrig serve` finds the running one there, checks that it answers, and ends with its address instead of starting
  another.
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
  owner's machine, and every team folder it reads is the owner's own, so it reads them all. `inbox` needs `session`,
  as `read` does.

## Events

`GET /api/events?team=<id>` is a server-sent event stream with the same frames `teamrig events --json` writes: `hello`
first, then `changed` naming the documents whose revision moved. The page then calls `/api/read` with `unless`.

- One watcher per team, shared by every page following that team. It is the same `Looks` code `events` runs: folder
  signals, a look at most once a second, and a fallback look every 30 seconds.
- A team's watcher runs only while a page follows it, and stops with the last one. An idle service with no page open
  looks at nothing.
- A comment line every 25 seconds keeps a stream open through sleep and proxies. A page that reconnects gets a new
  `hello` and reads what moved.

## Writes

Slice 2. Each button is one existing command run in-process through the handler the CLI runs (`POST /api/act` with a
command name and its arguments). Only an allowlist of commands is accepted: `decide`, `approve`, `set`, `add`,
`inbox add`, `meeting move` and the like, each with its flags checked by the CLI's own parser. There is no second
write path, so the register rules, guards and audit stay as they are.

- The act runs as the owner's tool: who acts comes from the channel, never from a field
  ([Act](public-interface.md#act)).
- An owner-only act still needs the owner's proof ([The owner's own acts](public-interface.md#the-owners-own-acts)).
  Without it, the act becomes a request in the owner's decision queue, as it does from the command line.
- Writes need a POST with a matching `Origin`. A GET never changes anything.

## Security

The service is reached only from this machine. It does not protect against another program of the same user, since
that program could read the register files directly. Its job is to keep out web pages and other machines.

- **Address.** It listens on `127.0.0.1` only.
- **Host.** It refuses a request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>`, so a site
  rebound to `127.0.0.1` by its own DNS gets nothing.
- **Origin.** It refuses a request whose `Origin` (or `Sec-Fetch-Site`, when sent) shows another site. It sends no CORS
  header, so another site's script can neither read an answer nor send a write a browser would let through.
- **Token.** Every call carries the start's token, which is compared in constant time:
  - `teamrig serve --open` opens the browser at `/open?t=<token>`;
  - that call sets an `HttpOnly`, `SameSite=Strict` cookie named for the port and redirects to `/`, so the token
    leaves the address bar and the history;
  - a program may send `Authorization: Bearer <token>` instead.
- **Never printed.** The token is never logged or printed. `teamrig serve` prints the address alone.
- **Headers.** Every answer carries `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`,
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. API answers also carry `Cache-Control:
  no-store`.
- **Outside text.** Outside text stays data. Answers are the interface's documents, already scanned for secrets and
  marked outside, and the page draws text as text, never as HTML.

The security reviewer gives a verdict on this shape before slice 2's writes ship.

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
2. The security reviewer's verdict on this shape.
3. Slice 2: writes through the allowlisted handlers.
4. The measured proof on a team of 50 sessions and 10k tasks.
