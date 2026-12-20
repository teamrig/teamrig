import { posix, win32 } from 'node:path';
import { isRecord, isStringArray, jsonDenyListEdit, jsonSettingsDenyRules, jsonSettingsDocument, } from "../../../plugin-api/index.js";
import { antigravityAllowGrammar } from "./allow-grammar.js";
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
const DENY_LINES = [
    'read_file(secrets.yaml)',
    'read_file(.env)',
    'command(env)',
    'command(printenv)',
    'command(set)',
    'command(type .env)',
    'command(Get-Content .env)',
    'command(Get-ChildItem env:)',
];
function permissionsOf(settings) {
    const permissions = settings[PERMISSIONS_KEY] ?? {};
    return isRecord(permissions) ? { ok: true, value: permissions } : { ok: false, problem: `${PERMISSIONS_KEY} is not an object` };
}
function allowOf(permissions) {
    const allow = permissions[ALLOW_KEY] ?? [];
    return isStringArray(allow) ? { ok: true, value: allow } : { ok: false, problem: `${PERMISSIONS_KEY}.${ALLOW_KEY} is not a list of texts` };
}
function bypassOf(settings, allow) {
    const parts = [];
    if (settings[TOOL_PERMISSION_KEY] === BYPASS_VALUE) {
        parts.push(`${TOOL_PERMISSION_KEY} is ${BYPASS_VALUE}`);
    }
    if (allow.ok && allow.value.includes(BARE_COMMAND_ALLOW)) {
        parts.push(`${PERMISSIONS_KEY}.${ALLOW_KEY} contains ${BARE_COMMAND_ALLOW}`);
    }
    return parts.length === 0 ? undefined : parts.join(', ');
}
function read(settings) {
    const deny = permissionTexts(settings, DENY_KEY);
    const held = permissionsOf(settings);
    const allow = held.ok ? allowOf(held.value) : held;
    return { allow, deny, bypass: bypassOf(settings, allow) };
}
function writeAllow(settings, allow) {
    const permissions = permissionsOf(settings);
    if (!permissions.ok)
        return permissions;
    return { ok: true, value: { ...settings, [PERMISSIONS_KEY]: { ...permissions.value, [ALLOW_KEY]: [...allow] } } };
}
const ASK_KEY = 'ask';
/** `command(<line>)`: the one tool whose rules reach a shell line. */
const COMMAND_RULE = /^command\((.*)\)$/su;
/** The texts of a list under `permissions`, none when it or the list is missing or of another shape. */
function permissionTexts(settings, key) {
    const permissions = settings[PERMISSIONS_KEY];
    const list = isRecord(permissions) ? permissions[key] : undefined;
    return Array.isArray(list) ? list.filter((rule) => typeof rule === 'string') : [];
}
/**
 * Whether a rule stops a shell line starting with `program`, as `agy 1.5.14` matched rules live
 * (docs/proofs/antigravity-cli.md, `permissions.deny-lines`): `command(*)` reaches every command, any other `*` never
 * fired, so `command(teamrig *)` reaches nothing, and an exact `command(teamrig queue)` reaches that line. Case is
 * ignored: agy's case matching is unproven and a shell on Windows runs `Teamrig` as `teamrig`.
 */
function ruleReaches(rule, program) {
    const target = COMMAND_RULE.exec(rule.trim())?.[1]?.trim();
    if (target === undefined) {
        return false;
    }
    if (target === '*') {
        return true;
    }
    const [first = ''] = target.split(/\s/u);
    return !target.includes('*') && first.toLowerCase() === program.toLowerCase();
}
/**
 * The `permissions.deny` then `permissions.ask` rules that stop or ask before a shell line starting with `program`
 * (T6904, on T6902's port). Antigravity has no prose rule its automatic approval reads, so no soft-deny is listed.
 */
function blockRules(settings, program) {
    const listed = (key, effect) => permissionTexts(settings, key)
        .filter((rule) => ruleReaches(rule, program))
        .map((rule) => ({ setting: `${PERMISSIONS_KEY}.${key}`, rule, effect }));
    return [...listed(DENY_KEY, 'deny'), ...listed(ASK_KEY, 'ask')];
}
/** The name the person's settings are backed up under before a change, apart from other hosts' backups. */
const BACKUP_NAME = 'antigravity-settings';
/** The default ssh private key names, every one `ssh-keygen` writes, so no key type is left readable. */
const SSH_KEY_NAMES = ['id_rsa', 'id_ecdsa', 'id_ed25519', 'id_dsa'];
/**
 * Full-path `read_file` lines for the secrets in the home folder: agy does not expand `~` or match wildcards, but a
 * full path denies, on Windows in any case and with either separator (docs/proofs/antigravity-cli.md,
 * `permissions.deny-lines`; macOS and Linux unproved).
 */
function homeDenyLines(platform, userHome) {
    const path = platform === 'win32' ? win32 : posix;
    const ghHosts = platform === 'win32'
        ? path.join(userHome, 'AppData', 'Roaming', 'GitHub CLI', 'hosts.yml')
        : path.join(userHome, '.config', 'gh', 'hosts.yml');
    return [
        `read_file(${path.join(userHome, '.npmrc')})`,
        ...SSH_KEY_NAMES.map((key) => `read_file(${path.join(userHome, '.ssh', key)})`),
        `read_file(${path.join(userHome, '.aws', 'credentials')})`,
        `read_file(${path.join(userHome, '.kube', 'config')})`,
        `read_file(${path.join(userHome, '.docker', 'config.json')})`,
        `read_file(${path.join(userHome, '.git-credentials')})`,
        `read_file(${ghHosts})`,
    ];
}
/** The permissions port of the Antigravity CLI adapter, over the person's own settings file where `paths` puts it. */
export const antigravityPermissions = (paths) => ({
    document: jsonSettingsDocument((userHome) => paths.userSettings(userHome), BACKUP_NAME),
    allowSetting: `${PERMISSIONS_KEY}.${ALLOW_KEY}`,
    denySetting: `${PERMISSIONS_KEY}.${DENY_KEY}`,
    read,
    denyLines: (platform, userHome) => userHome === '' ? [...DENY_LINES] : [...DENY_LINES, ...homeDenyLines(platform, userHome)],
    denyRules: { ...jsonSettingsDenyRules(paths, (settings) => read(settings).deny, `${PERMISSIONS_KEY}.${DENY_KEY}`), edit: jsonDenyListEdit(PERMISSIONS_KEY, DENY_KEY) },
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
    blockRules,
});
