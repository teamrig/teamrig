# The task view over the session's own tab (design)

> **Status: accepted**, 2026-12-02, [teamrig/teamrig#2911](https://github.com/teamrig/teamrig/issues/2911). A design
> record, not how teamrig works today: what ships is described in the user docs.

**Contents**

- [The need](#the-need)
- [Why a program between the terminal and the AI CLI](#why-a-program-between-the-terminal-and-the-ai-cli)
- [The design](#the-design)
- [Packages and their conditions](#packages-and-their-conditions)
- [Every AI CLI, every OS](#every-ai-cli-every-os)
- [Order of work](#order-of-work)

## The need

A person working in an AI CLI session wants the team's tasks and teamrig's new-version notice in the same tab, drawn
over the session and gone again with one key, as a full-screen program draws its own dialogs. Today each AI CLI gets a
different view: a dock inside Claude Code's own screen, and for the others a split, a new tab or a window beside the
session, with no version notice at all. The owner decided on one overlay for every AI CLI, Claude Code included, on by
default once it is proven on Windows, macOS and Linux.

## Why a program between the terminal and the AI CLI

A terminal has one screen and one cursor, and the AI CLI running in it owns both: it repaints only what it believes
changed. A second program writing into the same terminal leaves its text behind once it closes, and cannot know what
was under it. Only a program that sits between the terminal and the AI CLI sees every byte the AI CLI draws, so it can
draw over that screen and put it back exactly, the way tmux's popups do. A tmux popup alone would reach tmux users
only, so teamrig takes that place itself, on every OS.

## The design

`teamrig open`, and `teamrig run -- <program> [args...]` for a session a person starts by hand, start the AI CLI inside
a pseudo-terminal teamrig owns, behind an internal overlay port (`src/overlay`) with one adapter:

1. **Pass-through.** Every byte goes both ways unchanged, a resize of the real terminal is passed on, and teamrig exits
   with the AI CLI's exit code. The AI CLI sees an ordinary terminal and is started with the session's environment
   unchanged. teamrig ends its own process once the AI CLI ended and the terminal is put back: on Windows the
   pseudo-terminal's package keeps a worker and a pipe open after its program ends by itself, which would hold the
   person's shell prompt back for good.
2. **A screen model.** A headless terminal emulator is fed the same bytes, so teamrig always knows what the screen
   shows.
3. **The overlay key.** One key (default Ctrl+], a config key) is the only one teamrig reads while the view is closed;
   every other key goes to the AI CLI, and the key counts only outside escape sequences, terminal replies and bracketed
   paste. No AI CLI binds Ctrl+], and no terminal reply carries its byte (Ctrl+G was rejected: it is BEL, which ends
   OSC replies, and Claude Code binds it). The key is read as its byte, in its kitty keyboard protocol form, and in
   Windows' win32-input-mode form, which a ConPTY asks the terminal for as it starts (so on Windows, Esc and the
   view's own keys are read from that form too). It draws the task view as a box over the right of the screen, from the
   register files the way `teamrig ui` reads them, with no model calls. The box is drawn before that read starts, with
   a line saying the tasks are being read, so a slow read never leaves a still screen with no sign of the key. Esc or
   the key again closes it and repaints the screen from the model.
4. **The version notice.** A one-line band at the top of the task view tells of a newer teamrig or teamrig-pane, read
   again at each open; while the view shows, U updates and D dismisses. The band reads its notices through a small
   port (`OverlayUpdates` in `src/overlay/update-band.ts`), since where they come from depends on how the AI CLI
   installed teamrig: Claude Code's from the machine-wide 6 h plugin store check (`src/update/check.ts`) and its update
   steps, as its band does today; Codex CLI's and Antigravity's from the kit's release channel, as `teamrig kit update`
   reads it.
5. **On and off.** A config key turns the overlay on or off. It ships off for every AI CLI; one last change turns it on
   once each OS has its proof. Where the packages are missing or fail to load, `teamrig open` starts the AI CLI as it
   does today and the window view stays.

The port lets every part but the adapter be tested with a fake pseudo-terminal (`src/testing`), with no package and no
real terminal.

## Packages and their conditions

The adapter uses node-pty 1.1.0 (ConPTY on Windows, forkpty on macOS and Linux) and @xterm/headless 6.0.0, teamrig's
first runtime packages, as optional dependencies. A security read passed them on five conditions:

- Exact pins, never a range.
- An `npm-shrinkwrap.json` pinning node-addon-api 7.1.1 with each package's integrity hash, since an override does not
  reach a user's global install, and on Linux node-addon-api's code runs while node-pty builds.
- Loaded only by a dynamic import inside the adapter, with a test proving the fallback when the import fails.
- The pty stream and the screen model may hold anything the AI CLI prints: neither is written to disk, a log, the
  register, telemetry or an error message, and no keystroke is recorded.
- Any version bump is a new security read.

node-pty has no prebuilt binary for Linux: it builds with python3, make and a C++ compiler, and without them the
fallback holds.

## Every AI CLI, every OS

| AI CLI | Today | With the overlay |
| --- | --- | --- |
| Claude Code | teamrig-pane's dock and its update band | wrapped like the others; the dock and band retire in a follow-up once the overlay is on, after hand-started sessions have a route to it |
| Codex CLI | a split, tab or window beside the session; no version notice | needed |
| Antigravity | the same as Codex CLI | needed |

Each OS is proven on CI (`ubuntu-latest`, `macos-latest`, `windows-latest`) by a spec that starts a small fake AI CLI in
the pty, opens and closes the overlay and finds the screen restored exactly, and by one hand run of a real AI CLI.

## Order of work

1. The overlay port, its fake and the pass-through, with no package.
2. The adapter and the screen model, loading both packages from the folder they were installed in, and the fallback
   when either is missing; no package is installed yet, so every spec runs over fakes.
3. Installing the packages under their conditions, where teamrig's own install reaches every user.
4. The overlay drawing, the key and the register read.
5. The version band in the overlay.
6. `teamrig open` and `teamrig run` start every AI CLI in the overlay.
7. The proofs on CI for the three OSes.
8. The overlay turns on by default.
