/**
 * teamrig's hooks file, rewritten as one Antigravity CLI (`agy`) loads.
 *
 * agy's hooks file has its own shape (`https://antigravity.google/docs/hooks/`, read 2026-11-20 for agy 1.5.12): each
 * top-level key names a hook group, and a group maps agy's six event names to handlers. PreToolUse and PostToolUse
 * take `{ matcher, hooks }` entries, the other events a flat list of handlers. A handler is one `command` string,
 * run by `sh -c`, or by `cmd /c` on Windows, from the folder that holds the hooks file. An event name agy does not
 * know is accepted and never fires, so teamrig's file, with its own event names and `modules` key, would load and do
 * nothing. Each command line runs teamrig's kit launcher with its entry script and event words so it follows the kit's
 * verified current version across updates, names agy's host as `--host antigravity-cli` in place of the host the
 * source's line names, and carries the event as `--host-event <event>` because agy's hook input does not name it.
 *
 * A hooks file that lost a guard on the way would look like a working one, so a source this module does not know in
 * full is refused whole with a reason: a key, an event or a handler field it has no rule for, or a word the shell
 * cannot carry unchanged, or a tool matcher naming a tool `tool-matchers.ts` has no rule for. What is left out on
 * purpose is listed in `skipped`, never dropped silently. A tool matcher is rewritten in agy's tool names, since agy
 * matches its own tools' names and a Claude Code name never fires there.
 */

import type { HookLauncher } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import type { AntigravityHookEvent } from './events.ts';
import { agyMatcherOf } from './tool-matchers.ts';

/** One command hook as agy reads it. */
export interface AntigravityHookHandler {
  readonly type: 'command';
  /** The line `sh -c` or `cmd /c` runs. */
  readonly command: string;
  /** Seconds. Always written: agy's own default is 30. */
  readonly timeout: number;
}

export interface AntigravityMatcherGroup {
  /** A regular expression on the tool's name; `*` matches every tool. */
  readonly matcher: string;
  readonly hooks: readonly AntigravityHookHandler[];
}

/** The events agy matches on a tool's name; the other four take a flat list of handlers. */
type ToolEvent = Extract<AntigravityHookEvent, 'PreToolUse' | 'PostToolUse'>;
type FlatEvent = Exclude<AntigravityHookEvent, ToolEvent>;

export type AntigravityHookGroup = Readonly<
  Partial<Record<ToolEvent, readonly AntigravityMatcherGroup[]> & Record<FlatEvent, readonly AntigravityHookHandler[]>>
>;

/** agy's file: one named group, teamrig's, holding every handler. */
export type AntigravityHooksFile = Readonly<Record<string, AntigravityHookGroup>>;

/** Why a handler of teamrig's file is not in the agy one. */
export type SkipReason = 'event agy lacks' | 'rewake agy lacks' | 'matcher agy cannot hold' | 'tool agy lacks';

export interface SkippedHandler {
  readonly event: string;
  readonly matcher?: string;
  /** The handler's command and arguments as teamrig's file holds them. */
  readonly words: readonly string[];
  readonly reason: SkipReason;
}

/** The shell agy runs a hook's command line with: `cmd` on Windows, `sh` everywhere else. */
export type HookShell = 'sh' | 'cmd';

export interface AntigravityHooksFileOptions {
  /**
   * The kit launcher each line runs, with the entry script and the event as its words: a line naming it holds no
   * version and no plugin folder, so it follows the kit's verified current version across updates.
   */
  readonly launcher: HookLauncher;
  readonly shell: HookShell;
  /** The hook group's name in agy's file, which `/hooks` shows; `teamrig` when not given. */
  readonly groupName?: string;
}

export type AntigravityHooksFileResult =
  | { readonly ok: true; readonly file: AntigravityHooksFile; readonly skipped: readonly SkippedHandler[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Where each of teamrig's events runs on agy. agy has no prompt event; PreInvocation runs before every model call
 * and sees the last prompt, so what teamrig hooks to a typed prompt runs there.
 */
const AGY_EVENT_OF: Readonly<Record<string, AntigravityHookEvent>> = {
  SessionStart: 'SessionStart',
  UserPromptSubmit: 'PreInvocation',
  PreToolUse: 'PreToolUse',
  PostToolUse: 'PostToolUse',
  Stop: 'Stop',
};

/** teamrig's events that agy 1.5.12 does not fire. */
const EVENTS_AGY_LACKS: readonly string[] = [
  'PermissionRequest',
  'PostToolUseFailure',
  'Elicitation',
  'ElicitationResult',
  'StopFailure',
  'PreCompact',
  'PostCompact',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
];

const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';
const DEFAULT_TIMEOUT_SECONDS = 15;
const DEFAULT_GROUP_NAME = 'teamrig';
const EVERY_TOOL = '*';
const EVENT_FLAG = '--host-event';
const HOST_FLAG = '--host';
/** This adapter's id in teamrig's host table, which each hook line names so the run loads agy's ports. */
export const ANTIGRAVITY_CLI_HOST = declaration.id;

const FILE_KEYS: readonly string[] = ['description', 'modules', 'hooks'];
const GROUP_KEYS: readonly string[] = ['matcher', 'hooks'];
const HANDLER_KEYS: readonly string[] = ['type', 'command', 'args', 'timeout', 'asyncRewake'];

const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u;
const SH_PLAIN_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/u;
const CMD_PLAIN_WORD = /^[A-Za-z0-9_+:./\\-]+$/u;
const TRAILING_BACKSLASHES = /\\+$/u;

/**
 * Characters a `cmd` line cannot carry as text: a quote ends the quoting, `%` and `!` start a variable even inside
 * quotes (`!` when delayed expansion is on), and a line break ends the line.
 */
const CMD_UNSAFE = ['"', '%', '!', '\r', '\n', '\0'] as const;
const SH_UNSAFE = ['\r', '\n', '\0'] as const;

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

function isToolEvent(event: AntigravityHookEvent): event is ToolEvent {
  return event === 'PreToolUse' || event === 'PostToolUse';
}

function recordOf(value: unknown, what: string, keys: readonly string[]): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new UnknownSource(`${what} is not a JSON object`);
  }
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) {
    throw new UnknownSource(`${what} holds the key ${unknown}, which the Antigravity hooks file has no rule for`);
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
  if (AGY_EVENT_OF[name] === undefined && !EVENTS_AGY_LACKS.includes(name)) {
    throw new UnknownSource(`the hooks file names the event ${name}, which the Antigravity hooks file has no rule for`);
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

function shWord(word: string): string {
  return SH_PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * A word inside `cmd` quotes reaches the program through the C runtime's rule, where a backslash before a quote
 * escapes it: the word's last backslashes are doubled so the closing quote stays a quote.
 */
function cmdWord(word: string): string {
  return CMD_PLAIN_WORD.test(word) ? word : `"${word.replace(TRAILING_BACKSLASHES, (run) => run + run)}"`;
}

function checkWord(word: string, shell: HookShell, what: string): void {
  if (word === '') {
    throw new UnknownSource(`${what} holds an empty word`);
  }
  if (word.includes('${')) {
    throw new UnknownSource(`${what} holds a variable other than ${PLUGIN_ROOT}, which agy does not fill`);
  }
  if (SH_UNSAFE.some((character) => word.includes(character))) {
    throw new UnknownSource(`${what} holds a line break, which no command line carries`);
  }
  if (shell === 'cmd' && CMD_UNSAFE.some((character) => word.includes(character))) {
    throw new UnknownSource(`${what} holds a quote, a percent sign or an exclamation mark, which a cmd line cannot carry as text`);
  }
}

/**
 * The source's words without the host it names: teamrig's file is Claude Code's, whose lines say `--host claude-code`,
 * and an agy line must load agy's ports instead.
 */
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
 * launcher, its entry and event words, then the CLI's, ending with agy's host and event flags. A source line naming
 * any other script, or the plugin folder anywhere else, is refused so no hook line pins an install clone or version.
 */
function launcherWords(sourceWords: readonly string[], launcher: HookLauncher, event: AntigravityHookEvent, what: string): readonly string[] {
  const [program, script, ...rest] = withoutHost(sourceWords, what);
  const below = script?.startsWith(`${PLUGIN_ROOT}/`) === true ? script.slice(PLUGIN_ROOT.length + 1) : undefined;
  const entry = below === undefined ? undefined : launcher.entries.get(below);
  if (program === undefined || entry === undefined) {
    throw new UnknownSource(`${what} runs ${script ?? 'no script'}, which is no entry script the kit launcher runs`);
  }
  if (rest.some((word) => word.includes(PLUGIN_ROOT))) {
    throw new UnknownSource(`${what} names ${PLUGIN_ROOT} past its script, which a launcher line never holds`);
  }
  return [program, launcher.path, launcher.entryFlag, entry, launcher.eventFlag, event, ...rest, HOST_FLAG, ANTIGRAVITY_CLI_HOST, EVENT_FLAG, event];
}

function commandLine(sourceWords: readonly string[], event: AntigravityHookEvent, options: AntigravityHooksFileOptions, what: string): string {
  const words = launcherWords(sourceWords, options.launcher, event, what);
  for (const word of words) {
    checkWord(word, options.shell, what);
  }
  if (options.shell === 'sh') {
    return words.map(shWord).join(' ');
  }
  // `cmd /c "<line>"` keeps a line's quotes only when the line does not start with one.
  if (!CMD_PLAIN_WORD.test(words[0] ?? '')) {
    throw new UnknownSource(`${what} starts with a program name that needs quotes on cmd`);
  }
  return words.map(cmdWord).join(' ');
}

function skippedHandler(event: string, group: SourceGroup, handler: SourceHandler, reason: SkipReason): SkippedHandler {
  return { event, ...(group.matcher === undefined ? {} : { matcher: group.matcher }), words: handler.words, reason };
}

interface Rewrite {
  readonly groups: readonly AntigravityMatcherGroup[];
  readonly skipped: readonly SkippedHandler[];
}

/** agy's matcher for a group of a tool event: every tool when the source names none, undefined when agy has no such tool. */
function agyMatcher(group: SourceGroup, what: string): string | undefined {
  if (group.matcher === undefined) {
    return EVERY_TOOL;
  }
  const rewritten = agyMatcherOf(group.matcher);
  if (!rewritten.ok) {
    throw new UnknownSource(`${what}: ${rewritten.reason}`);
  }
  return rewritten.matcher;
}

function rewriteEvent(source: SourceEvent, event: AntigravityHookEvent, options: AntigravityHooksFileOptions): Rewrite {
  const groups: AntigravityMatcherGroup[] = [];
  const skipped: SkippedHandler[] = [];
  source.groups.forEach((group, groupIndex) => {
    const matcher = isToolEvent(event) ? agyMatcher(group, `${source.name} group ${groupIndex + 1}`) : EVERY_TOOL;
    const hooks: AntigravityHookHandler[] = [];
    group.handlers.forEach((handler, handlerIndex) => {
      if (handler.rewake) {
        skipped.push(skippedHandler(source.name, group, handler, 'rewake agy lacks'));
        return;
      }
      // Only the tool events match; a matcher anywhere else narrows a handler agy would run on every firing.
      if (group.matcher !== undefined && !isToolEvent(event)) {
        skipped.push(skippedHandler(source.name, group, handler, 'matcher agy cannot hold'));
        return;
      }
      if (matcher === undefined) {
        skipped.push(skippedHandler(source.name, group, handler, 'tool agy lacks'));
        return;
      }
      const what = `${source.name} group ${groupIndex + 1}, handler ${handlerIndex + 1}`;
      hooks.push({ type: 'command', command: commandLine(handler.words, event, options, what), timeout: handler.timeout });
    });
    if (hooks.length > 0 && matcher !== undefined) {
      groups.push({ matcher, hooks });
    }
  });
  return { groups, skipped };
}

function rewrite(events: readonly SourceEvent[], options: AntigravityHooksFileOptions): AntigravityHooksFileResult {
  const matched: Partial<Record<ToolEvent, AntigravityMatcherGroup[]>> = {};
  const flat: Partial<Record<FlatEvent, AntigravityHookHandler[]>> = {};
  const skipped: SkippedHandler[] = [];
  for (const source of events) {
    const event = AGY_EVENT_OF[source.name];
    if (event === undefined) {
      for (const group of source.groups) {
        skipped.push(...group.handlers.map((handler) => skippedHandler(source.name, group, handler, 'event agy lacks')));
      }
      continue;
    }
    const rewritten = rewriteEvent(source, event, options);
    skipped.push(...rewritten.skipped);
    if (rewritten.groups.length === 0) {
      continue;
    }
    if (isToolEvent(event)) {
      matched[event] = [...(matched[event] ?? []), ...rewritten.groups];
    } else {
      flat[event] = [...(flat[event] ?? []), ...rewritten.groups.flatMap((group) => group.hooks)];
    }
  }
  const group: AntigravityHookGroup = { ...flat, ...matched };
  return { ok: true, file: { [options.groupName ?? DEFAULT_GROUP_NAME]: group }, skipped };
}

/**
 * Rewrites teamrig's parsed hooks file for agy: its events on agy's six, one command line for the host's shell running
 * the kit launcher with the entry script and the agy event, and each handler's own timeout.
 */
export function antigravityHooksFile(source: unknown, options: AntigravityHooksFileOptions): AntigravityHooksFileResult {
  // agy runs a hook from the folder of its hooks file, so a relative path would be read from there, not the kit.
  if (!ABSOLUTE_PATH.test(options.launcher.path)) {
    return { ok: false, reason: 'the kit launcher path is not an absolute path' };
  }
  if (options.groupName !== undefined && options.groupName.trim() === '') {
    return { ok: false, reason: 'the hook group name is empty' };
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
