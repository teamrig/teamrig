import { posix, win32 } from 'node:path';
import { isRecord, isStringArray, jsonDenyListEdit, jsonSettingsDenyRules, jsonSettingsDocument, type HostBlockRule, type HostDeps, type HostPaths, type HostPermissions, type HostRulesPlace, type JsonRecord, type PermissionsAnswer, type PermissionsReading, type TrustedRoutesPlan } from '../../../plugin-api/index.ts';
import { claudeAllowGrammar } from './allow-grammar.ts';

/**
 * Claude Code's permission rules: `permissions.allow` and `permissions.deny` in a settings file, the deny lines that
 * keep a session's tools off the credential homes, and auto mode's `autoMode.environment`, the trusted facts its
 * classifier reads. Doctor and `check` print the missing deny lines; only `teamrig install` adds them, on the person's yes.
 */

const PERMISSIONS_KEY = 'permissions';
const ALLOW_KEY = 'allow';
const DENY_KEY = 'deny';
const MODE_KEY = 'defaultMode';
const BYPASS_MODE = 'bypassPermissions';
const AUTO_MODE_KEY = 'autoMode';
const ENVIRONMENT_KEY = 'environment';
/** The list item that stands for Claude Code's built-in environment entries. */
export const DEFAULTS_ITEM = '$defaults';

/**
 * A deny line beats any hook's allow and auto mode's classifier, so it holds where a read-only allow hook would approve
 * `cat` of a secret file.
 *
 * Verified with canaries on Claude Code 2.1.303 (10-19, skill security-deny-verify): each of the first eleven refuses
 * its call; a Read deny also refuses Write and Edit of the path, and Grep skips the file. The rest are the same rule
 * forms on other paths. A rule ending in `:*` is the legacy prefix form, so `PowerShell(Get-ChildItem env:*)` misses
 * `Get-ChildItem env:X`; `env*` matches both. gh's line names its hosts file where gh keeps it on the platform
 * (`ghHostsDenyLine`); the space in `GitHub CLI` was proven on Claude Code 2.1.318 (11-05, T662).
 */
export function secretDenyLines(platform: NodeJS.Platform): readonly string[] {
  return [...SHARED_DENY_LINES, ghHostsDenyLine(platform), ...KEY_DENY_LINES];
}

/**
 * gh's hosts file, which names the account and can hold its token: under the roaming app data folder on Windows,
 * under `~/.config/gh` elsewhere. A team is told only its own platform's line (T2038: the Linux line alone guarded
 * nothing on Windows).
 */
export function ghHostsDenyLine(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'Read(~/AppData/Roaming/GitHub CLI/hosts.yml)' : 'Read(~/.config/gh/hosts.yml)';
}

const SHARED_DENY_LINES: readonly string[] = [
  'Read(//**/secrets.yaml)',
  'Read(//**/.env)',
  'Read(~/.npmrc)',
  'Bash(kubectl *get*secret*)',
  'Bash(kubectl exec *printenv*)',
  'Bash(kubectl exec *-- env*)',
  'Bash(env)',
  'Bash(printenv*)',
  'PowerShell(Get-Content *secrets.yaml*)',
  'PowerShell(Get-Content *.env*)',
  'PowerShell(Get-ChildItem env*)',
  'Read(~/.ssh/id_*)',
  'Read(~/.aws/credentials)',
  'Read(~/.kube/config)',
  'Read(~/.docker/config.json)',
  'Read(~/.git-credentials)',
];

/** Claude Code's own login (T2007 found no line for it), then the key stores. */
const KEY_DENY_LINES: readonly string[] = ['Read(~/.claude/.credentials.json)', 'Read(//**/*.pem)', 'Read(//**/*.key)'];

/** The `permissions` object, none when the file has none; a problem when it is something else. */
function permissionsOf(settings: JsonRecord): PermissionsAnswer<JsonRecord> {
  const permissions = settings[PERMISSIONS_KEY] ?? {};
  return isRecord(permissions) ? { ok: true, value: permissions } : { ok: false, problem: `${PERMISSIONS_KEY} is not an object` };
}

function allowOf(permissions: JsonRecord): PermissionsAnswer<readonly string[]> {
  const allow = permissions[ALLOW_KEY] ?? [];
  return isStringArray(allow) ? { ok: true, value: allow } : { ok: false, problem: `${PERMISSIONS_KEY}.${ALLOW_KEY} is not a list of texts` };
}

/** Reads the deny list leniently: a person may edit it by hand, so an item that is no text is skipped and the texts are what holds. */
function read(settings: JsonRecord): PermissionsReading {
  const permissions = settings[PERMISSIONS_KEY];
  const rules = isRecord(permissions) ? permissions : {};
  const list = rules[DENY_KEY];
  const deny = Array.isArray(list) ? list.filter((rule): rule is string => typeof rule === 'string') : [];
  const held = permissionsOf(settings);
  const allow = held.ok ? allowOf(held.value) : held;
  const bypass = rules[MODE_KEY] === BYPASS_MODE ? `${PERMISSIONS_KEY}.${MODE_KEY} is ${BYPASS_MODE}` : undefined;
  return { allow, deny, bypass };
}

function writeAllow(settings: JsonRecord, allow: readonly string[]): PermissionsAnswer<JsonRecord> {
  const permissions = permissionsOf(settings);
  if (!permissions.ok) {
    return permissions;
  }
  return { ok: true, value: { ...settings, [PERMISSIONS_KEY]: { ...permissions.value, [ALLOW_KEY]: [...allow] } } };
}

/** The shell tools whose rule body is a command line. */
const SHELL_TOOLS: readonly string[] = ['Bash', 'PowerShell'];

/**
 * One rule per shell tool, in the ` *` form: the space keeps `teamrig list *` off `teamrig listx`, and the legacy `:*`
 * form misses a call whose argument goes on past the colon.
 */
function prefixAllowRules(prefix: string): readonly string[] {
  return SHELL_TOOLS.map((tool) => `${tool}(${prefix} *)`);
}

interface Current {
  readonly autoMode: JsonRecord;
  /** The list, or undefined when there is none. */
  readonly environment: readonly string[] | undefined;
}

/**
 * Install puts the team's lines where its tagged lines were (or at the end), and leaves the person's own lines and
 * other teams' tagged lines as they are. A list without `"$defaults"` replaces Claude Code's built-in entries, so a
 * machine with no list gets `"$defaults"` first and keeps them.
 */
function installRoutes(settings: JsonRecord, tag: string, lines: readonly string[]): PermissionsAnswer<TrustedRoutesPlan> {
  const current = currentOf(settings);
  if (!current.ok) {
    return current;
  }
  const before = current.value.environment ?? [DEFAULTS_ITEM];
  const first = before.findIndex((item) => item.startsWith(tag));
  const kept = before.filter((item) => !item.startsWith(tag));
  const at = first === -1 ? kept.length : first;
  const after = [...kept.slice(0, at), ...lines, ...kept.slice(at)];
  if (current.value.environment !== undefined && sameList(before, after)) {
    return { ok: true, value: { settings: undefined, removed: [], added: [] } };
  }
  const was = current.value.environment ?? [];
  return {
    ok: true,
    value: {
      settings: { ...settings, [AUTO_MODE_KEY]: { ...current.value.autoMode, [ENVIRONMENT_KEY]: after } },
      removed: was.filter((item) => !after.includes(item)),
      added: after.filter((item) => !was.includes(item)),
    },
  };
}

/** Uninstall takes the team's lines out; a list left as only `"$defaults"` reads as no list and is dropped, and so is an `autoMode` left empty. */
function uninstallRoutes(settings: JsonRecord, tag: string): PermissionsAnswer<TrustedRoutesPlan> {
  const current = currentOf(settings);
  if (!current.ok) {
    return current;
  }
  const before = current.value.environment ?? [];
  const removed = before.filter((item) => item.startsWith(tag));
  if (removed.length === 0) {
    return { ok: true, value: { settings: undefined, removed: [], added: [] } };
  }
  const after = before.filter((item) => !item.startsWith(tag));
  const others = without(current.value.autoMode, ENVIRONMENT_KEY);
  const autoMode = sameList(after, [DEFAULTS_ITEM]) ? others : { ...others, [ENVIRONMENT_KEY]: after };
  const rest = without(settings, AUTO_MODE_KEY);
  const next = Object.keys(autoMode).length === 0 ? rest : { ...rest, [AUTO_MODE_KEY]: autoMode };
  return { ok: true, value: { settings: next, removed, added: [] } };
}

/** An `autoMode` or a list of any other shape is refused, never rewritten. */
function currentOf(settings: JsonRecord): PermissionsAnswer<Current> {
  const autoMode = settings[AUTO_MODE_KEY] ?? {};
  if (!isRecord(autoMode)) {
    return { ok: false, problem: `${AUTO_MODE_KEY} is not an object, so nothing can be added to it` };
  }
  const environment = autoMode[ENVIRONMENT_KEY];
  if (environment === undefined) {
    return { ok: true, value: { autoMode, environment: undefined } };
  }
  if (!isStringArray(environment)) {
    return { ok: false, problem: `${AUTO_MODE_KEY}.${ENVIRONMENT_KEY} is not a list of strings: fix it by hand, then run this again` };
  }
  return { ok: true, value: { autoMode, environment } };
}

const ASK_KEY = 'ask';
const SOFT_DENY_KEY = 'soft_deny';

/** The texts of a list setting, none when it is missing or not a list; a rule is only ever read here, never rewritten. */
function textsOf(record: unknown, key: string): readonly string[] {
  const list = isRecord(record) ? record[key] : undefined;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
}

/** `Bash(teamrig queue:*)`: the shell tool and the command line rule it holds; a bare `Bash` holds every line. */
const SHELL_RULE = /^(\w+)(?:\((.*)\))?$/su;

/** A glob word of a rule's body as a pattern for a whole program name: `*` any run of characters, the rest as written. */
function globMatches(glob: string, name: string): boolean {
  const pattern = glob
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}$`, 'iu').test(name);
}

/**
 * Whether a permission rule stops a shell line starting with `program`: a shell tool rule with no body or `*`, or one
 * whose first word (up to a space or the legacy `:`) matches the program as Claude Code matches it, a `*` matching any
 * run of characters (`Bash(teamrig queue:*)`, `Bash(team* *)`, `PowerShell(*teamrig*)`).
 */
function ruleReaches(rule: string, program: string): boolean {
  const match = SHELL_RULE.exec(rule.trim());
  if (match === null || !SHELL_TOOLS.includes(match[1] ?? '')) {
    return false;
  }
  const body = (match[2] ?? '').trim();
  if (body === '') {
    return true;
  }
  const [first = ''] = body.split(/[\s:]/u);
  return globMatches(first, program);
}

/** A prose rule auto mode's classifier reads that names the program as a word of its own. */
function proseNames(rule: string, program: string): boolean {
  const word = program.replace(/[.+?^${}()|[\]\\*]/gu, '\\$&');
  return new RegExp(`(?<![\\w-])${word}(?![\\w-])`, 'iu').test(rule);
}

/**
 * The rules that stop or ask before a shell line starting with `program`: `permissions.deny` and `permissions.ask`
 * rules of the shell tools that reach it, then `autoMode.soft_deny` lines naming it, which auto mode's classifier reads
 * as a reason to refuse (T6902: a soft_deny on `teamrig queue` stalled every session's queue while doctor saw nothing).
 */
function blockRules(settings: JsonRecord, program: string): readonly HostBlockRule[] {
  const permissions = settings[PERMISSIONS_KEY];
  const listed = (key: string, effect: HostBlockRule['effect']): HostBlockRule[] =>
    textsOf(permissions, key)
      .filter((rule) => ruleReaches(rule, program))
      .map((rule) => ({ setting: `${PERMISSIONS_KEY}.${key}`, rule, effect }));
  const soft = textsOf(settings[AUTO_MODE_KEY], SOFT_DENY_KEY)
    .filter((rule) => proseNames(rule, program))
    .map((rule): HostBlockRule => ({ setting: `${AUTO_MODE_KEY}.${SOFT_DENY_KEY}`, rule, effect: 'soft-deny' }));
  return [...listed(DENY_KEY, 'deny'), ...listed(ASK_KEY, 'ask'), ...soft];
}

function without(record: JsonRecord, key: string): JsonRecord {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** The name earlier backups of the person's settings were stored under; changing it would lose sight of them. */
const BACKUP_NAME = 'claude-settings';

const MANAGED_FILE = 'managed-settings.json';
const MANAGED_DROP_IN_DIR = 'managed-settings.d';
const WINDOWS_PROGRAM_FILES = 'C:\\Program Files';
const UNIX_MANAGED_FOLDER = '/etc/claude-code';
const MACOS_MANAGED_FOLDER = '/Library/Application Support/ClaudeCode';
const WINDOWS_MANAGED_SUBFOLDER = 'ClaudeCode';

/**
 * Claude Code's system managed-settings folder on this platform: `/Library/Application Support/ClaudeCode` on macOS,
 * `/etc/claude-code` on Linux/WSL, and `<ProgramFiles>\ClaudeCode` (`C:\Program Files\ClaudeCode` when unset) on
 * Windows; Claude Code does not read the legacy `C:\ProgramData\ClaudeCode` path.
 */
function managedFolder(env: HostDeps['env'], platform: HostDeps['platform']): string {
  if (platform === 'darwin') {
    return MACOS_MANAGED_FOLDER;
  }
  if (platform === 'win32') {
    const programFiles = env['ProgramFiles']?.trim() || env['PROGRAMFILES']?.trim();
    return win32.join(programFiles ? programFiles : WINDOWS_PROGRAM_FILES, WINDOWS_MANAGED_SUBFOLDER);
  }
  return UNIX_MANAGED_FOLDER;
}

/**
 * Managed settings file and drop-in directory (`managed-settings.d/*.json`, skipping dotfiles;
 * see https://code.claude.com/docs/en/settings#managed-settings), always loaded by Claude Code alongside user, project
 * and local settings files. OS policy stores and server-managed settings are not files on disk and are not read here.
 */
function managedPlaces(env: HostDeps['env'], platform: HostDeps['platform']): readonly HostRulesPlace[] {
  const path = platform === 'win32' ? win32 : posix;
  const folder = managedFolder(env, platform);
  const dropIns = path.join(folder, MANAGED_DROP_IN_DIR);
  return [
    { kind: 'file', loads: 'always', path: path.join(folder, MANAGED_FILE) },
    {
      kind: 'folder',
      loads: 'always',
      folder: dropIns,
      pathOf: (name) => (!name.startsWith('.') && name.endsWith('.json') ? path.join(dropIns, name) : undefined),
    },
  ];
}

/** The permissions port of the Claude Code adapter, over the person's own settings file where `paths` puts it. */
export const hostPermissions = (
  paths: Pick<HostPaths, 'userSettings' | 'folderSettings'>,
  env: HostDeps['env'],
  platform: HostDeps['platform'],
): HostPermissions => ({
  document: jsonSettingsDocument((userHome) => paths.userSettings(userHome), BACKUP_NAME),
  allowSetting: `${PERMISSIONS_KEY}.${ALLOW_KEY}`,
  denySetting: `${PERMISSIONS_KEY}.${DENY_KEY}`,
  read,
  denyLines: secretDenyLines,
  denyRules: {
    ...jsonSettingsDenyRules(paths, (settings) => read(settings).deny, `${PERMISSIONS_KEY}.${DENY_KEY}`, {
      blockRules,
      extraPlaces: () => managedPlaces(env, platform),
    }),
    edit: jsonDenyListEdit(PERMISSIONS_KEY, DENY_KEY),
  },
  writeAllow,
  prefixAllowRules,
  allowGrammar: claudeAllowGrammar,
  routes: { routesSetting: `${AUTO_MODE_KEY}.${ENVIRONMENT_KEY}`, installRoutes, uninstallRoutes },
  /** Its Bash and PowerShell rules match the command line as typed, so `/work/teamrig list` never matches `teamrig list *`. */
  programPins: undefined,
  /** `permissions.defaultMode` in the same settings file turns its prompts off (`read`'s `bypass`). */
  bypassFiles: undefined,
  blockRules,
});
