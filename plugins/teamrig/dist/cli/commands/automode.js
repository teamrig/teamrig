import { autoModeFactsOf, kitLines, kitTag } from "../../automode/lines.js";
import { automodeCodeHostOf } from "../../composition/automode-code-host.js";
import { resolveKitHome } from "../../core/home.js";
import { homeRelative } from "../../core/paths.js";
import { planAllowSync, planProgramPin } from "../../permissions/allow-sync.js";
import { cliShimPaths } from "../../restore/cli-launcher.js";
import { readAllowRecord, sameRecord, withOwned, writeAllowRecord } from "../allow-record.js";
import { noPositionals } from "../args.js";
import { checked } from "../user-settings.js";
import { permissionsIfKept, permissionsOf } from "../host.js";
import { permissionsTargetOf, readPermissionsFile, writePermissionsFile } from "../permissions-file.js";
import { openTeamKit, requireConfig } from "../kit.js";
import { EXIT, RefusedError } from "../runtime.js";
/**
 * `automode install` and `automode uninstall`: put the team's tagged lines into the host's trusted routes setting, the
 * facts of the setup its automatic approval reads (src/automode/lines.ts), or take them back out. Install also syncs
 * teamrig's own allow rules in the host's allow setting (src/permissions/allow-sync.ts): it adds the missing ones and
 * takes out the ones it wrote that are no longer synced, as its record in the kit's home names them
 * (src/cli/allow-record.ts), never a rule the person wrote. Uninstall leaves those rules, as every team on the machine
 * shares them. On a host that pins a program to its files, install also pins `teamrig` to the kit home's launchers, so
 * the synced rules approve only those (`planProgramPin`). They change the person's own host settings, so they take no `--session`; the lines come from the
 * team's config and the rules from teamrig, so a config change or a teamrig upgrade is picked up by running install
 * again. Without --yes they only show the change; with it, the old settings file is kept in the kit's backups folder
 * first. A host that keeps no permission rule refuses both; on a host with no trusted routes setting, install syncs
 * only the allow rules and uninstall has nothing to take out.
 */
/** `automode install [--yes]`. */
export async function install(args, runtime) {
    noPositionals(args);
    const permissions = permissionsOf(runtime);
    const facts = await factsOf(runtime);
    const launchers = cliShimPaths(resolveKitHome(runtime.env, runtime.userHome), runtime.platform);
    const unchanged = permissions.routes === undefined ? "teamrig's allow rules are already there" : `team ${facts.team}'s lines and teamrig's allow rules are already there`;
    return apply(args, runtime, permissions.document, installPlanner(permissions, facts, launchers), unchanged);
}
/**
 * Install's change to `permissions`' file: teamrig's allow rules synced, `teamrig` pinned to the kit home's
 * `launchers` where the host pins programs and, given a team's `facts`, the team's lines in the trusted routes. With
 * no team, as `teamrig install` runs before any is made, only the rules and pins: every team shares those.
 */
export function installPlanner(permissions, facts, launchers) {
    const { programPins } = permissions;
    const routes = facts === undefined ? undefined : permissions.routes;
    return (settings, owned) => {
        const routed = routes === undefined || facts === undefined ? undefined : checked(routes.installRoutes(settings, kitTag(facts.team), kitLines(facts)));
        const allow = checked(planAllowSync(permissions, routed?.settings ?? settings, owned));
        const allowed = allow.settings ?? routed?.settings;
        const pinned = checked(planProgramPin(permissions, allowed ?? settings, launchers));
        return {
            settings: pinned.settings ?? allowed,
            changes: [
                ...(routes === undefined || routed === undefined ? [] : [{ setting: routes.routesSetting, removed: routed.removed, added: routed.added }]),
                ...(programPins === undefined ? [] : [{ setting: programPins.pinsSetting, removed: pinned.removed, added: pinned.added }]),
                { setting: permissions.allowSetting, removed: allow.removed, added: allow.added },
            ],
            owned: allow.owned,
            notices: noticeLines(permissions, allow.leftOut),
        };
    };
}
/** `automode uninstall [--yes]`. */
export async function uninstall(args, runtime) {
    noPositionals(args);
    const permissions = permissionsOf(runtime);
    const { team } = await factsOf(runtime);
    const { routes } = permissions;
    if (routes === undefined) {
        // Nothing of a team's is written on such a host: install synced only the allow rules, which every team shares.
        runtime.out.stdout(`UNCHANGED ${permissions.document.path(runtime.userHome)}: this host has no trusted routes, so team ${team} has no lines there`);
        return EXIT.ok;
    }
    const plan = (settings) => {
        const removal = checked(routes.uninstallRoutes(settings, kitTag(team)));
        return { settings: removal.settings, changes: [{ setting: routes.routesSetting, removed: removal.removed, added: removal.added }], owned: undefined, notices: [] };
    };
    return apply(args, runtime, permissions.document, plan, `team ${team} has no lines there`);
}
/**
 * After `roles revoke` (T6672 F1): rewrites the team's trusted routes in the settings of the person running it, if they
 * are there, from `config`, the config just written. A revoke left only in the config would still read as granted to
 * the host's automatic approval, which then approves what the permission hook no longer does: a stale revoke widens.
 * Only the routes change, never the allow rules or the program pin, which install keeps. Lines installed in another
 * user's settings are named with the command to run there. Returns false when the lines are there but could not be
 * rewritten, after saying why.
 */
export async function rewriteInstalledLines(runtime, kit, config, write) {
    const permissions = permissionsIfKept(runtime);
    const routes = permissions?.routes;
    if (permissions === undefined || routes === undefined) {
        // Such a host has no trusted routes, so no line of the team's grants anything there.
        return true;
    }
    const facts = autoModeFactsOf(kit.paths.team, homeRelative(kit.paths.home, runtime.userHome), config, automodeCodeHostOf(config));
    const target = permissionsTargetOf(runtime, permissions.document);
    const where = `team ${facts.team}'s auto mode lines in ${target.settingsPath}`;
    try {
        const settings = await readPermissionsFile(runtime, permissions.document, target.settingsPath);
        const tag = kitTag(facts.team);
        if (checked(routes.uninstallRoutes(settings.json, tag)).removed.length === 0) {
            runtime.out.stdout(`AUTOMODE team ${facts.team}'s auto mode lines are not in ${target.settingsPath}; where they are installed in another user's settings, run \`teamrig automode install --yes\` there`);
            return true;
        }
        const routed = checked(routes.installRoutes(settings.json, tag, kitLines(facts)));
        if (routed.settings === undefined) {
            runtime.out.stdout(`AUTOMODE ${where} already match the config`);
            return true;
        }
        const steps = stepsOf(target.settingsPath, [{ setting: routes.routesSetting, removed: routed.removed, added: routed.added }]).map((line) => `  ${line}`);
        if (!write) {
            runtime.out.stdout(`AUTOMODE with --yes, would rewrite ${where}:`);
            steps.forEach((line) => runtime.out.stdout(line));
            return true;
        }
        const backup = await writePermissionsFile(runtime, permissions.document, target, settings, routed.settings);
        runtime.out.stdout(`REWROTE ${where}${backup === undefined ? '' : `; the old settings file is at ${backup}`}`);
        steps.forEach((line) => runtime.out.stdout(line));
        return true;
    }
    catch (error) {
        if (!(error instanceof RefusedError)) {
            throw error;
        }
        runtime.out.stdout(`NOT REWRITTEN ${where}: ${error.message}; fix that, then run \`teamrig automode install --yes\``);
        return false;
    }
}
/** The facts of the run's team the lines are made of; a run with no team, or a team with no config, refuses. */
export async function factsOf(runtime) {
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    return autoModeFactsOf(kit.paths.team, homeRelative(kit.paths.home, runtime.userHome), config, automodeCodeHostOf(config));
}
/** The lines telling the person which synced allows the host's writer left out, and why. */
function noticeLines(permissions, leftOut) {
    const lines = [];
    for (const one of leftOut) {
        lines.push(`${permissions.allowSetting}: ${one.rule} is left out: ${one.reason}`);
    }
    return lines;
}
/** The NOTE lines telling the person which rules the sync left out, worded as every command prints them. */
export function noteLines(notices) {
    return notices.map((line) => `NOTE ${line}`);
}
/** Prints the notes about rules the sync left out, one NOTE line each. */
function printNotices(runtime, notices) {
    for (const line of noteLines(notices)) {
        runtime.out.stdout(line);
    }
}
/** One line per rule or route a change takes out, then per one it puts in, each naming its setting. */
function stepsOf(path, changes) {
    const where = (change) => `${path} ${change.setting}`;
    return [
        ...changes.flatMap((change) => change.removed.map((item) => `REMOVE ${where(change)}: ${item}`)),
        ...changes.flatMap((change) => change.added.map((item) => `ADD ${where(change)}: ${item}`)),
    ];
}
/** Reads the permissions file and the allow record and plans the change; a problem is refused. */
export async function permissionsChangeOf(runtime, document, plan) {
    const target = permissionsTargetOf(runtime, document);
    const settings = await readPermissionsFile(runtime, document, target.settingsPath);
    const record = await readAllowRecord(runtime.files, target.allowRecordPath);
    const owned = record.get(target.settingsPath) ?? [];
    const { settings: next, changes, owned: kept, notices } = plan(settings.json, owned);
    return {
        document,
        target,
        settings,
        next,
        lines: stepsOf(target.settingsPath, changes),
        notices,
        record,
        during: kept === undefined || next === undefined ? record : withOwned(record, target.settingsPath, [...owned, ...kept]),
        after: kept === undefined ? record : withOwned(record, target.settingsPath, kept),
    };
}
/**
 * Writes the change; returns where the old file was kept. The record is written twice around the file: first naming
 * every rule the write may leave there (owned and added), then naming only what is left, so a write stopped between
 * the two never leaves a synced rule the record does not name, which would read as the person's own. With the file
 * unchanged, only a record that moved is written.
 */
export async function writePermissionsChange(runtime, change) {
    const { target, record, during, after, next } = change;
    if (!sameRecord(record, during)) {
        await writeAllowRecord(runtime.files, target.allowRecordPath, during);
    }
    const backup = next === undefined ? undefined : await writePermissionsFile(runtime, change.document, target, change.settings, next);
    if (!sameRecord(during, after)) {
        await writeAllowRecord(runtime.files, target.allowRecordPath, after);
    }
    return backup;
}
/** Plans, and with --yes writes. */
async function apply(args, runtime, document, plan, unchanged) {
    const change = await permissionsChangeOf(runtime, document, plan);
    const { notices } = change;
    const yes = args.switches.has('yes');
    const path = change.target.settingsPath;
    if (change.next === undefined) {
        if (yes) {
            await writePermissionsChange(runtime, change);
        }
        runtime.out.stdout(`UNCHANGED ${path}: ${unchanged}`);
        printNotices(runtime, notices);
        return EXIT.ok;
    }
    const steps = change.lines.map((line) => `  ${line}`);
    if (!yes) {
        runtime.out.stdout('PREVIEW nothing written (add --yes to write)');
        steps.forEach((line) => runtime.out.stdout(line));
        printNotices(runtime, notices);
        return EXIT.ok;
    }
    const backup = await writePermissionsChange(runtime, change);
    runtime.out.stdout(`WROTE the changes below${backup === undefined ? '' : `; the old settings file is at ${backup}`}`);
    steps.forEach((line) => runtime.out.stdout(line));
    printNotices(runtime, notices);
    return EXIT.ok;
}
