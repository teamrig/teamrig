# Build your own terminal host

teamrig opens each session in a terminal pane, brings it forward, and wakes it when urgent work comes in. Seven
terminals are built in. Any other terminal, editor or multiplexer (a VS Code or JetBrains extension, WezTerm,
kitty, your own pane manager) can take their place with no change to teamrig's code: you write a small **host
program** that speaks the terminal protocol, and the team's owner pins it. This guide is for the author of such a
host. The full design, with its reasons, is [the public interface](../design/public-interface.md#terminals-as-a-protocol).

With `open.terminalHost` set to your host's name, `teamrig open` opens the team's sessions in it, and `teamrig
sessions`, `teamrig close` and the needs-you band's Focus reach their panes there. *Coming: `teamrig restore` and a
refresh that needs a new pane, which refuse such a session until then (`teamrig open` reopens it), and wakes through
your host.* [The kit](#testing-your-host) tests a host against the whole protocol now.

- [What a host does](#what-a-host-does)
- [One request per run](#one-request-per-run)
- [The first request: capabilities](#the-first-request-capabilities)
- [The requests](#the-requests)
- [The rules a host keeps](#the-rules-a-host-keeps)
- [How teamrig runs your host](#how-teamrig-runs-your-host)
- [Pinning your host](#pinning-your-host)
- [Testing your host](#testing-your-host)
- [A tool that shows the team instead](#a-tool-that-shows-the-team-instead)

## What a host does

A host only does what a terminal does: it opens, focuses, closes, restarts, renames and lists panes, says whether a
pane is free, and delivers one wake message into a free pane. Everything else stays teamrig's: which session runs
where, whether and when to wake it (its priority, the budget, quiet hours), and every rule and guard. A host loads no
teamrig code and teamrig loads none of the host's: they talk through the protocol only, so a host can be written in
any language and live in its own repository.

## One request per run

teamrig runs your host program once per request. It writes one [JSON-RPC 2.0](https://www.jsonrpc.org/specification)
request, one line ending in a newline, to the program's standard input, and reads one answer, one JSON object, from
its standard output. Then the program ends. A host that fronts a running app (an editor extension, a terminal with its
own server) is a thin program that forwards the request over the app's own channel and prints the app's answer.

```json
{"jsonrpc":"2.0","id":2,"method":"focus","params":{"pane":"w3.p1"}}
```

```json
{"jsonrpc":"2.0","id":2,"result":{"kind":"done","interface":"1.0"}}
```

Every result carries `interface`, the interface version your host speaks, of teamrig's major (`1.x`). An answer is
refused when it is not one JSON-RPC 2.0 object, answers another `id`, holds no `result`, names no `1.x` version, or
is over 1 MiB. A JSON-RPC `error` reads as your host's failure, its `message` quoted. Fields teamrig does not know are
ignored, so a host may add its own.

## The first request: capabilities

teamrig's first request asks what your host serves, and it uses nothing the answer does not list:

```json
{"jsonrpc":"2.0","id":1,"method":"capabilities","params":{"interface":"1.5"}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"requests":["open","focus","close","rename","isIdle","list"],"interfaces":["1.0"],"seesDraft":false,"interface":"1.0"}}
```

| Field | Meaning |
| --- | --- |
| `requests` | The requests you serve, by the names below. One you leave out is never sent: teamrig answers it as unserved itself. `teamrig owner pin` keeps the list with your pin for `teamrig check`; what is sent goes by your answer at the time. [What each one left out costs](#a-request-you-do-not-serve) |
| `interfaces` | The interface versions you speak, as `1.0` |
| `seesDraft` | Whether you can see a pane's input box. With `false`, teamrig treats your panes as never sure to be free of a person's unsent text |
| `secretEnv` | Optional, since interface 1.25: the names of the environment variables that hold a secret of your own, as `["MYTERM_KEY"]` ([below](#variables-that-hold-your-secret)) |

### Variables that hold your secret

A pane of yours may carry a variable only your own program should read, such as the key of your app's channel. Every
program started in the pane gets it too, and so would what teamrig starts there: a team's `test` command, its hooks
and its queue steps. Name such a variable in `secretEnv`, and once the owner has pinned your host, teamrig leaves it
out of those. A session's own environment stays as it is.

- **The owner sees the list.** `teamrig owner pin` shows it and keeps it with the pin. A list your program changes
  later has no effect until the owner pins it again, which works for a list alone too, with the same files.
- **Only plain names, at most 16.** A name is letters, digits and `_`, no digit first, at most 64 characters. teamrig
  drops any other, and those past the first 16 good ones, says so at the pin, and takes the rest.
- **Never a name others need.** teamrig drops the names the system works by (`PATH`, `HOME`, `TEMP` and the like),
  its own (`TEAMRIG_*` and the few others it reads), those that tell git and `gh` where to work (`GIT_*`,
  `GH_CONFIG_DIR`) and those an AI CLI sets for its session. Names are compared without case.
- **Do not list a name a push or a download needs**, such as `SSH_AUTH_SOCK` or a proxy variable (`HTTPS_PROXY`,
  `NO_PROXY`). teamrig takes it as you say, and the team's hooks and queue steps then run without it.
- **A team can still ask for one.** A name in the team's `delivery.passEnv` is passed on, listed or not.

## The requests

Each request's `params` and the `result` it answers. Any request may also answer `{"kind":"unserved"}` or
`{"kind":"failed","why":"<one line>"}`.

| Request | `params` | `result` |
| --- | --- | --- |
| `open` | `title`, `folder`, `argv` (the command as a list, never read by a shell), `window` (a named window, or `null`), `focus` (`take` or `keep`), `identity` (strings only), `wakeToken` | `{"kind":"opened","pane":"<your id>"}`, with `"focusLost":true` when a `keep` open could not hand the focus back to the window the person worked in |
| `split` | `title`, `folder`, `argv`, `focus`, `identity`, `wakeToken`: as `open`, with no `window`, since the pane opens beside the one the person works in | `{"kind":"split"}`: no pane id, since a split pane is not one a host can find again |
| `focus` | `pane` | `{"kind":"done"}`, or `{"kind":"gone"}` when the pane ended |
| `close` | `pane` | `done` or `gone` |
| `restart` | `pane`, `resume` (true: carry the conversation on) | `done` or `gone` |
| `rename` | `pane`, `title` | `done` or `gone` |
| `deliver` | `pane`, `token`, `text` | `{"kind":"delivered"}`, `{"kind":"held","why":"busy"}` (or `asking`, `draft`, `gone`), or `{"kind":"refused","why":"..."}` for a wrong token |
| `isIdle` | `pane` | `{"kind":"state","state":"idle"}`: one of `idle`, `busy`, `asking`, `draft`, `gone` |
| `list` | none | `{"kind":"listed","panes":[{"pane":"...","state":"idle","identity":{...}}]}` |

The pane states:

| State | Meaning |
| --- | --- |
| `idle` | No turn runs, no question shows and the input holds nothing unsent |
| `busy` | A turn runs |
| `asking` | The pane shows a question |
| `draft` | Someone typed into the input and has not sent it |
| `gone` | The pane ended |

### A request you do not serve

| Left out | What teamrig does |
| --- | --- |
| `open` | Opens no session in your host, and says so |
| `focus` | Brings nothing to the front, and names the pane for the person to find |
| `close` | Ends the session's program all the same; its pane may stay, and teamrig names it |
| `list` | Reports no panes that its records do not name |
| `deliver` | Sends no wakes; the sessions see new work at their next prompt |

## The rules a host keeps

- **Pane ids last, and are never used twice.** The id `open` answers stays the same across your host's own restart, and
  no other pane ever gets it, not after a restart or an update either: teamrig records it and sends it back on every
  later request for that pane, so a second pane of the same id could be closed in place of the first.
- **A pane id is short, plain text**: at most 200 characters, no control characters, and never the pane's `wakeToken` in
  it. teamrig takes an `open` with any other id as one that gave no answer.
- **Never run a pane's command again by yourself.** After your host's restart a command that still runs stays as it is,
  and one that ended is shown as ended. teamrig decides when a session starts again; a second start would leave two of
  it at work.
- **`list` reports, it never adopts.** List every pane you have. teamrig acts only on the pane ids it recorded itself;
  one it did not record is named in `teamrig sessions` and never becomes a session.
- **Deliver only into a free pane.** Check, in one step at the moment of delivery, that no turn runs, no question
  shows and the input holds nothing unsent; else answer `held` with the state. A held wake is asked again later; never
  queue it yourself.
- **One token per pane.** `open` gives the pane's `wakeToken`. Deliver only when `token` is exactly that pane's,
  else answer `refused`. The token allows a wake of that pane and nothing else. teamrig makes it, a new one for each
  pane: the base64url text of 32 random bytes or more, so 43 characters or longer. Keep it where only the user can read
  it, and show it nowhere, an error text included: teamrig takes the token of a request out of what it quotes of the
  answer.
- **Deliver teamrig's text only.** Type `text` as it came, then send it: it is teamrig's fixed message pointing the
  session at its inbox. Take no wake text from anything else.
- **The identity bag is a label.** Show or list it as you like; teamrig never reads a session's identity or role back
  from it.
- **A channel to a running app stays local.** Bind it to `127.0.0.1`, or a pipe or socket only the user can open.
- **Answer within 10 seconds**, and keep `why` texts to one short line: teamrig cuts a quote at 300 characters.
- **Answer every `open`, and `failed` only when no pane opened.** When your program ends with an error code, runs out
  of time or answers something teamrig cannot read, the pane may be there, so teamrig opens the session nowhere else.
  `failed` tells it that nothing opened. An `opened` without a pane id counts as no answer.

## How teamrig runs your host

- **By the exact bytes the owner pinned.** teamrig reads your program, checks its sha256 against the pin, and runs a
  private copy of those bytes, so the file cannot change between the check and the start. Your program therefore
  runs from teamrig's own folder, not from where you installed it: it must not load files that sit beside it. Ship it
  as one self-contained executable, or as a small launcher that finds its app by an absolute path or its own channel.
- **A file that no longer matches is not run.** After you ship an update, its new sha256 waits for the owner's re-pin;
  until then the host gets no requests and its sessions see new work at their next prompt.
- **No shell, a short environment.** The program runs with its pinned arguments only, and an environment of `PATH`,
  `SystemRoot`, `TEMP`, `TMP`, `TMPDIR`, `HOME`, `USERPROFILE` and `LANG`: never the GitHub key or any other teamrig
  credential.
- **Its own folder as the working folder.** The program starts in the folder of teamrig's copy, never the one teamrig
  was started in. On Windows a DLL is looked for in the working folder too, so a native bundle lists every DLL it
  loads that is not part of Windows.
- **Your answers are outside data.** Each is size-capped and checked field by field against the protocol; a `held` or
  `failed` reason is quoted, never acted on.

## Pinning your host

The team's owner names your host in the team config (`terminalHosts`), and only the owner sets it: a host of one file
by its absolute path, its sha256 and its arguments; a host of more files by the path and sha256 of its
`teamrig-host.json`, which lists every file ([the design](../design/public-interface.md#terminals-as-a-protocol)).
Ship that manifest beside the files, and tell your users the sha256 of the release they install. Its `runtime` is
`native`: teamrig refuses to run a `node` one until node can be held to the files listed.

Install an update at the same path. teamrig reaches a session's pane only through the host pinned at the path the pane
was opened through, so a path with the version in it, or a new folder for each release, would leave every open pane
out of its reach: it would neither focus nor close them. After an update, `teamrig check` says HOST-CHANGED with what differs, and the owner runs `teamrig owner pin <host>`:
it shows the two versions and the variables you [keep secret](#variables-that-hold-your-secret), runs yours once for
its capabilities, and pins it when it speaks an interface of teamrig's major. `--preview` pins nothing; `--rollback`
goes back to the version before, from the copy teamrig kept
([owner pin](../../plugins/teamrig/skills/teamrig-guide/commands.md#teamrig-owner-pin)).

## Testing your host

`teamrig conformance terminal` runs teamrig's terminal contract, the same cases every built-in terminal passes,
against your program through the protocol, run the way teamrig runs it (a private copy of the pinned bytes, the short
environment):

```sh
teamrig conformance terminal --program /opt/myterm/teamrig-host --sha256 <its sha256> --args serve
```

It prints `PASS` or `FAIL <case>: <why>` per case, `SKIP` for a case your operating system lacks, and exits 0 only
when every case passed. A host passes only with the negative cases too: `deliver` held in a busy pane, in one that
shows a question and in one holding a draft, refused with a wrong token, and a pane teamrig did not open listed but
never adopted.

### Kit mode: a fake terminal of your own

A case never believes an answer alone: after each request it reads what your terminal really did, and it puts panes
into states (a turn running, a question showing) as a person at them would. Your program serves that through six
extra requests, over a **fake terminal of its own**, never the real one, and only when started with `TEAMRIG_KIT` set.

- **`TEAMRIG_KIT` names a world.** Your program runs once per request, so keep each named fake terminal's panes
  between runs (a file in a folder of your own is enough); a name you have not seen is a new, empty terminal. The kit
  gives every case a new name, so nothing passes from one case to the next.
- **The normal requests go to that fake too** in kit mode: `open` adds a pane to it, `deliver` records the text,
  `isIdle` answers the state `kit.put` set.
- **Without `TEAMRIG_KIT`, answer every `kit.*` request `{"kind":"unserved"}`.** The kit checks this last, and prints
  `LEAK <request>` for each one served (a JSON-RPC error counts as one too): a host in production that served them
  would let any caller fake what its panes are.

| Request | `params` | `result` |
| --- | --- | --- |
| `kit.panes` | none | `{"panes":[{"pane":"...","title":"...","folder":"...","argv":[...],"window":null}]}`: every pane, oldest first; `window` is the named window, or `null` |
| `kit.front` | none | `{"pane":"<id>"}` for the pane in front, or `{"pane":null}` |
| `kit.put` | `pane`, `state` (`idle`, `busy`, `asking`, `draft`, `gone`) | `{"kind":"done"}` |
| `kit.openByHand` | `title` | `{"pane":"<id>"}`: a pane opened as a person would, which teamrig did not ask for |
| `kit.wakes` | `pane` | `{"texts":[...]}`: the wake texts delivered to it, oldest first |
| `kit.restarts` | `pane` | `{"resumes":[...]}`: one boolean per restart, oldest first, whether it was asked to resume |

Each `kit.*` result carries `interface` like any other. Until your fake is done, a case whose reads it cannot serve
fails with the request's name, so the kit can guide the work.

## A tool that shows the team instead

A program that shows the team's tasks or reacts to them (a sidebar, a dashboard, a pane like
[teamrig-pane](https://github.com/teamrig/ui)) is not a host: it reads with `teamrig read <document>
--json` ([Every command](../commands.md)), the same documents and interface version a host's answers carry. Events
and acts for such tools come next, in the order [the design](../design/public-interface.md#order-of-work) sets.
