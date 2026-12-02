import { isRecord, recordField, stringField, type JsonRecord, type StatusLine, type StatusLineAnswer, type StatusLineCache, type StatusReading } from '../../../plugin-api/index.ts';
import { objectOf } from './json.ts';

/**
 * How `teamrig statusline install` and `uninstall` change Claude Code's `statusLine` setting. With no
 * status line, the kit's launcher becomes it. With one already there, the launcher goes in front of it
 * in a pipe (`<launcher> --pass | <theirs>`): it saves the week's reading, then hands the same input on,
 * so their command runs and shows exactly as before. A launcher left with `--pass` and nothing piped after it, as when
 * their command was cut out by hand, makes Claude Code show the raw status input, so install puts the bare launcher
 * back. Uninstall takes the launcher back out.
 */

/** The settings key Claude Code reads the status line from. */
export const STATUS_LINE_KEY = 'statusLine';
const PASS_PIPE = ' --pass | ';

/** The command that runs the launcher. Claude Code runs it in a shell, where forward slashes work on every system. */
export function launcherCommand(launcher: string): string {
  return `node "${launcher.replaceAll('\\', '/')}"`;
}

/** Puts the launcher in as the status line, in front of the one already there. */
export function planInstall(settings: JsonRecord, launcher: string): StatusLineAnswer {
  const own = launcherCommand(launcher);
  const current = currentCommand(settings);
  if (!current.ok) {
    return current;
  }
  const before = current.value;
  if (before === undefined) {
    const after = own;
    return { ok: true, value: { settings: { ...settings, [STATUS_LINE_KEY]: { type: 'command', command: after } }, before, after } };
  }
  if (passesToNothing(before, own)) {
    return { ok: true, value: { settings: withCommand(settings, own), before, after: own } };
  }
  if (isLaunchedBy(before, own)) {
    return { ok: true, value: { settings: undefined, before, after: before } };
  }
  const operator = compoundOperator(before);
  if (operator !== undefined) {
    return {
      ok: false,
      problem: `the status line already there is a shell line with ${operator}, which the pipe in front would split: put it in a script, make that the status line, and run install again`,
    };
  }
  const after = `${own}${PASS_PIPE}${before}`;
  return { ok: true, value: { settings: withCommand(settings, after), before, after } };
}

/** Takes the launcher back out: the status line that was there before it returns, or none when there was none. */
export function planUninstall(settings: JsonRecord, launcher: string): StatusLineAnswer {
  const own = launcherCommand(launcher);
  const current = currentCommand(settings);
  if (!current.ok) {
    return current;
  }
  const before = current.value;
  if (before === undefined || !isLaunchedBy(before, own)) {
    return { ok: true, value: { settings: undefined, before, after: before } };
  }
  if (before === own || passesToNothing(before, own)) {
    const rest = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== STATUS_LINE_KEY));
    return { ok: true, value: { settings: rest, before, after: undefined } };
  }
  if (!before.startsWith(`${own}${PASS_PIPE}`)) {
    return { ok: false, problem: `the status line starts with the launcher but was changed by hand: edit ${STATUS_LINE_KEY}.command yourself` };
  }
  const after = before.slice(own.length + PASS_PIPE.length);
  return { ok: true, value: { settings: withCommand(settings, after), before, after } };
}

function isLaunchedBy(command: string, own: string): boolean {
  return command === own || command.startsWith(`${own} `);
}

/** The launcher passing the status input on with no command after it, a pipe left open or none: Claude Code would show that input raw. */
function passesToNothing(command: string, own: string): boolean {
  return command.startsWith(`${own} `) && /^--pass(\s*\|)?$/.test(command.slice(own.length).trim());
}

/** The settings with the status line's command set to `command`, its other fields kept. */
function withCommand(settings: JsonRecord, command: string): JsonRecord {
  return { ...settings, [STATUS_LINE_KEY]: { ...statusLineOf(settings), command } };
}

function statusLineOf(settings: JsonRecord): JsonRecord {
  const value = settings[STATUS_LINE_KEY];
  return isRecord(value) ? value : {};
}

type Command = { readonly ok: true; readonly value: string | undefined } | { readonly ok: false; readonly problem: string };

/** The status line's command; undefined when there is no status line. A status line without a command is refused. */
function currentCommand(settings: JsonRecord): Command {
  const value = settings[STATUS_LINE_KEY];
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  const command = isRecord(value) ? stringField(value, 'command') : undefined;
  return command === undefined ? { ok: false, problem: `${STATUS_LINE_KEY} has no command string, so nothing can be added in front of it` } : { ok: true, value: command };
}

/**
 * The first `&&`, `||`, `;` or line break outside quotes, named for a message: a pipe in front of such a
 * line would feed only the part before it. A backslash escapes the next character, as in a POSIX shell.
 */
export function compoundOperator(command: string): string | undefined {
  let quote: string | undefined;
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at];
    if (char === '\\' && quote !== "'") {
      at += 1;
    } else if (quote !== undefined) {
      quote = char === quote ? undefined : quote;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '&' || char === '|') {
      if (command[at + 1] === char) {
        return `"${char}${char}"`;
      }
    } else if (char === ';') {
      return '";"';
    } else if (char === '\n' || char === '\r') {
      return 'a line break';
    }
  }
  return undefined;
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function told(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

const TRANSCRIPT_SUFFIX = '.jsonl';

/** The session id of a status input: `session_id`, else the transcript's file name, which Claude Code names by it. */
function sessionIdOf(status: JsonRecord): string | undefined {
  const id = stringField(status, 'session_id');
  if (id !== undefined) {
    return id;
  }
  const file = stringField(status, 'transcript_path')?.split(/[\\/]/).at(-1);
  return file?.endsWith(TRANSCRIPT_SUFFIX) === true ? file.slice(0, -TRANSCRIPT_SUFFIX.length) : file;
}

/**
 * The reading of Claude Code's status line input, the JSON object it writes to the command's stdin. The folder is
 * `workspace.current_dir`, else `cwd`; `effort.level` comes only for a model that takes one; `version` is Claude Code's.
 */
function parse(input: string): StatusReading | undefined {
  const status = objectOf(input);
  if (status === undefined) {
    return undefined;
  }
  const workspace = recordField(status, 'workspace');
  const context = recordField(status, 'context_window');
  return {
    sessionId: sessionIdOf(status),
    cwd: (workspace === undefined ? undefined : stringField(workspace, 'current_dir')) ?? stringField(status, 'cwd') ?? '',
    agentName: told(recordField(status, 'agent')?.['name']),
    model: told(recordField(status, 'model')?.['display_name']),
    effort: told(recordField(status, 'effort')?.['level']),
    hostVersion: told(status['version']),
    costUsd: finite(recordField(status, 'cost')?.['total_cost_usd']),
    contextUsedPct: finite(context?.['used_percentage']),
    contextInputTokens: finite(context?.['total_input_tokens']),
  };
}

/**
 * The fields `parse` and the usage meter's `weekReading` draw the line and the plan reading from. The running cost,
 * durations and context use change at every redraw and are not shown, so they are left out: the snapshot keeps the
 * last value the core saw, at most the cache's time old.
 */
const cache: StatusLineCache = {
  session: ['session_id'],
  fields: [['session_id'], ['workspace', 'current_dir'], ['cwd'], ['agent', 'name'], ['model', 'display_name'], ['effort', 'level'], ['version'], ['rate_limits']],
};

/** Claude Code's status line. */
export const statusLine: StatusLine = { setting: STATUS_LINE_KEY, parse, install: planInstall, uninstall: planUninstall, cache };
