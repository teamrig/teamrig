import { posix, win32 } from 'node:path';
import { CONFIG_GUARD_KEYS } from '../config/owner-gated.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import type { ProgramsContext } from '../package-guard/programs.ts';
import type { EditCall, EditedFile, FileRoutes, HookEvent, HookReply, TextChange, TextReplacement } from '../ports/host/index.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { opaqueGuardedWords, runsOfReadings, teamrigLaunchOf } from './exec-guard.ts';
import { chatFolderRefusalOf, namesChatFolder } from './chat-folder-line.ts';
import { aliasFormOf, nativePathOf, openedNameOf, samePathKey } from './path-spelling.ts';
import { hostCopiesRefusalOf, isHostCopy, namesHostCopies } from './host-copies-guard.ts';
import { namesOwnerProofFile, ownerProofFilesRefusalOf } from './owner-proof-files-guard.ts';
import { heldBack, refusal } from './permission.ts';
import { readRouteOf } from './read-route.ts';
import { namesTeamConfig, TEAM_CONFIG_FILE } from './team-config-line.ts';
import { isLoneTeamrigView } from './teamrig-view-line.ts';

/**
 * The service-role guard (T2984, security condition C2): a service role lets its holders run a few teamrig commands
 * past every permission check, so who holds one is a permission, an owner gate. A session's `teamrig roles grant` or
 * `revoke` therefore always asks the owner, whatever `--yes` says (refused when asks are off), and the route allow
 * never lets one through, as it allows only what every guard passed. A session's own write of an owner-gated key
 * (CONFIG_GUARD_KEYS: `serviceRoles`, the roles, the guards and allow rules, the commands teamrig runs, the plugin
 * folders a launch loads; and the retired keys an older teamrig still acts on)
 * is refused: a file tool whose result changes one in any team's config, or cannot be read, by any spelling that
 * reaches the file (T2984), and a shell line that may name a team config file at all (`namesTeamConfig`, #2199),
 * since a shell line's writes cannot be told from its reads (`teamrig view` and the host's file read tool stay open). The config's other keys stay a
 * session's to edit. Like the pass-record guard it reads only the call: a script the session writes and starts still reaches the file, as
 * sessions and the owner share one account (stopgap T791). A teamrig call whose subcommand is only known when it runs,
 * and a shell fed by a pipe, are the exec guard's to refuse.
 *
 * It holds a team's exec audit log the same way (#870): the log carries every privileged command's approval and the
 * runtime pin's, so a session's file tool writing it, by any spelling that reaches it, and a shell line naming it are
 * refused; only `teamrig exec` appends to it, and `teamrig exec status`, `teamrig view` and the host's file read tool read it. And it holds each
 * team's folder of checked terminal host copies (`host-copies-guard.ts`, #2282), which teamrig runs, and
 * refuses a shell line that names a team's chat folder (`chat-folder-line.ts`, #2806), whose outbox speaks as the lead,
 * or one of its owner proof files (`owner-proof-files-guard.ts`, T7863), which say what the owner's key signed.
 */

/** The `teamrig roles` commands that change who holds a role. */
export const ROLE_CHANGES: ReadonlySet<string> = new Set(['grant', 'revoke']);

export interface ServiceRoleGuardEnv {
  /** The folder the call runs in when the event names none. */
  readonly cwd: string;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  /** The team config file, or undefined when the hook found no team config to keep; its kit home holds every team's. */
  readonly configPath: string | undefined;
  /** A team config's text now, by its absolute path, or undefined when there is none. */
  readonly readConfig: (path: string) => Promise<string | undefined>;
  /** The real path of an existing path (links and case resolved), or undefined when nothing is there. */
  readonly canonical: (path: string) => Promise<string | undefined>;
  /** The host's file read and search tools, which a refusal names; undefined on a host that reads files through its shell. */
  readonly fileRoutes: FileRoutes | undefined;
}

/** A team config's file name, or its 8.3 short name (`CONFIG~1.JSO`), as a path's last segment. */
const CONFIG_NAME = /^config(?:\.json|~\d+\.jso)$/i;

/** A team's exec audit log by its tail, on a path in its compare form: `teams/<team>/exec/audit.jsonl`, its 8.3 short name too. */
export const EXEC_LOG_FILE = /(?:^|\/)teams\/+[^/]+\/+exec\/+audit(?:\.jsonl|~\d+\.jso)$/i;

/** The exec audit log's file name, or its 8.3 short name, as a path's last segment. */
const EXEC_LOG_NAME = /^audit(?:\.jsonl|~\d+\.jso)$/i;

/** The exec audit log in a shell line: `exec/audit.jsonl`, either slash, its short name too. */
const EXEC_LOG_WORD = /(?<![\w-])exec[\\/]+audit(?:\.jsonl|~\d+\.jso)(?![\w-]|\.+[\w-])/i;

/** `audit.jsonl` as a file name of its own, which names the log from inside a team's exec folder. */
const EXEC_LOG_BARE = /(?<![\w.-])audit(?:\.jsonl|~\d+\.jso)(?![\w-]|\.+[\w-])/i;

/** A team's exec folder, on a path in its compare form. */
const EXEC_FOLDER = /(?:^|\/)teams\/+[^/]+\/+exec$/i;

/** A team's exec folder named in a shell line, either slash, a trailing one too, but no folder inside it. */
const EXEC_FOLDER_WORD = /(?<![\w.-])teams[\\/]+[^\\/\s'"`;&|]+[\\/]+exec(?![\w.-]|[\\/]+[\w.-])/i;

/** True when the words run `roles grant` or `roles revoke`, or a `roles` command only known when it runs. */
function startsRoleChange(words: readonly ShellWord[]): boolean {
  const [group, action] = words;
  return group !== undefined && !group.dynamic && group.text === 'roles' && action !== undefined && (action.dynamic || ROLE_CHANGES.has(action.text));
}

/**
 * The absolute path of the team config a file tool's path names, or undefined for another file. Any team's config
 * counts, not only the session's own, as each team's guards read their own (T3083). It is told by the same tail the
 * shell check uses, so the kit home's spelling (a Git Bash `/c/` drive, a `\\?\` long path) cannot hide it and a
 * session with no team config of its own is still held to it; then by its real path, so a link to one is one too
 * (T2984).
 */
async function teamConfigOf(path: string, cwd: string, env: ServiceRoleGuardEnv): Promise<string | undefined> {
  const native = nativePathOf(path, env.platform);
  const key = samePathKey(native, cwd, env.platform);
  if (env.configPath !== undefined && key === samePathKey(env.configPath, cwd, env.platform)) {
    return env.configPath;
  }
  const absolute = (env.platform === 'win32' ? win32 : posix).resolve(cwd, native);
  if (TEAM_CONFIG_FILE.test(key)) {
    return absolute;
  }
  const real = await env.canonical(absolute);
  return real !== undefined && TEAM_CONFIG_FILE.test(samePathKey(real, cwd, env.platform)) ? real : undefined;
}

/**
 * True when a file tool's path is a team's exec audit log: by its tail in any spelling, by its real path, so a link
 * to it is it too, or by its file name through a Windows alias form, which no path ties to one file.
 */
async function isExecLog(path: string, cwd: string, env: ServiceRoleGuardEnv): Promise<boolean> {
  if (env.platform === 'win32' && aliasFormOf(path) !== undefined && EXEC_LOG_NAME.test(openedNameOf(path))) {
    return true;
  }
  const native = nativePathOf(path, env.platform);
  if (EXEC_LOG_FILE.test(samePathKey(native, cwd, env.platform))) {
    return true;
  }
  const real = await env.canonical((env.platform === 'win32' ? win32 : posix).resolve(cwd, native));
  return real !== undefined && EXEC_LOG_FILE.test(samePathKey(real, cwd, env.platform));
}

/**
 * True when a shell line names a team's exec audit log: `exec/audit.jsonl`, or `audit.jsonl` run from a team's exec
 * folder or on a line that names one, as a line that changes into it first does.
 */
function namesExecLog(command: string, cwd: string, env: ServiceRoleGuardEnv): boolean {
  const inExecFolder = EXEC_FOLDER.test(samePathKey(cwd, env.cwd, env.platform)) || EXEC_FOLDER_WORD.test(command);
  return EXEC_LOG_WORD.test(command) || (inExecFolder && EXEC_LOG_BARE.test(command));
}

function execLogRefusalOf(reach: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig exec log guard: ${reach}. The exec audit log is hash-chained and only teamrig exec appends to it; its ` +
    "approvals, a runtime pin's (teamrig exec node-pin) too, are the security reviewer's, so a line a session writes by " +
    `hand has none and breaks or fails the chain. Read it with \`teamrig exec status\` or ${readRouteOf(routes)}, and do not retry ` +
    'this or route around it: a log that looks wrong goes to the lead.'
  );
}

/** The config text as JSON, or undefined when there is none or it is no JSON object. */
function configOf(text: string | undefined): JsonRecord | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** A key's value as text to compare, `null` when the config or any step of the path lacks it. */
function valueAt(config: JsonRecord | undefined, keyPath: readonly string[]): string {
  let at: unknown = config;
  for (const step of keyPath) {
    at = isRecord(at) ? at[step] : undefined;
  }
  return JSON.stringify(at ?? null);
}

/** The owner-gated keys whose value differs between two config texts, dotted. */
export function changedGatedKeys(before: string | undefined, after: string): string[] {
  const [old, next] = [configOf(before), configOf(after)];
  return CONFIG_GUARD_KEYS.filter((keyPath) => valueAt(old, keyPath) !== valueAt(next, keyPath)).map((keyPath) => keyPath.join('.'));
}

/** The text after the replacements, or undefined when one finds nothing to replace, so the guard cannot tell the result. */
function replaced(text: string, replacements: readonly TextReplacement[]): string | undefined {
  let next = text;
  for (const { from, to, all } of replacements) {
    if (from === '' || !next.includes(from)) {
      return undefined;
    }
    next = all ? next.split(from).join(to) : next.replace(from, () => to);
  }
  return next;
}

/**
 * The config's text after a file tool's call, or undefined when the guard cannot work it out: the call does not read
 * as a change of the text, or it replaces text in a file that is not there.
 */
function nextText(change: TextChange | undefined, current: string | undefined): string | undefined {
  if (change === undefined) {
    return undefined;
  }
  if (change.kind === 'whole') {
    return change.text;
  }
  return current === undefined ? undefined : replaced(current, change.replacements);
}

/** Why a file tool's call on the team config is refused, or undefined when it leaves every owner-gated key as it is. */
async function fileRefusal(call: EditCall, file: EditedFile, path: string, configFile: string, env: ServiceRoleGuardEnv): Promise<string | undefined> {
  const current = await env.readConfig(configFile);
  const next = nextText(file.change, current);
  if (next === undefined) {
    return `this ${call.name} of the team config (${path}) cannot be read as a change of its text, so the guard cannot tell whether it changes an owner-gated key`;
  }
  const changed = changedGatedKeys(current, next);
  return changed.length === 0 ? undefined : `this ${call.name} changes ${changed.join(', ')} in the team config (${path})`;
}

const ROLE_CHANGE_ASK =
  'teamrig service-role guard: `teamrig roles grant` and `revoke` change who may run a service role\'s commands past ' +
  'every permission check, a permission only the owner gives, so teamrig refuses it at every session\'s call, ' +
  'whatever --yes says. The owner runs it from their own terminal, where a grant first shows what its commands ' +
  'reach, pull requests and outside authors included; a session puts the change to its lead.';

function editRefusalOf(reach: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig config guard: ${reach}. Its owner-gated keys (${CONFIG_GUARD_KEYS.map((keyPath) => keyPath.join('.')).join(', ')}) ` +
    'are permissions or owner gates, the owner\'s to change: a service role\'s holders with `teamrig roles grant` or ' +
    '`revoke`, which ask the owner, the rest in the owner\'s own editor, then `teamrig config validate`, or, for a key of ' +
    'one value once an owner key is enrolled, with `teamrig config set <key> <value> --yes` in the owner\'s own ' +
    'terminal. Change the config\'s other keys without touching ' +
    `them, read it with ${readRouteOf(routes)}, and do not retry this or route around it: the lead puts the change to the owner, with that step.`
  );
}

/** Why one file of a file tool's call is refused: it writes an owner-gated key of a team config or may; else undefined. */
async function editedFileReach(call: EditCall, file: EditedFile, cwd: string, env: ServiceRoleGuardEnv): Promise<string | undefined> {
  const { path } = file;
  if (path === undefined) {
    return undefined;
  }
  const alias = env.platform === 'win32' ? aliasFormOf(path) : undefined;
  if (alias !== undefined && CONFIG_NAME.test(openedNameOf(path))) {
    return `this ${call.name} names a config.json through ${alias} (${path}), a spelling the guard cannot hold to one file`;
  }
  const configFile = await teamConfigOf(path, cwd, env);
  return configFile === undefined ? undefined : fileRefusal(call, file, path, configFile, env);
}

/** The reply to a file tool's call: a refusal when any file it touches is refused, else none. */
async function editReply(call: EditCall, cwd: string, env: ServiceRoleGuardEnv): Promise<HookReply | undefined> {
  for (const file of call.files) {
    if (file.path !== undefined && (await isExecLog(file.path, cwd, env))) {
      return refusal(execLogRefusalOf(`this ${call.name} writes ${file.path}, a team's exec audit log`, env.fileRoutes), [file.path]);
    }
    if (file.path !== undefined && (await isHostCopy(file.path, cwd, env))) {
      return refusal(hostCopiesRefusalOf(`this ${call.name} writes ${file.path}, in a team's terminal-hosts folder`, env.fileRoutes), [file.path]);
    }
    const reach = await editedFileReach(call, file, cwd, env);
    if (reach !== undefined) {
      return refusal(editRefusalOf(reach, env.fileRoutes), file.path === undefined ? undefined : [file.path]);
    }
  }
  return undefined;
}

/**
 * The reply to a shell or file tool call before it runs: a refusal when it writes an owner-gated key or may (a file
 * tool on the team config, a shell line naming it), else the refusal a guard gives in place of an ask when it runs
 * `teamrig roles grant` or `revoke` through any client, else none, so the normal permission flow decides.
 */
export async function serviceRoleGuardReply(event: HookEvent, env: ServiceRoleGuardEnv): Promise<HookReply | undefined> {
  const { call } = event;
  const cwd = event.cwd ?? env.cwd;
  if (call?.kind === 'edit') {
    return editReply(call, cwd, env);
  }
  // `teamrig view` only reads, only in the guarded places, so a line that runs it alone is no write (T7703).
  if (call?.kind !== 'shell' || call.command === undefined || isLoneTeamrigView(call)) {
    return undefined;
  }
  if (namesExecLog(call.command, cwd, env)) {
    return refusal(execLogRefusalOf(`this ${call.name} line names a team's exec audit log, and a shell line's writes cannot be told from its reads`, env.fileRoutes));
  }
  if (namesHostCopies([call.command, ...call.readings], cwd, env)) {
    return refusal(hostCopiesRefusalOf(`this ${call.name} line names a team's terminal-hosts folder or runs in it, and a shell line's writes cannot be told from its reads`, env.fileRoutes));
  }
  if (namesChatFolder([call.command, ...call.readings], cwd, env)) {
    return refusal(chatFolderRefusalOf(`this ${call.name} line names a team's chat folder or runs in it, and a shell line's writes cannot be told from its reads`));
  }
  if (namesOwnerProofFile([call.command, ...call.readings], cwd, env)) {
    return refusal(ownerProofFilesRefusalOf(`this ${call.name} line names a file of a team's owner proofs, and a shell line's writes cannot be told from its reads`, env.fileRoutes));
  }
  const context: ProgramsContext = { cwd, home: env.home, dialect: call.dialect };
  const runs = runsOfReadings(call.readings, context);
  const line = { command: call.command, readings: call.readings, dialect: call.dialect, runs, cwd };
  if (env.configPath !== undefined && (await namesTeamConfig(line, { ...env, configPath: env.configPath }))) {
    return refusal(editRefusalOf(`this ${call.name} line names the team config file, and a shell line's writes cannot be told from its reads`, env.fileRoutes));
  }
  const changes =
    runs.programs.some((run) => {
      const launch = teamrigLaunchOf(run, startsRoleChange);
      return launch !== undefined && startsRoleChange(launch.words);
    }) || runs.opaque.some((run) => opaqueGuardedWords(run, startsRoleChange) !== undefined);
  return changes ? heldBack('ask', ROLE_CHANGE_ASK) : undefined;
}
