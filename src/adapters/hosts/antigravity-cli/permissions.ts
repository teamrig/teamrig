import {
  isRecord,
  isStringArray,
  jsonSettingsDenyRules,
  jsonSettingsDocument,
  type HostPaths,
  type HostPermissions,
  type JsonRecord,
  type PermissionsAnswer,
  type PermissionsReading,
} from '../../../plugin-api/index.ts';
import { antigravityAllowGrammar } from './allow-grammar.ts';

/**
 * Antigravity CLI's permission rules: `permissions.allow` and `permissions.deny` in `settings.json`, using
 * Antigravity's `read_file(<pattern>)` and `command(<target>)` rule syntax, and `toolPermission` for bypass
 * (verified on `agy 1.5.14`).
 */

const PERMISSIONS_KEY = 'permissions';
const ALLOW_KEY = 'allow';
const DENY_KEY = 'deny';
const TOOL_PERMISSION_KEY = 'toolPermission';
const BYPASS_VALUE = 'always-proceed';
const BARE_COMMAND_ALLOW = 'command(*)';

/**
 * Only exact `command(...)` and root-relative `read_file(...)` rules without `~` or `*`:
 * `agy 1.5.14` did not expand `~` or match `*` / `**` patterns in live runs.
 */
const DENY_LINES: readonly string[] = [
  'read_file(secrets.yaml)',
  'read_file(.env)',
  'command(env)',
  'command(printenv)',
  'command(set)',
  'command(type .env)',
  'command(Get-Content .env)',
  'command(Get-ChildItem env:)',
];

function permissionsOf(settings: JsonRecord): PermissionsAnswer<JsonRecord> {
  const permissions = settings[PERMISSIONS_KEY] ?? {};
  return isRecord(permissions) ? { ok: true, value: permissions } : { ok: false, problem: `${PERMISSIONS_KEY} is not an object` };
}

function allowOf(permissions: JsonRecord): PermissionsAnswer<readonly string[]> {
  const allow = permissions[ALLOW_KEY] ?? [];
  return isStringArray(allow) ? { ok: true, value: allow } : { ok: false, problem: `${PERMISSIONS_KEY}.${ALLOW_KEY} is not a list of texts` };
}

function bypassOf(settings: JsonRecord, allow: PermissionsAnswer<readonly string[]>): string | undefined {
  const parts: string[] = [];
  if (settings[TOOL_PERMISSION_KEY] === BYPASS_VALUE) {
    parts.push(`${TOOL_PERMISSION_KEY} is ${BYPASS_VALUE}`);
  }
  if (allow.ok && allow.value.includes(BARE_COMMAND_ALLOW)) {
    parts.push(`${PERMISSIONS_KEY}.${ALLOW_KEY} contains ${BARE_COMMAND_ALLOW}`);
  }
  return parts.length === 0 ? undefined : parts.join(', ');
}

function read(settings: JsonRecord): PermissionsReading {
  const permissions = settings[PERMISSIONS_KEY];
  const rules = isRecord(permissions) ? permissions : {};
  const list = rules[DENY_KEY];
  const deny = Array.isArray(list) ? list.filter((rule): rule is string => typeof rule === 'string') : [];
  const held = permissionsOf(settings);
  const allow = held.ok ? allowOf(held.value) : held;
  return { allow, deny, bypass: bypassOf(settings, allow) };
}

function writeAllow(settings: JsonRecord, allow: readonly string[]): PermissionsAnswer<JsonRecord> {
  const permissions = permissionsOf(settings);
  if (!permissions.ok) return permissions;
  return { ok: true, value: { ...settings, [PERMISSIONS_KEY]: { ...permissions.value, [ALLOW_KEY]: [...allow] } } };
}

/** The name the person's settings are backed up under before a change, apart from other hosts' backups. */
const BACKUP_NAME = 'antigravity-settings';

/** The permissions port of the Antigravity CLI adapter, over the person's own settings file where `paths` puts it. */
export const antigravityPermissions = (paths: Pick<HostPaths, 'userSettings' | 'folderSettings'>): HostPermissions => ({
  document: jsonSettingsDocument((userHome) => paths.userSettings(userHome), BACKUP_NAME),
  allowSetting: `${PERMISSIONS_KEY}.${ALLOW_KEY}`,
  denySetting: `${PERMISSIONS_KEY}.${DENY_KEY}`,
  read,
  denyLines: () => [...DENY_LINES],
  denyRules: jsonSettingsDenyRules(paths, (settings) => read(settings).deny, `${PERMISSIONS_KEY}.${DENY_KEY}`),
  writeAllow,
  /** `agy 1.5.14` did not match trailing `*` (`command(echo *)`) in `allow` or `deny`, so prefix allow sync is empty. */
  prefixAllowRules: () => [],
  allowGrammar: antigravityAllowGrammar,
  /** Antigravity CLI has no setting of routes its automatic approval reads. */
  routes: undefined,
  /** It syncs no prefix allow rule (above), so no rule of teamrig's can approve another file of its name. */
  programPins: undefined,
  /** `toolPermission` in the same settings file turns its prompts off (`read`'s `bypass`). */
  bypassFiles: undefined,
});
