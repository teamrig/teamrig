import { installStateOf } from "../automode/install-state.js";
import { autoModeFactsOf, kitLines, kitTag } from "../automode/lines.js";
import { automodeCodeHostOf } from "../composition/automode-code-host.js";
import { homeRelative } from "../core/paths.js";
import { ALLOW_COMMANDS, allowRulesOf, allowRulesProbe } from "../permissions/allow-sync.js";
import { readPlacedTexts } from "../doctor/deny-lines.js";
import { readAllowRecord } from "./allow-record.js";
import { permissionsIfKept } from "./host.js";
import { permissionsTargetOf } from "./permissions-file.js";
import { RefusedError } from "./runtime.js";
/** The program whose commands the host's rules must let through. */
const PROGRAM = 'teamrig';
/** The line a person types to put teamrig's auto mode lines and allow rules in. */
export const INSTALL_LINE = 'teamrig automode install --yes';
/** The rules the record says a sync wrote into this file; none when the record cannot be read, which `automode install` refuses with its reason. */
async function ownedRules(runtime, recordPath, settingsPath) {
    try {
        return (await readAllowRecord(runtime.files, recordPath)).get(settingsPath) ?? [];
    }
    catch (error) {
        if (error instanceof RefusedError) {
            return [];
        }
        throw error;
    }
}
/**
 * The rules that stop or ask before a teamrig command in a session started in `project`. Where the host words them
 * per file (`denyRules.blockRules`), from every file its places name, a file it cannot read left out (doctor's deny
 * check names that one); else from the rules document alone (T6903).
 */
async function blocksOf(runtime, permissions, document, project) {
    const { denyRules } = permissions;
    const perFile = denyRules.blockRules;
    if (perFile === undefined) {
        return permissions.blockRules?.(document.settings, PROGRAM).map((block) => ({ ...block, file: document.path }));
    }
    const texts = await readPlacedTexts(denyRules, runtime.files, runtime.userHome, project, runtime.platform);
    return texts.flatMap(({ path, text }) => {
        const read = perFile(text, PROGRAM);
        return read.ok ? read.value.map((block) => ({ ...block, file: path })) : [];
    });
}
/**
 * Reads how team `paths.team`'s install stands (T6902), and the rules that stop teamrig in a session started in `project`. Reads only; undefined on a host whose settings teamrig does not
 * know or a settings file it cannot read, where doctor's other findings speak.
 */
export async function readAutoModeInstall(runtime, paths, config, project) {
    const permissions = permissionsIfKept(runtime);
    if (permissions === undefined) {
        return undefined;
    }
    const target = permissionsTargetOf(runtime, permissions.document);
    const text = await runtime.files.read(target.settingsPath);
    const parsed = text === undefined ? { ok: true, value: {} } : permissions.document.parse(text);
    if (!parsed.ok) {
        return undefined;
    }
    const settings = parsed.value;
    const owned = await ownedRules(runtime, target.allowRecordPath, target.settingsPath);
    const probe = allowRulesProbe(permissions, settings, owned);
    const { routes } = permissions;
    const held = routes?.uninstallRoutes(settings, kitTag(paths.team));
    const allow = permissions.read(settings).allow;
    const wanted = allowRulesOf(permissions, ALLOW_COMMANDS);
    const state = installStateOf({
        wantedLines: routes === undefined ? [] : kitLines(autoModeFactsOf(paths.team, homeRelative(paths.home, runtime.userHome), config, automodeCodeHostOf(config))),
        heldLines: held?.ok === true ? held.value.removed : [],
        missingRules: probe.ok ? probe.value.missing : [],
        wantedRules: wanted.length,
        owned,
        allow: allow.ok ? allow.value : [],
    });
    const leftOut = permissions.leftOutAllowRules?.(settings, wanted) ?? [];
    return { path: target.settingsPath, state, blocks: await blocksOf(runtime, permissions, { path: target.settingsPath, settings }, project), leftOut };
}
/** The flag line of an install that does not stand, or of host rules that stop teamrig; none while both are fine. */
export function autoModeInstallTexts(install, team) {
    const { path, state, blocks, leftOut } = install;
    const texts = [];
    const owners = "it changes the person's permission settings, the owner's call";
    if (leftOut.length > 0) {
        const named = leftOut.map((one) => `${one.rule} (${one.reason})`).join('; ');
        texts.push(`AUTOMODE-LEFT-OUT ${path} leaves out ${String(leftOut.length)} of teamrig's allow rule(s) so your own deny still holds: ${named}. ` +
            `Change your rules or their order yourself, then run \`${INSTALL_LINE}\``);
    }
    if (state.kind === 'wiped') {
        texts.push(`AUTOMODE-WIPED ${path} no longer holds the ${String(state.lostRules)} allow rule(s) teamrig wrote there nor team ${team}'s auto mode lines: ` +
            `the file was rewritten, so teamrig commands stop at a prompt or auto mode's classifier. Type \`${INSTALL_LINE}\` to put them back (${owners}).`);
    }
    else if (state.kind === 'missing') {
        const parts = [
            ...(state.missingLines ? [`team ${team}'s auto mode lines`] : []),
            ...(state.missingRules > 0 ? [`${String(state.missingRules)} of teamrig's allow rules`] : []),
        ];
        texts.push(`AUTOMODE-MISSING ${path} lacks ${parts.join(' and ')}, so a session's teamrig commands may stop at a prompt or auto mode's classifier. ` +
            `Type \`${INSTALL_LINE}\` once on this machine (${owners}).`);
    }
    if (blocks !== undefined && blocks.length > 0) {
        const named = blocks.map((block) => `${block.setting} ${block.effect}: ${block.rule} in ${block.file}`).join('; ');
        texts.push(`AUTOMODE-BLOCKED ${String(blocks.length)} rule(s) stop or ask before teamrig commands (${named}): remove them in the AI CLI's settings; teamrig never edits them.`);
    }
    return texts;
}
/** The lead's flags for `check`, one per kind, so each is told once while it stands. */
export async function autoModeInstallWarnings(runtime, paths, config, project) {
    const install = await readAutoModeInstall(runtime, paths, config, project);
    if (install === undefined) {
        return [];
    }
    return autoModeInstallTexts(install, paths.team).map((text) => ({
        key: `${text.split(' ', 1)[0]?.toLowerCase() ?? 'automode'} ${paths.team}`,
        source: 'the auto mode install check [automode install]',
        text,
    }));
}
/** Doctor's lines for the team's install and the host rules that stop teamrig; none while both are fine. */
export async function autoModeInstallFindings(runtime, paths, config, project) {
    const install = await readAutoModeInstall(runtime, paths, config, project);
    return install === undefined ? [] : autoModeInstallTexts(install, paths.team);
}
/** The session start's note: the flag lines on one line each, undefined while the install stands and no host rule stops teamrig. */
export async function autoModeStartNote(runtime, paths, config, project) {
    const texts = await autoModeInstallFindings(runtime, paths, config, project);
    return texts.length === 0 ? undefined : texts.join('\n');
}
