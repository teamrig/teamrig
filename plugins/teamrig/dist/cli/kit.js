import { basename, dirname } from 'node:path';
import { activeRush } from "../budget/burst-record.js";
import { BurstLog } from "../budget/burst-log.js";
import { rushOverlay } from "../budget/rush.js";
import { ConfigLock } from "../config/config-lock.js";
import { formatConfig, loadConfig } from "../config/load.js";
import { SHIPPED_CONFIG_FORMAT } from "../config/migrate.js";
import { Roster } from "../config/roster.js";
import { blocksWrites } from "../config/gates.js";
import { parseConfigText } from "../config/text.js";
import { isRecord } from "../core/guards.js";
import { ENV, KIT_NAME, resolveKitHome, teamConfigFile, teamPaths } from "../core/home.js";
import { ID_PATTERN } from "../core/ids.js";
import { resolveTeam, TEAM_POINTER } from "../core/team.js";
import { TimeZone } from "../core/zone.js";
import { JsonlRenameLog } from "../names/log.js";
import { CONFIG_FORMAT_STEP, stepCommandOf } from "../steps/pending.js";
import { RefusedError } from "./runtime.js";
import { fileLockOf } from "./file-locks.js";
import { identityOf, pathsIfKnown } from "./host.js";
/** The folder the reader's host loads a person's skills from: none for a reader with no host, or a host that tells no folder. */
function hostSkillsOf(reader) {
    const { host, platform, env, userHome } = reader;
    return host === undefined || platform === undefined ? undefined : pathsIfKnown({ host, platform, env })?.skills(userHome);
}
/** The lock every change to the team's config is read and written under (config-lock.ts). */
export function configLockOf(runtime, kit, config) {
    const place = { configPath: kit.load.path, backupsDir: kit.paths.backups };
    return new ConfigLock(fileLockOf(runtime, kit.paths.configLock, config.lock), runtime.files, runtime.clock, place);
}
/** The rename log, its lock and the roster it gives, for recording a rename. */
export function renameDepsOf(runtime, kit, config) {
    const { files, clock } = runtime;
    return {
        log: new JsonlRenameLog(files, kit.paths.renames),
        mutex: fileLockOf(runtime, kit.paths.renamesLock, config.lock),
        clock,
        rosterOf: (renames) => new Roster(config, kit.paths.team, renames),
    };
}
/**
 * The team's sessions with every rename applied, so a name any session has had resolves. A damaged
 * or newer line in the rename log is skipped here; `doctor` reports it.
 */
export async function rosterOf(runtime, kit, config) {
    const { renames } = await new JsonlRenameLog(runtime.files, kit.paths.renames).read();
    return new Roster(config, kit.paths.team, renames);
}
/** The id of the session a command line names by id, current name or former name; anything else is refused. */
export function sessionIdOf(roster, text) {
    const found = roster.lookup(text);
    if (!found.ok) {
        throw new RefusedError(found.error);
    }
    return found.id;
}
/** The caller's id when it leads the team; anyone else is refused, naming the lead and `what` only the lead does. */
export function leadOnly(roster, caller, what) {
    const by = sessionIdOf(roster, caller);
    const lead = roster.holderOf('lead');
    if (by !== lead) {
        throw new RefusedError(`only the lead${lead === undefined ? '' : ` (${roster.nameOf(lead) ?? lead})`} ${what}`);
    }
    return by;
}
/**
 * The caller's id when it leads the team or holds its delivery owner role; anyone else is refused, naming them and
 * `what` only they do.
 */
export function leadOrDeliveryOwnerOnly(roster, caller, what) {
    const by = sessionIdOf(roster, caller);
    const holders = [...new Set([roster.holderOf('lead'), roster.holderOf('deliveryOwner')].flatMap((id) => id ?? []))];
    if (!holders.includes(by)) {
        const named = holders.map((id) => roster.nameOf(id) ?? id);
        throw new RefusedError(`only the lead or the delivery owner${named.length === 0 ? '' : ` (${named.join(', ')})`} ${what}`);
    }
    return by;
}
/**
 * For a filter or a status: the id when the text names a session, and the id of a session no longer
 * on the team, given as its id or a name it had, so a past session's records stay reachable.
 * Anything else is refused.
 */
export function pastOrPresentIdOf(roster, text) {
    const found = roster.lookup(text);
    if (found.ok) {
        return found.id;
    }
    if (found.pastId !== undefined) {
        return found.pastId;
    }
    if (!ID_PATTERN.test(text)) {
        throw new RefusedError(found.error);
    }
    return text;
}
/** The folders a config moves: its `paths`, and the handover folder from `refresh`. */
function overridesOf(config) {
    const { handoverDir } = config.refresh;
    return { ...config.paths, ...(handoverDir === undefined ? {} : { handover: handoverDir }) };
}
/**
 * The team's folder under the kit home, its config and the paths the config moves. A team under another takes the
 * budget keys of the account's week it leaves unset from the team above (`AccountBudget`).
 */
export async function openKit(runtime, team) {
    const kitHome = resolveKitHome(runtime.env, runtime.userHome);
    const load = await teamConfigOf(runtime, team, []);
    const paths = teamPaths(kitHome, team, hostSkillsOf(runtime), load.status === 'loaded' ? overridesOf(load.config) : {});
    if (load.status !== 'loaded') {
        return { load, paths };
    }
    // The week's use is not read here: it opens every kit of the tree (accountWeekOn), which would open this one again.
    // A rush past its stop % ends by the end record the budget hook writes (hook-budget.ts), so the log alone is enough.
    const rush = activeRush((await new BurstLog(runtime.files, paths.bursts).read()).records, runtime.clock.now(), undefined);
    return rush === undefined ? { load, paths } : { load: { ...load, config: rushOverlay(load.config) }, paths, rush };
}
/** Another team's config as `openKit` reads it, over the team above's, without a rush's overlay: for a read of a team's settings. */
export function readTeamConfig(runtime, team) {
    return teamConfigOf(runtime, team, []);
}
/** The team's config as its file reads now, read the way `openTeamKit` read it: for a change made under the config lock. */
export function reloadTeamConfig(runtime, kit) {
    return teamConfigOf(runtime, kit.paths.team, []);
}
/**
 * A team's config over the team above's (`openKit`); `below` holds the teams it is read for, so parent links that go
 * round in a loop end at the first team met again, which `doctor` names (tree-loop).
 */
async function teamConfigOf(runtime, team, below) {
    const format = runtime.configFormat ?? SHIPPED_CONFIG_FORMAT;
    const path = teamConfigFile(resolveKitHome(runtime.env, runtime.userHome), team);
    const chain = [...below, team];
    return loadConfig(runtime.files, path, runtime.userHome, format.migrations, format.version, async (own) => {
        const parent = own.team?.parent;
        if (parent === undefined || chain.includes(parent)) {
            return undefined;
        }
        const above = await teamConfigOf(runtime, parent, chain);
        return above.status === 'loaded' ? above.config.budget : undefined;
    });
}
/**
 * Where to look for a team pointer: the given folders in order, then the folder the run's host says it started
 * the session in, so a command run from a subfolder or a temp folder still finds its team. A host telling no such
 * folder adds none.
 */
export function teamFolders(runtime, first) {
    return [...first, identityOf(runtime).projectDir].flatMap((folder) => (folder?.trim() ? [folder] : []));
}
/** A command's team: `$TEAMRIG_TEAM`, else the nearest pointer. Without one the command refuses. */
export async function findTeam(runtime) {
    return foundTeamOf(await lookForTeam(runtime));
}
/** Where {@link findTeam} looks, refusing nothing: for a command that also answers a run with no team. */
export function lookForTeam(runtime) {
    return resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
}
/** The team a look found; with none, or with a pointer that names none, the command refuses. */
export function foundTeamOf(found) {
    switch (found.kind) {
        case 'none':
            throw new RefusedError(`no team here: create one with ${KIT_NAME} team create <team> --sessions <id,id>, set $${ENV.team}, or put ${TEAM_POINTER} {"team": "<id>"} in the project folder`);
        case 'broken':
            throw new RefusedError(`${found.from} ${found.problem}`);
        case 'team':
            return { team: found.team, from: found.from };
    }
}
/**
 * The team's project folder, where its CLAUDE.md and rule files sit: `team.project`, else the folder of its pointer
 * file; for a team named by `$TEAMRIG_TEAM` alone, the folder the host started the session in, else the working folder.
 */
export async function projectFolder(runtime, config) {
    const { from } = await findTeam(runtime);
    return teamProjectOf(config, from) ?? teamFolders(runtime, [])[0] ?? runtime.cwd;
}
/**
 * The team's project folder by its config and the pointer it was found by (`FoundTeam.from`): `team.project`,
 * else the pointer's folder; none for a team named by `$TEAMRIG_TEAM` alone.
 */
export function teamProjectOf(config, from) {
    return config.team?.project ?? (basename(from) === TEAM_POINTER ? dirname(from) : undefined);
}
/** The kit of a command's team (see `findTeam`). */
export async function openTeamKit(runtime) {
    return openKit(runtime, (await findTeam(runtime)).team);
}
export function issueText(issue) {
    return `${issue.path === '' ? '(top level)' : issue.path}: ${issue.message}`;
}
/**
 * The config a command is about to write, read back as every later command will read it; refused, so nothing
 * is written, when it would not load or would load with a problem; `home` is the user's home folder its `~` paths read
 * from.
 */
export function checkedNextConfig(json, home) {
    return checkedRead(json, home).config;
}
/**
 * The config a command rewrites from what this tab reads of it, refused when that read has a warning (#1478): the
 * tab reads a value only a newer teamrig knows as left out, so a write built from that read would delete it.
 */
export function checkedWholeConfig(json, home) {
    const { config, warnings } = checkedRead(json, home);
    const [warning] = warnings;
    if (warning !== undefined) {
        throw new RefusedError(`nothing written: ${issueText(warning)}; a write from this tab would drop it`);
    }
    return config;
}
function checkedRead(json, home) {
    const next = parseConfigText(formatConfig(json), home);
    if (next.status !== 'loaded') {
        throw new RefusedError(`the new config cannot be read: ${issueText(next.issue)}`);
    }
    const [problem] = next.issues;
    if (problem !== undefined) {
        throw new RefusedError(`nothing written: ${issueText(problem)}`);
    }
    return next;
}
/** The zone the team's people read and type times in: the config's `timeZone`, else the machine's. */
export function teamZone(config, runtime) {
    return TimeZone.resolve(config.timeZone, runtime.timeZone);
}
/** The clock the start rules are read on: this moment, and the machine's zone a team without `timeZone` reads them in. */
export function rulesClockOf(runtime) {
    return { now: new Date(runtime.clock.now()), machineZone: runtime.timeZone };
}
/**
 * The team config. A config with problems still loads, each bad field on its default: reads go
 * on with a warning, and so do writes, unless a problem sits on a permissions key (`blocksWrites`),
 * when writes are refused until it is fixed. A config from a newer teamrig is read best-effort and
 * never written through.
 */
export function requireConfig(kit, runtime, access) {
    const load = loadedConfig(kit);
    const newer = newerConfigText(load);
    if (access === 'write') {
        if (newer !== undefined) {
            throw new RefusedError(`${newer} before writing`);
        }
        const blocking = load.issues.filter(blocksWrites);
        const [first] = blocking;
        if (first !== undefined) {
            throw new RefusedError(`the team config has ${blocking.length} problem(s) on a permissions key (first: ${issueText(first)}); run: teamrig config validate`);
        }
    }
    for (const warning of configWarnings(load)) {
        runtime.out.stderr(`WARN ${warning}`);
    }
    const [warning] = load.warnings;
    if (warning !== undefined) {
        runtime.out.stderr(`WARN config: ${load.warnings.length} warning(s) (first: ${issueText(warning)}); run: teamrig config validate`);
    }
    return load.config;
}
/** A team config file that exists on disk could not be parsed (such as halfway through a write). */
export class UnreadableConfigError extends RefusedError {
}
/** The kit's config as it loaded; refused when the team has none, or it cannot be read at all. */
export function loadedConfig(kit) {
    const { load } = kit;
    switch (load.status) {
        case 'missing':
            throw new RefusedError(`no team config at ${load.path}; create it with: ${KIT_NAME} team create ${kit.paths.team} --sessions <id,id>`);
        case 'unreadable':
            throw new UnreadableConfigError(`the team config at ${load.path} cannot be read: ${issueText(load.issue)}`);
        case 'loaded':
            return load;
    }
}
/**
 * The kit's config as it loaded, for a command that rewrites the file itself: refused, beside what loadedConfig
 * refuses, when the file is from a newer teamrig, whose keys a rewrite would drop, or in an older layout, which the
 * config-format step updates first with a backup.
 */
export function rewritableConfig(kit) {
    const load = loadedConfig(kit);
    if (load.newerVersion !== undefined) {
        throw new RefusedError(`${load.path} is config version ${load.newerVersion}, from a newer teamrig; update teamrig before writing`);
    }
    if (load.pending !== undefined) {
        throw new RefusedError(`${load.path} is config version ${load.pending.fromVersion}, an older layout, so a setting cannot change until it is updated; to update it, with a backup kept first, type: ${stepCommandOf(CONFIG_FORMAT_STEP.id)}`);
    }
    return load;
}
/**
 * What a read through `load` must tell its reader, one line each: the file is from a newer teamrig, some fields are
 * on their defaults. A command printing for a person writes them as `WARN` lines (`requireConfig`); one answering
 * as data carries them in its answer, so its output stays data.
 */
export function configWarnings(load) {
    const [first] = load.issues;
    const newer = newerConfigText(load);
    return [
        ...(newer === undefined ? [] : [`${newer}; reading it best-effort`]),
        ...(first === undefined ? [] : [`config: ${load.issues.length} problem(s), defaults used (first: ${issueText(first)}); run: teamrig config validate`]),
    ];
}
/** What to say of a config a newer teamrig wrote, or undefined for one this teamrig knows whole. */
function newerConfigText(load) {
    return load.newerVersion === undefined ? undefined : `${load.path} is config version ${load.newerVersion}, from a newer teamrig; update teamrig`;
}
/** The config file's own JSON, not the copy migrated in memory, so nothing else in it changes, its version included. */
export async function configFileJson(runtime, path) {
    const text = await runtime.files.read(path);
    let raw;
    try {
        raw = text === undefined ? undefined : JSON.parse(text);
    }
    catch {
        raw = undefined;
    }
    if (!isRecord(raw)) {
        throw new RefusedError(`${path} changed while it was read; run the command again`);
    }
    return raw;
}
