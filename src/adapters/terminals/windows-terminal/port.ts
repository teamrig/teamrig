import {
  INTERFACE_VERSION,
  powerShellRequest,
  windowsCommandLine,
  type OpenAnswer,
  type PaneAnswer,
  type PaneOpen,
  type StartOutcome,
  type StartRequest,
  type TerminalDeps,
  type TerminalPort,
  type Unserved,
} from '../../../plugin-api/index.ts';
import { FOCUS_EXIT, FOCUS_SCRIPT, FOCUS_TITLE_VAR, KEEP_FOCUS_ARGS_VAR, KEEP_FOCUS_EXIT, KEEP_FOCUS_PROGRAM_VAR, KEEP_FOCUS_SCRIPT } from './scripts.ts';

const UNSERVED: Unserved = { kind: 'unserved' };

/**
 * Windows Terminal re-reads its command line: `;` starts its next command, and it may expand `%VAR%` and re-quote
 * `"`. teamrig's own arguments (ids, base64url) never hold these; a path might.
 */
const UNSAFE = /[;"%\p{Cc}]/u;

/** The first of the request's texts Windows Terminal would misread, if any, as a failure saying so. */
function misread(texts: readonly string[]): { readonly kind: 'failed'; readonly why: string } | undefined {
  const unsafe = texts.find((text) => UNSAFE.test(text));
  return unsafe === undefined ? undefined : { kind: 'failed', why: `Windows Terminal would misread ${JSON.stringify(unsafe)} (it holds ; " % or a control character)` };
}

/** What a launch that started nothing answers. */
function notStarted(outcome: Exclude<StartOutcome, { kind: 'started' }>): { readonly kind: 'failed'; readonly why: string } {
  return { kind: 'failed', why: outcome.kind === 'missing' ? 'Windows Terminal is not installed' : outcome.error };
}

/**
 * The launcher that opens the pane's tab: `-w 0` is the most recent window; a name is the window of that name, made
 * when none is open. `--profile` gives the tab that profile's icon, colours and settings; the tab still runs the
 * pane's command, not the profile's own command line.
 */
export function launcherOf(request: PaneOpen): StartRequest {
  const { title, folder, argv, window, profile } = request;
  const profiled = profile === undefined ? [] : ['--profile', profile];
  return { command: 'wt.exe', args: ['-w', window ?? '0', 'new-tab', ...profiled, '--title', title, '-d', folder, '--', ...argv], cwd: request.folder, mode: 'exit' };
}

/** A launch through the keep-focus script: the start it was, and whether the focus stayed with the new tab. */
interface KeptStart {
  readonly outcome: StartOutcome;
  readonly focusLost: boolean;
}

/** What the keep-focus script's exit says of the launch, as a plain start would have said it, and whether the focus was lost. */
function keptStartOf(launcher: StartRequest, code: number): KeptStart {
  // The tab is open in both; focusLost says the hand-back failed, which the caller logs (T6723).
  return code === KEEP_FOCUS_EXIT.focusLost ? { outcome: { kind: 'started', end: 'exited' }, focusLost: true } : { outcome: keptOutcomeOf(launcher, code), focusLost: false };
}

function keptOutcomeOf(launcher: StartRequest, code: number): StartOutcome {
  switch (code) {
    case 0:
      return { kind: 'started', end: 'exited' };
    case KEEP_FOCUS_EXIT.running:
      return { kind: 'started', end: 'running' };
    case KEEP_FOCUS_EXIT.missing:
      return { kind: 'missing' };
    case KEEP_FOCUS_EXIT.launcherFailed:
      return { kind: 'failed', error: `${launcher.command} exited with an error` };
    default:
      return { kind: 'failed', error: `the script that keeps the focus failed (exit ${code})` };
  }
}

/**
 * What the focus script's exit code answers: done, selected when Windows' foreground lock kept another app's window in
 * front of the selected tab, gone when no tab has the title, else failed with why.
 */
function focusAnswerOf(code: number): PaneAnswer {
  switch (code) {
    case 0:
      return { kind: 'done' };
    case FOCUS_EXIT.behind:
      return { kind: 'selected' };
    case FOCUS_EXIT.noTab:
      return { kind: 'gone' };
    default:
      return { kind: 'failed', why: `Windows Terminal could not be searched (exit ${code})` };
  }
}

/**
 * The Windows Terminal port: a pane is a tab opened by `wt.exe new-tab --title`, in the window named for it, and its
 * title is the id it answers and finds the tab by again, through UI Automation. It opens and focuses panes
 * and serves nothing else, as its declaration says.
 */
export function windowsTerminalPort(deps: TerminalDeps): TerminalPort {
  /** Starts the launcher through the keep-focus script. Without Windows PowerShell, it starts plainly: the tab then takes the focus rather than not opening at all. */
  async function startKeepingFocus(launcher: StartRequest): Promise<KeptStart> {
    const { program, args } = powerShellRequest(KEEP_FOCUS_SCRIPT);
    const env = { ...deps.env, [KEEP_FOCUS_PROGRAM_VAR]: launcher.command, [KEEP_FOCUS_ARGS_VAR]: windowsCommandLine(launcher.args) };
    // Hidden: a run from a hidden background program (an idle pass's reopen) would open powershell a console window.
    const outcome = await deps.processes.runHidden({ command: program, args, cwd: launcher.cwd, env });
    return outcome.kind === 'exited' ? keptStartOf(launcher, outcome.code) : { outcome: await deps.processes.start(launcher), focusLost: false };
  }

  return {
    capabilities: async () => ({ requests: ['open', 'focus'], interfaces: [INTERFACE_VERSION], seesDraft: false }),
    open: async (request: PaneOpen): Promise<OpenAnswer> => {
      const named = [request.window, request.profile].filter((text) => text !== undefined);
      const refused = misread([request.title, request.folder, ...named, ...request.argv]);
      if (refused !== undefined) {
        return refused;
      }
      const launcher = launcherOf(request);
      const { outcome, focusLost } = request.focus === 'keep' ? await startKeepingFocus(launcher) : { outcome: await deps.processes.start(launcher), focusLost: false };
      if (outcome.kind !== 'started') {
        return notStarted(outcome);
      }
      return focusLost ? { kind: 'opened', pane: request.title, focusLost: true } : { kind: 'opened', pane: request.title };
    },
    // wt.exe split-pane acts on the most recent window's active pane, which need not be the caller's (T5831, T5870).
    split: async () => UNSERVED,
    focus: async (pane: string): Promise<PaneAnswer> => {
      const { program, args } = powerShellRequest(FOCUS_SCRIPT);
      const outcome = await deps.processes.runHidden({ command: program, args, cwd: deps.cwd, env: { ...deps.env, [FOCUS_TITLE_VAR]: pane } });
      switch (outcome.kind) {
        case 'exited':
          return focusAnswerOf(outcome.code);
        case 'missing':
          return { kind: 'failed', why: 'Windows PowerShell is not installed' };
        case 'failed':
          return { kind: 'failed', why: outcome.error };
      }
    },
    close: async () => UNSERVED,
    restart: async () => UNSERVED,
    rename: async () => UNSERVED,
    deliver: async () => UNSERVED,
    isIdle: async () => UNSERVED,
    list: async () => UNSERVED,
  };
}
