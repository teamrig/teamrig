/**
 * teamrig's hooks file, rewritten as one Codex CLI 0.170.0 loads.
 *
 * Codex reads a hooks file with every unknown top-level field refused (`HooksFile` in
 * `codex-rs/config/src/hook_config.rs`, tag rust-v0.170.0), so teamrig's own file, with its `modules` key, does not
 * load there at all. A handler is one command line, `command` on Linux and macOS and `commandWindows` on Windows, run
 * in the session's shell: on Windows that is PowerShell, and `cmd /C` only when Codex names no shell
 * (`core/src/session/mod.rs` and `hooks/src/engine/command_runner.rs` in `codex-rs`, tag rust-v0.172.0). There is no
 * `args` list and no rewake (`HookHandlerConfig` in `codex-rs/protocol/src/hooks.rs`).
 *
 * A hooks file that lost a guard on the way would look like a working one, so a source this module does not know in
 * full is refused whole with a reason: a key, an event or a handler field it has no rule for, or a word neither shell
 * can carry unchanged. What is left out on purpose is listed in `skipped`, never dropped silently. A matcher is kept
 * as it is, but for Claude Code tool names Codex does not match itself: Codex matches its shell under `Bash` and its
 * patch under the edit names, but its question tool only as `request_user_input`, so a matcher naming
 * `AskUserQuestion` gains that name (seen live, T5585).
 *
 * teamrig's file is Claude Code's, whose lines say `--host claude-code`; a Codex line names `--host codex-cli` in its
 * place, so the hook loads Codex's ports (its tool calls, its reply shape) and runs in a team that lists only Codex.
 */

import type { HookLauncher } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { isSharedHookEvent, type SharedHookEvent } from './events.ts';

/** One command hook as Codex reads it. */
export interface CodexHookHandler {
  readonly type: 'command';
  /** The line a POSIX shell runs. */
  readonly command: string;
  /** The line PowerShell or `cmd /C` runs, so it is written to read the same in both. */
  readonly commandWindows: string;
  /** Seconds. Always written: Codex's own default is 600. */
  readonly timeout: number;
  /** `0` stops Codex from moving a long context to a file and handing the model only its start. */
  readonly additionalContextLimit?: 0;
}

export interface CodexMatcherGroup {
  readonly matcher?: string;
  readonly hooks: readonly CodexHookHandler[];
}

export interface CodexHooksFile {
  readonly description?: string;
  readonly hooks: Readonly<Partial<Record<SharedHookEvent, readonly CodexMatcherGroup[]>>>;
}

/** Why a handler of teamrig's file is not in the Codex one. */
export type SkipReason = 'event Codex lacks' | 'rewake Codex lacks';

export interface SkippedHandler {
  readonly event: string;
  readonly matcher?: string;
  /** The handler's command and arguments as teamrig's file holds them. */
  readonly words: readonly string[];
  readonly reason: SkipReason;
}

export interface CodexHooksFileOptions {
  /**
   * The kit launcher each line runs, with the entry script and the event as its words: a line naming it holds no
   * version and no plugin folder, so Codex's trust in it, given once in /hooks, outlives every update (T5278).
   */
  readonly launcher: HookLauncher;
  /** teamrig's own description names Claude Code features, so the Codex file carries one only when given. */
  readonly description?: string;
}

export type CodexHooksFileResult =
  | { readonly ok: true; readonly file: CodexHooksFile; readonly skipped: readonly SkippedHandler[] }
  | { readonly ok: false; readonly reason: string };

/** The events of teamrig's file that Codex 0.170.0 does not fire. */
const EVENTS_CODEX_LACKS: readonly string[] = ['PostToolUseFailure', 'Elicitation', 'ElicitationResult', 'StopFailure'];

/** Codex spills a hook's context past about 2,500 tokens to a file; these events carry the team rules and the inbox. */
const CONTEXT_EVENTS: readonly SharedHookEvent[] = ['SessionStart', 'UserPromptSubmit', 'SubagentStart'];
const NO_CONTEXT_LIMIT = { additionalContextLimit: 0 } as const;

/**
 * The most seconds Codex gives a handler of these events: it clamps a longer timeout and warns at every start
 * ("clamping SessionEnd hook timeout to 3s", seen live on Codex 0.171), so the file asks for no more than it gets.
 */
const EVENT_TIMEOUT_CAPS: Readonly<Partial<Record<SharedHookEvent, number>>> = { SessionEnd: 3 };

const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';
const DEFAULT_TIMEOUT_SECONDS = 15;
const HOST_FLAG = '--host';
/** This adapter's id in teamrig's host table, which each hook line names so the run loads Codex's ports. */
export const CODEX_CLI_HOST = declaration.id;

const FILE_KEYS: readonly string[] = ['description', 'modules', 'hooks'];
const GROUP_KEYS: readonly string[] = ['matcher', 'hooks'];
const HANDLER_KEYS: readonly string[] = ['type', 'command', 'args', 'timeout', 'asyncRewake'];

/** The Codex tool a Claude Code tool name in a matcher also stands for, where Codex does not match that name itself. */
const CODEX_TOOL_ALIASES: Readonly<Record<string, string>> = { AskUserQuestion: 'request_user_input' };
/** A matcher of plain tool names joined by `|`; any other regex is kept as it is, its alternatives unread. */
const PLAIN_NAME_LIST = /^[A-Za-z0-9_]+(?:\|[A-Za-z0-9_]+)*$/u;

const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u;
const POSIX_PLAIN_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/u;
const CMD_PLAIN_WORD = /^[A-Za-z0-9_+:./\\-]+$/u;
const TRAILING_BACKSLASHES = /\\+$/u;

/**
 * Characters a `cmd` line cannot carry as text: a quote ends the quoting, `%` and `!` start a variable even inside
 * quotes (`!` when delayed expansion is on), and a line break ends the line.
 */
const CMD_UNSAFE = ['"', '%', '!', '\r', '\n', '\0'] as const;
const POSIX_UNSAFE = ['\r', '\n', '\0'] as const;

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/u;
/**
 * What Windows PowerShell reads as more than text inside double quotes: a backtick, a curly double quote, which ends
 * the quoting like a plain one, and a `$` that starts a variable or an expression. A `$` before anything else is
 * text, such as the one ending an admin share's name (measured on 5.1, T7850). No quoting carries these through both
 * PowerShell and `cmd`, and the hook line does not know which of them runs it.
 */
const POWERSHELL_UNSAFE = /[`\u201C-\u201E]|\$[\p{L}\p{N}_$^?:({]/u;

class UnknownSource extends Error {}

interface SourceHandler {
  readonly words: readonly string[];
  readonly timeout: number;
  readonly rewake: boolean;
}

interface SourceGroup {
  readonly matcher: string | undefined;
  readonly handlers: readonly SourceHandler[];
}

interface SourceEvent {
  readonly name: string;
  readonly groups: readonly SourceGroup[];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function recordOf(value: unknown, what: string, keys: readonly string[]): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new UnknownSource(`${what} is not a JSON object`);
  }
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) {
    throw new UnknownSource(`${what} holds the key ${unknown}, which the Codex hooks file has no rule for`);
  }
  return value;
}

function listOf(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new UnknownSource(`${what} is not a list`);
  }
  return value;
}

function timeoutOf(value: unknown, what: string): number {
  if (value === undefined) {
    return DEFAULT_TIMEOUT_SECONDS;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new UnknownSource(`${what} holds a timeout that is not a whole number of seconds above 0`);
  }
  return value;
}

function readHandler(value: unknown, what: string): SourceHandler {
  const handler = recordOf(value, what, HANDLER_KEYS);
  if (handler['type'] !== 'command') {
    throw new UnknownSource(`${what} is not of type command`);
  }
  const command = handler['command'];
  if (typeof command !== 'string') {
    throw new UnknownSource(`${what} has no command`);
  }
  const args = handler['args'] ?? [];
  if (!isStringList(args)) {
    throw new UnknownSource(`${what} holds args that are not a list of strings`);
  }
  const rewake = handler['asyncRewake'] ?? false;
  if (typeof rewake !== 'boolean') {
    throw new UnknownSource(`${what} holds an asyncRewake that is not true or false`);
  }
  return { words: [command, ...args], timeout: timeoutOf(handler['timeout'], what), rewake };
}

function readGroup(value: unknown, what: string): SourceGroup {
  const group = recordOf(value, what, GROUP_KEYS);
  const matcher = group['matcher'];
  if (matcher !== undefined && typeof matcher !== 'string') {
    throw new UnknownSource(`${what} holds a matcher that is not a string`);
  }
  const handlers = listOf(group['hooks'], `${what}'s hooks`).map((handler, index) => readHandler(handler, `${what}, handler ${index + 1}`));
  return { matcher, handlers };
}

function readEvent(name: string, value: unknown): SourceEvent {
  if (!isSharedHookEvent(name) && !EVENTS_CODEX_LACKS.includes(name)) {
    throw new UnknownSource(`the hooks file names the event ${name}, which the Codex hooks file has no rule for`);
  }
  const groups = listOf(value, `the ${name} entry`).map((group, index) => readGroup(group, `${name} group ${index + 1}`));
  return { name, groups };
}

function readSource(source: unknown): readonly SourceEvent[] {
  const file = recordOf(source, 'the hooks file', FILE_KEYS);
  const description = file['description'];
  if (description !== undefined && typeof description !== 'string') {
    throw new UnknownSource('the hooks file holds a description that is not a string');
  }
  const modules = file['modules'];
  if (modules !== undefined && !isStringList(modules)) {
    throw new UnknownSource('the hooks file holds modules that are not a list of strings');
  }
  const hooks = file['hooks'];
  if (!isRecord(hooks)) {
    throw new UnknownSource('the hooks file has no hooks object');
  }
  return Object.entries(hooks).map(([name, value]) => readEvent(name, value));
}

function posixWord(word: string): string {
  return POSIX_PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * A word inside `cmd` quotes reaches the program through the C runtime's rule, where a backslash before a quote
 * escapes it: the word's last backslashes are doubled so the closing quote stays a quote.
 */
function cmdWord(word: string): string {
  return CMD_PLAIN_WORD.test(word) ? word : `"${word.replace(TRAILING_BACKSLASHES, (run) => run + run)}"`;
}

function checkWord(word: string, what: string): void {
  if (word === '') {
    throw new UnknownSource(`${what} holds an empty word`);
  }
  if (word.includes('${')) {
    throw new UnknownSource(`${what} holds a variable other than ${PLUGIN_ROOT}, which Codex does not fill`);
  }
  if (POSIX_UNSAFE.some((character) => word.includes(character))) {
    throw new UnknownSource(`${what} holds a line break, which no command line carries`);
  }
  if (CMD_UNSAFE.some((character) => word.includes(character))) {
    throw new UnknownSource(`${what} holds a quote, a percent sign or an exclamation mark, which a cmd line cannot carry as text`);
  }
}

/** The source's words without the `--host <id>` pair it names. */
function withoutHost(words: readonly string[], what: string): readonly string[] {
  const kept: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (word !== HOST_FLAG) {
      kept.push(word);
      continue;
    }
    if (words[index + 1] === undefined) {
      throw new UnknownSource(`${what} ends with ${HOST_FLAG} and names no host`);
    }
    index += 1;
  }
  return kept;
}

/**
 * The source's `<program> ${CLAUDE_PLUGIN_ROOT}/<entry script> <words>` as the launcher's line: the program, the
 * launcher, its entry and event words, then the CLI's. A source line naming any other script, or the plugin folder
 * anywhere else, is refused: a line holding the plugin folder would name one version's cache folder, which every
 * update moves, and Codex would run it after that folder is gone or changed.
 */
function launcherWords(sourceWords: readonly string[], launcher: HookLauncher, event: SharedHookEvent, what: string): readonly string[] {
  const [program, script, ...rest] = withoutHost(sourceWords, what);
  const below = script?.startsWith(`${PLUGIN_ROOT}/`) === true ? script.slice(PLUGIN_ROOT.length + 1) : undefined;
  const entry = below === undefined ? undefined : launcher.entries.get(below);
  if (program === undefined || entry === undefined) {
    throw new UnknownSource(`${what} runs ${script ?? 'no script'}, which is no entry script the kit launcher runs`);
  }
  if (rest.some((word) => word.includes(PLUGIN_ROOT))) {
    throw new UnknownSource(`${what} names ${PLUGIN_ROOT} past its script, which a launcher line never holds`);
  }
  return [program, launcher.path, launcher.entryFlag, entry, launcher.eventFlag, event, ...rest, HOST_FLAG, CODEX_CLI_HOST];
}

function commandLines(sourceWords: readonly string[], launcher: HookLauncher, event: SharedHookEvent, what: string): Pick<CodexHookHandler, 'command' | 'commandWindows'> {
  const words = launcherWords(sourceWords, launcher, event, what);
  for (const word of words) {
    checkWord(word, what);
  }
  const program = words[0] ?? '';
  // `cmd /C "<line>"` keeps a line's quotes only when the line does not start with one.
  if (!CMD_PLAIN_WORD.test(program)) {
    throw new UnknownSource(`${what} starts with a program name that needs quotes on cmd`);
  }
  return { command: words.map(posixWord).join(' '), commandWindows: words.map(cmdWord).join(' ') };
}

/** `matcher` with each Codex alias of the names it lists added after them, once. */
function codexMatcher(matcher: string): string {
  if (!PLAIN_NAME_LIST.test(matcher)) {
    return matcher;
  }
  const names = matcher.split('|');
  const aliases = names.flatMap((name) => CODEX_TOOL_ALIASES[name] ?? []).filter((alias) => !names.includes(alias));
  return [...names, ...new Set(aliases)].join('|');
}

function skippedHandler(event: string, group: SourceGroup, handler: SourceHandler, reason: SkipReason): SkippedHandler {
  return { event, ...(group.matcher === undefined ? {} : { matcher: group.matcher }), words: handler.words, reason };
}

interface Rewrite {
  readonly groups: readonly CodexMatcherGroup[];
  readonly skipped: readonly SkippedHandler[];
}

function rewriteEvent(event: SharedHookEvent, source: SourceEvent, launcher: HookLauncher): Rewrite {
  const groups: CodexMatcherGroup[] = [];
  const skipped: SkippedHandler[] = [];
  const limit = CONTEXT_EVENTS.includes(event) ? NO_CONTEXT_LIMIT : {};
  const cap = EVENT_TIMEOUT_CAPS[event];
  source.groups.forEach((group, groupIndex) => {
    const hooks: CodexHookHandler[] = [];
    group.handlers.forEach((handler, handlerIndex) => {
      if (handler.rewake) {
        skipped.push(skippedHandler(event, group, handler, 'rewake Codex lacks'));
        return;
      }
      const what = `${event} group ${groupIndex + 1}, handler ${handlerIndex + 1}`;
      const timeout = cap === undefined ? handler.timeout : Math.min(handler.timeout, cap);
      hooks.push({ type: 'command', ...commandLines(handler.words, launcher, event, what), timeout, ...limit });
    });
    if (hooks.length > 0) {
      groups.push({ ...(group.matcher === undefined ? {} : { matcher: codexMatcher(group.matcher) }), hooks });
    }
  });
  return { groups, skipped };
}

function rewrite(events: readonly SourceEvent[], options: CodexHooksFileOptions): CodexHooksFileResult {
  const hooks: Partial<Record<SharedHookEvent, readonly CodexMatcherGroup[]>> = {};
  const skipped: SkippedHandler[] = [];
  for (const source of events) {
    const { name } = source;
    if (!isSharedHookEvent(name)) {
      for (const group of source.groups) {
        skipped.push(...group.handlers.map((handler) => skippedHandler(name, group, handler, 'event Codex lacks')));
      }
      continue;
    }
    const rewritten = rewriteEvent(name, source, options.launcher);
    skipped.push(...rewritten.skipped);
    if (rewritten.groups.length > 0) {
      hooks[name] = rewritten.groups;
    }
  }
  const file: CodexHooksFile = { ...(options.description === undefined ? {} : { description: options.description }), hooks };
  return { ok: true, file, skipped };
}

/**
 * Rewrites teamrig's parsed hooks file for Codex: the events both have, one command line per shell running the kit
 * launcher, each handler's own timeout, and the context limit off where the team rules and the inbox arrive.
 */
export function codexHooksFile(source: unknown, options: CodexHooksFileOptions): CodexHooksFileResult {
  // A relative path would be read from the folder the hook starts in, which is the project's, not the kit's.
  if (!ABSOLUTE_PATH.test(options.launcher.path)) {
    return { ok: false, reason: 'the kit launcher path is not an absolute path' };
  }
  // Only on Windows: a POSIX shell takes the same characters as text in single quotes.
  if (WINDOWS_PATH.test(options.launcher.path) && POWERSHELL_UNSAFE.test(options.launcher.path)) {
    return { ok: false, reason: 'the kit launcher path holds a backtick, a curly quote or a dollar sign before a name, which PowerShell does not read as text' };
  }
  try {
    return rewrite(readSource(source), options);
  } catch (error) {
    if (error instanceof UnknownSource) {
      return { ok: false, reason: error.message };
    }
    throw error;
  }
}
