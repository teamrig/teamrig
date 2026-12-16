import { autoModeFactsOf, kitLines, kitTag } from "../../automode/lines.js";
import { automodeCodeHostOf } from "../../composition/automode-code-host.js";
import { resolveKitHome } from "../../core/home.js";
import { homeRelative } from "../../core/paths.js";
import { planAllowSync, planProgramPin } from "../../permissions/allow-sync.js";
import { cliShimPaths } from "../../restore/cli-launcher.js";
import { readAllowRecord, sameRecord, withOwned, writeAllowRecord } from "../allow-record.js";
import { noPositionals } from "../args.js";
import { checked } from "../user-settings.js";
import { permissionsOf } from "../host.js";
import { permissionsTargetOf, readPermissionsFile, writePermissionsFile } from "../permissions-file.js";
import { openTeamKit, requireConfig } from "../kit.js";
import { EXIT } from "../runtime.js";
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
    const { routes, programPins } = permissions;
    const launchers = cliShimPaths(resolveKitHome(runtime.env, runtime.userHome), runtime.platform);
    const plan = (settings, owned) => {
        const routed = routes === undefined ? undefined : checked(routes.installRoutes(settings, kitTag(facts.team), kitLines(facts)));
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
        };
    };
    const unchanged = routes === undefined ? "teamrig's allow rules are already there" : `team ${facts.team}'s lines and teamrig's allow rules are already there`;
    return apply(args, runtime, permissions.document, plan, unchanged);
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
        return { settings: removal.settings, changes: [{ setting: routes.routesSetting, removed: removal.removed, added: removal.added }], owned: undefined };
    };
    return apply(args, runtime, permissions.document, plan, `team ${team} has no lines there`);
}
async function factsOf(runtime) {
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    return autoModeFactsOf(kit.paths.team, homeRelative(kit.paths.home, runtime.userHome), config, automodeCodeHostOf(config));
}
/** One line per rule or route a change takes out, then per one it puts in, each naming its setting. */
function stepsOf(path, changes) {
    const where = (change) => `${path} ${change.setting}`;
    return [
        ...changes.flatMap((change) => change.removed.map((item) => `  REMOVE ${where(change)}: ${item}`)),
        ...changes.flatMap((change) => change.added.map((item) => `  ADD ${where(change)}: ${item}`)),
    ];
}
/**
 * Reads the settings and the record, plans, and with --yes writes. The record is written twice around the settings:
 * first naming every rule the write may leave there (owned and added), then naming only what is left, so a write
 * stopped between the two never leaves a synced rule the record does not name, which would read as the person's own.
 */
async function apply(args, runtime, document, plan, unchanged) {
    const target = permissionsTargetOf(runtime, document);
    const settings = await readPermissionsFile(runtime, document, target.settingsPath);
    const record = await readAllowRecord(runtime.files, target.allowRecordPath);
    const owned = record.get(target.settingsPath) ?? [];
    const { settings: next, changes, owned: after } = plan(settings.json, owned);
    const recordAfter = after === undefined ? record : withOwned(record, target.settingsPath, after);
    const yes = args.switches.has('yes');
    if (next === undefined) {
        if (yes && !sameRecord(record, recordAfter)) {
            await writeAllowRecord(runtime.files, target.allowRecordPath, recordAfter);
        }
        runtime.out.stdout(`UNCHANGED ${target.settingsPath}: ${unchanged}`);
        return EXIT.ok;
    }
    const steps = stepsOf(target.settingsPath, changes);
    if (!yes) {
        runtime.out.stdout('PREVIEW nothing written (add --yes to write)');
        steps.forEach((line) => runtime.out.stdout(line));
        return EXIT.ok;
    }
    const during = after === undefined ? record : withOwned(record, target.settingsPath, [...owned, ...after]);
    if (!sameRecord(record, during)) {
        await writeAllowRecord(runtime.files, target.allowRecordPath, during);
    }
    const backup = await writePermissionsFile(runtime, document, target, settings, next);
    if (!sameRecord(during, recordAfter)) {
        await writeAllowRecord(runtime.files, target.allowRecordPath, recordAfter);
    }
    runtime.out.stdout(`WROTE the changes below${backup === undefined ? '' : `; the old settings file is at ${backup}`}`);
    steps.forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
}
