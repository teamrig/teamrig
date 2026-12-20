---
name: hand-step
description: Use before handing the human a hand step (a file to run, a site click); each gets numbered steps, plus an audited file if it changes anything or touches secrets.
---

# Hand the owner a step to run

Core rule 11: every hand step comes with numbered steps the human follows without asking how (owner order 11-15): a
bare "run this file" or "approve it in the console" costs a round trip per step. A step the human runs by hand that changes anything or touches a secret (a paste, a settings, config
or guard line, a grant, a key, an install) reaches the human only as a file the security reviewer
[roles.securityReviewer] audited, its sha256 pinned on the task, run by one line. Never as code or a paste typed
into chat or into a card: `set` refuses a card asking the owner that types one, and an edit after the audit needs a
new audit ([tasks.md](../teamrig-guide/tasks.md#task-statuses)).

## The numbered guide (every hand step)

Write it in the file's header (a `.md` file is the guide itself) and in the card or chat line that hands it over,
one numbered line per action, each naming:

1. **Where**: the app or page to open and how, per OS when it differs ("Windows: Start, type PowerShell, Enter";
   "macOS: Terminal"), a site as its full URL, a file as its absolute path.
2. **What to type or click**: the exact run line, button or menu path, word for word as the screen shows it.
3. **What it shows**: the verdict line or screen the human should see (`MATCH`, `added`, a green check), and what a
   failure looks like.
4. **What to send back**: the exact line or value to paste into the reply (the verdict lines, never a secret), or
   "nothing" when the step needs no answer.

A step with no file (a click in a site, a login) still gets this guide; only a step that changes anything or touches
a secret needs the audited file below.

## Steps

1. Get the facts yourself first, read-only: read the settings, config or guard file; resolve the exact version of a
   package and check it against advisories (the `security` skill); count the rows a data change touches. The file
   then changes only what you saw.
2. Write the file in the task's folder (`teamrig files T<n>`): a `.ps1` (PowerShell), a `.sh` (bash), a `.md`
   (steps the human follows by hand), a `.py` (Python, run isolated) or a Node step (`.mjs`, `.mts`, `.js`, `.ts`)
   that loads only `node:` built-ins, each by a literal, builds a pattern with `new RegExp('...')` rather than a `/.../`
   literal, and names none of `arguments`, `module` or `mainModule`; any other kind is refused. ASCII only, LF or CRLF
   line ends. Its header says who wrote it, the date,
   what it changes and why the human runs it, then the numbered guide above. It runs whole, every step in order, never pasted step by step. Every
   path in it is absolute, from the drive or root, and a web file is its full URL: the human runs it
   from any folder, so a repo-relative path like `.github/rulesets/main.json` leads nowhere (core rule 9). For the
   same reason a step that runs a teamrig command sets the environment variable `TEAMRIG_TEAM` to the team it is for
   first, in the file's own language (`$env:TEAMRIG_TEAM` in a `.ps1`, `export` in a `.sh`): a folder of another
   team, or none, would run it for the wrong team or refuse it.
3. Its first step is read-only and ends on one verdict line: `MATCH` only for the exact state its comment names,
   else `NO MATCH`, or `already there` when nothing is left to do, so a second run changes nothing.
4. The change runs only when that first step printed `MATCH`, in the same run, and a last step proves the result
   with one verdict line (the file's own validator, a count, a read back). Each step's comment says what to expect
   and what to send back on a failure.
5. A secret never passes through chat, the card or the file: the human types it at a hidden prompt
   (`Read-Host -AsSecureString`, `read -rs`), and the file prints at most a fingerprint of it.
6. Ask the auditor for it as a task: `teamrig add --owner <reviewer> --priority <your task's> --title "Audit
   <path> for T<n>" --description "<what the file changes>"`. The reviewer reads every line (the first step changes
   nothing; the change is exactly what the task says and touches only its target; the gate holds; a live grant or
   key has its persistence step; nothing prints a secret; full paths; it parses) and pins it: `teamrig audit T<n>
   --file <path> --note "<what it checked>"`, with `--team <your team>` when the reviewer sits on a team above. You
   get an inbox line naming the pin. Never audit your own task's file: the reviewer's own goes to its leader, and a
   team with no reviewer has any other session audit it.
7. Set the task waiting on the owner's decision or approval with the card and `--run <path>`. Its text says in
   plain words what the file changes and its numbers, with every path absolute, so the ask stands alone, with no
   code and no ask to paste, and the numbered guide (where, what to run, what it shows, what to send back). The
   card prints the run line (`& '<path>'`, `bash '<path>'` or `follow the steps in <path>`), its short sha256 and its
   auditor.
8. Once the human ran it, check the outcome with a read of your own and record it as the task's evidence.

## Branches

- **Settings, config or guard line**: edit that one file at an exact anchor, write UTF-8 without a BOM, and print
  `added`, `already there` or `anchor not found`; run the file's validator after (`teamrig config validate` for the
  team config). A loosened guard line names the exact file, never a glob.
- **Install or upgrade**: install only the exact version step 1 checked (`<package>@x.y.z`, never a range) and print
  the version that resolved.
- **Runtime upgrade (Node the kit runs on)**: an in-place install (the Windows MSI, a macOS pkg, a package manager,
  an upgrade of every package) replaces the node binary every session, hook and queued step runs from, so all of
  them stop. Prefer a side-by-side install the human switches to when no step runs. Else step 1 lists what runs (the
  node processes: count and each command line's head), a line says every session, hook and queued step stops, and a
  prompt (`Read-Host`, `read`, `choice`) waits for the human's go before the install; the card says it too. After,
  run `teamrig restore run`, and re-queue each detached step whose log has no end line. `audit` refuses a file that
  installs Node in place with no such line, or, in a script, no prompt before the install.
- **Grant, login or key applied live**: the same file writes it where it is re-created from (the provisioning
  script, the secrets source), and a last step proves both agree.
- **Clicks in a provider console**: numbered plain-word steps in the `.md` file, audited and pinned the same way; a
  command goes in a script file, a value as in step 5.

## Traps

- Never run the file, or any of its steps, yourself: not even the first when the file changes anything or uses a
  secret.
- The human's plain shell may have no `teamrig` on its PATH: the file does the change and its own check only, and
  you run any `teamrig` step after. A file that must call it names its full path.
- PowerShell: a here-string's closing `'@` starts at column 0. Keep `} else {` and `} elseif (...) {` on one line:
  pasted by mistake, `}` and `else {` on two lines run as two commands, and the change silently never runs.
- Never a step on the human's own login to the code host: no call of the host's CLI and no git command that reaches
  a remote (push, fetch, pull, clone), which take whatever key the human's keyring holds. `audit` refuses such a
  file, naming each call. A repository setting goes as click steps in the `.md`; a host call or a push you run
  yourself after, through teamrig, which uses the key the team saved. A push only the human may make (say a file
  the team's key has no right to) blanks every credential helper and ssh on its own line,
  `git -c credential.helper= -c protocol.ssh.allow=never push ...`, with a one-repo token made for it, typed at
  git's prompt and deleted after; `audit` passes that call.
- A number a later step needs comes from the same run; one from an earlier run is stale.
- A confirm prompt takes `y` or `yes` in any case and says so: a `[ "$ok" = y ]` test reads the human's `Y` as no
  and stops with nothing written. Bash: `read -r -p "Write this change? [y/N] (y or yes, any case) " ok`, then
  `case "$ok" in [yY]|[yY][eE][sS]) ;; *) echo "STOPPED: nothing written"; exit 1 ;; esac`. PowerShell:
  `if ($ok -notmatch '^(?i)y(es)?$') { 'STOPPED: nothing written'; exit 1 }`.
- An edit after the audit, a small fix too, is a new audit: the card prints `do not run` in place of the run line,
  and `check` flags `RUN-CHANGED`, until the reviewer pins it again.
