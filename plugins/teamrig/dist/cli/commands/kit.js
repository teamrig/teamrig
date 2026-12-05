import { join } from 'node:path';
import { writeConfigWithBackup } from "../../config/load.js";
import { errorMessage } from "../../core/guards.js";
import { resolveKitHome } from "../../core/home.js";
import { WRITE_SWITCH } from "../../core/settings-writers.js";
import { KIT_VERSION } from "../../core/version.js";
import { clientRootOf } from "../../exec/client-integrity.js";
import { compareVersions, parseVersion } from "../../core/release-version.js";
import { hookLauncher, syncKitLauncher } from "../../kit/hook-launcher.js";
import { checkAttestation } from "../../kit/kit-attestation.js";
import { kitMarkedPaths, markedMutex } from "../../kit/install-mark.js";
import { channelReleaseOf, cloneRelease, isKitChannel, KIT_CHANNELS, listChannel } from "../../kit/kit-release.js";
import { findProgram } from "../../open/host-program.js";
import { cliLauncherFolder, cliLauncherPath } from "../../restore/cli-launcher.js";
import { cliOnPathSteps } from "../../restore/cli-on-path.js";
import { installRunningKit, keptAsideNote, KIT_COMMAND_LOCK, kitInstallLockPath, kitRepairNote, kitRepairOf } from "../../kit/kit-self-install.js";
import { damagedPreviewWhy, installKitVersion, KIT_LOCK_BUSY, kitInstallParts, kitLeftovers, listKitVersions, planKitUse, prunableKitVersions, pruneKitVersions, readKitCurrent, uninstallKit, useKitVersion, kitVersionFolder, } from "../../kit/kit-versions.js";
import { noPositionals, requiredFlag, UsageError } from "../args.js";
import { fileLockOf } from "../file-locks.js";
import { kitLauncherHooksOf } from "../host.js";
import { EXIT, RefusedError } from "../runtime.js";
import { readUserSettings } from "../user-settings.js";
/**
 * `teamrig kit ...`: teamrig's own install under the kit home (src/kit/kit-versions.ts), the copy of each release a
 * session start ran, one named current; hosts run it once their hooks point at the kit home. `kit versions` lists
 * what is kept, `kit use` moves which one is current, `kit prune` removes the ones past the rollback window,
 * `kit update` installs a channel's newest release by its tag, `kit uninstall` removes the install, its hook lines first.
 */
const LATEST = 'latest';
function kitHomeOf(runtime) {
    return resolveKitHome(runtime.env, runtime.userHome);
}
/**
 * The kit home's install lock as the person's command takes it: a short wait for a session start's copy, with the
 * install's read-only mark lifted while the command changes it. A mark that cannot be set again is told, not failed:
 * the change did happen, and the next locked change sets it.
 */
function commandLockOf(runtime, kitHome) {
    return markedMutex(fileLockOf(runtime, kitInstallLockPath(kitHome), KIT_COMMAND_LOCK), runtime.installMark, kitMarkedPaths(kitHome), (error) => {
        runtime.out.stderr(`NOTE ${errorMessage(error)}; the next teamrig kit change sets it again`);
    });
}
/** How a record names where its version came from. */
function sourceText({ source }) {
    return source.kind === 'github-release' ? `github-release ${source.tag} ${source.commit}` : source.kind;
}
/**
 * `teamrig kit versions`: the versions kept in the kit home, newest first, the one in use marked `current`, with
 * `pinned` when `teamrig kit use` pinned it, and those a prune would remove marked `past the rollback window`.
 */
export async function kitVersions(args, runtime) {
    noPositionals(args);
    const kitHome = kitHomeOf(runtime);
    const kept = await listKitVersions(runtime.files, kitHome);
    if (kept.length === 0) {
        runtime.out.stdout(`no teamrig version is installed in ${kitHome}; a session start of the teamrig plugin installs one`);
        return EXIT.ok;
    }
    const current = await readKitCurrent(runtime.files, kitHome);
    const prunable = new Set(await prunableKitVersions(runtime.files, kitHome));
    for (const version of kept) {
        const marks = version === current?.version ? [current.pinned ? 'current, pinned' : 'current', sourceText(current)] : prunable.has(version) ? ['past the rollback window'] : [];
        runtime.out.stdout(marks.length === 0 ? version : `${version}  ${marks.join('  ')}`);
    }
    if (current === undefined) {
        runtime.out.stdout('NOTE no version is current: the records naming it are missing or disagree; teamrig kit use --latest names the newest');
    }
    return EXIT.ok;
}
/** The version `kit use` names: one positional, or `--latest`, never both. */
function useTargetOf(args) {
    const latest = args.switches.has(LATEST);
    const [version, ...more] = args.positionals;
    if (more.length > 0 || (latest && version !== undefined) || (!latest && version === undefined)) {
        throw new UsageError('teamrig kit use takes one version, or --latest: teamrig kit use <version>|--latest [--yes]');
    }
    return version === undefined ? { kind: 'latest' } : { kind: 'version', version };
}
/**
 * `teamrig kit use <version>|--latest [--yes]`: moves `current` to a kept version whose files match its integrity list.
 * A named version is pinned, so a session start of a newer plugin leaves it in use; `--latest` moves to the newest kept
 * one and clears the pin. Without `--yes` it shows the move and writes nothing. Its write is a settings writer's
 * (src/core/settings-writers.ts): it names the code every host's guards run once their hooks point at the kit
 * home, so only the person runs it.
 */
export async function kitUse(args, runtime) {
    const target = useTargetOf(args);
    const ports = { files: runtime.files, kitHome: kitHomeOf(runtime) };
    if (!args.switches.has(WRITE_SWITCH)) {
        const plan = await planKitUse(ports, target);
        if (plan.kind === 'refused') {
            throw new RefusedError(`teamrig kit use: ${plan.why}`);
        }
        if (plan.kind === 'damaged') {
            throw new RefusedError(`teamrig kit use: ${damagedPreviewWhy(plan)}`);
        }
        const from = plan.previous === undefined ? 'no version' : plan.previous.version;
        const pin = plan.next.pinned ? ', pinned' : ', no pin';
        runtime.out.stdout(`PREVIEW nothing written (add --${WRITE_SWITCH} to write): current ${from} -> ${plan.next.version}${pin}`);
        return EXIT.ok;
    }
    const outcome = await useKitVersion({ ...ports, lock: commandLockOf(runtime, ports.kitHome) }, target);
    if (outcome.kind === 'refused') {
        throw new RefusedError(`teamrig kit use: ${outcome.why}`);
    }
    const from = outcome.previous === undefined ? '' : ` (was ${outcome.previous})`;
    const pin = outcome.pinned ? `pinned: a session start of a newer plugin leaves it in use until teamrig kit use --${LATEST}` : 'no pin';
    runtime.out.stdout(`WROTE current ${outcome.version}${from}, ${pin}`);
    return EXIT.ok;
}
/** A count, then the names when there are any: `2: a, b`, or `0`. */
function countedList(names) {
    return names.length === 0 ? '0' : `${names.length}: ${names.join(', ')}`;
}
/**
 * `teamrig kit prune [--yes]`: removes the kept versions past the rollback window, never the one in use nor the newest
 * newer one, and what stopped installs left (`versions/<v>.partial`, `<v>.replaced`, temp files). Without `--yes` it
 * names them and removes nothing. A version a running process holds open stays for the next prune.
 */
export async function kitPrune(args, runtime) {
    noPositionals(args);
    const kitHome = kitHomeOf(runtime);
    if (!args.switches.has(WRITE_SWITCH)) {
        const prunable = await prunableKitVersions(runtime.files, kitHome);
        runtime.out.stdout(`PREVIEW nothing removed (add --${WRITE_SWITCH} to remove): removed ${countedList(prunable)}`);
        const leftovers = (await kitLeftovers(runtime.files, kitHome)).map((leftover) => leftover.path);
        if (leftovers.length > 0) {
            runtime.out.stdout(`PREVIEW leftovers of stopped installs ${countedList(leftovers)}`);
        }
        return EXIT.ok;
    }
    const outcome = await pruneKitVersions({ files: runtime.files, tree: runtime.kitTree, kitHome, lock: commandLockOf(runtime, kitHome) });
    if (outcome.kind === 'busy') {
        throw new RefusedError(`teamrig kit prune: ${KIT_LOCK_BUSY}`);
    }
    runtime.out.stdout(`REMOVED ${countedList(outcome.removed)}`);
    if (outcome.leftovers.length > 0) {
        runtime.out.stdout(`REMOVED leftovers of stopped installs ${countedList(outcome.leftovers)}`);
    }
    if (outcome.failed.length > 0) {
        runtime.out.stdout(`NOTE left for the next prune, a running process holds a file: ${outcome.failed.join(', ')}`);
        return EXIT.failed;
    }
    return EXIT.ok;
}
/** A release's commit as git names it: 40 lowercase hex characters. */
const COMMIT = /^[0-9a-f]{40}$/u;
/** What the PATH lines end with: a terminal open already keeps the PATH it started with. */
export const NEW_TERMINAL_NOTE = 'NOTE open a new terminal: one open already keeps the PATH it started with';
/**
 * Puts `teamrig` on the user's PATH as a plugin's session start does (src/restore/cli-on-path.ts): the kit home's bin
 * shims, then that folder added to the user's PATH, every entry kept. It runs once `launcherWritten` wrote the kit
 * launcher the shims run, or as a preview of that, so the PATH never names a folder with no launcher in it. Without
 * `write` it names each step and takes none; failed when a step fails.
 */
async function cliPutOnPath(runtime, kitHome, write) {
    const { files, platform, restore } = runtime;
    const steps = await cliOnPathSteps({ files, kitHome, platform, userPath: restore.userPath, markExecutable: restore.markExecutable });
    if (steps.length === 0) {
        runtime.out.stdout(`UNCHANGED teamrig is on your PATH already (${restore.userPath.where})`);
        return EXIT.ok;
    }
    if (!write) {
        steps.forEach((step) => runtime.out.stdout(`PREVIEW ${step.line}`));
        return EXIT.ok;
    }
    for (const step of steps) {
        try {
            await step.act();
        }
        catch (error) {
            runtime.out.stdout(`FAILED ${step.line}: ${error instanceof Error ? error.message : String(error)}`);
            return EXIT.failed;
        }
        runtime.out.stdout(step.line);
    }
    runtime.out.stdout(NEW_TERMINAL_NOTE);
    return EXIT.ok;
}
/** The release `kit install` records: `--tag`, which must name this client's own version, and its 40-hex `--commit`. */
function releaseSourceOf(args) {
    const tag = requiredFlag(args.flags, 'tag');
    const commit = requiredFlag(args.flags, 'commit');
    if (tag !== `v${KIT_VERSION}`) {
        throw new UsageError(`teamrig kit install: --tag ${tag} is not this teamrig's release tag v${KIT_VERSION}`);
    }
    if (!COMMIT.test(commit)) {
        throw new UsageError(`teamrig kit install: --commit ${commit} is not a 40-character git commit`);
    }
    return { kind: 'github-release', tag, commit };
}
/**
 * `teamrig kit install --tag <tag> --commit <sha> [--yes]`: copies the running teamrig, a clone of the release branch,
 * into the kit home's `versions/` as the release `--tag` at `--commit` names, makes it current unless a pin or a newer
 * version holds `current`, and writes the kit launcher hook lines run (`<kit home>/bin/teamrig.mjs`). It is the install
 * a session start does for a host whose plugin runs teamrig, for a host with none; the teamrig install script runs it
 * before `teamrig setup hooks`. Last it puts `teamrig` on the user's PATH as that session start does (cliPutOnPath).
 * Without `--yes` it shows the install and writes nothing. Its write is a settings writer's
 * (src/core/settings-writers.ts): it moves the code every host's guards run, so only the person runs it.
 */
export async function kitInstall(args, runtime) {
    noPositionals(args);
    const source = releaseSourceOf(args);
    const kitHome = kitHomeOf(runtime);
    const clientRoot = clientRootOf(runtime.self.script);
    const release = `teamrig ${KIT_VERSION} (${sourceText({ source })})`;
    if (!args.switches.has(WRITE_SWITCH)) {
        const current = await readKitCurrent(runtime.files, kitHome);
        runtime.out.stdout(`PREVIEW nothing written (add --${WRITE_SWITCH} to write): copy ${release} from ${clientRoot} to ${kitVersionFolder(kitHome, KIT_VERSION)}; ` +
            `current ${current?.version ?? 'no version'} -> ${KIT_VERSION} unless a pin or a newer version holds it; ` +
            `then write ${cliLauncherPath(kitHome)}, the kit launcher, from the copy current names once it matches its integrity list`);
        return cliPutOnPath(runtime, kitHome, false);
    }
    const outcome = await installRunningKit({
        files: runtime.files,
        tree: runtime.kitTree,
        kitHome,
        clientRoot,
        version: KIT_VERSION,
        source,
        lock: commandLockOf(runtime, kitHome),
    });
    if (outcome.kind === 'skipped') {
        if (outcome.why === 'no-integrity-list') {
            throw new RefusedError(`teamrig kit install: ${clientRoot} holds no integrity list, so it is no built release; nothing written`);
        }
        runtime.out.stdout(`UNCHANGED ${release} runs from the kit home already`);
    }
    const written = outcome.kind === 'skipped' ? await launcherWritten(runtime, kitHome) : await installReported('kit install', outcome, release, runtime, kitHome);
    return written === EXIT.ok ? cliPutOnPath(runtime, kitHome, true) : written;
}
/**
 * Prints what an install of `release` did, a damaged kept copy it copied again first, then writes the kit launcher of
 * the version current names: refused for a held lock or a release the install would not take, failed when no launcher
 * could be written.
 */
async function installReported(command, outcome, release, runtime, kitHome) {
    const repaired = kitRepairOf(outcome);
    if (repaired !== undefined) {
        runtime.out.stdout(`NOTE ${kitRepairNote(repaired)}`);
    }
    switch (outcome.kind) {
        case 'busy':
            throw new RefusedError(`teamrig ${command}: ${KIT_LOCK_BUSY}`);
        case 'refused':
            throw new RefusedError(`teamrig ${command}: ${outcome.why}`);
        case 'installed':
            runtime.out.stdout(`WROTE current ${outcome.version}${outcome.previous === undefined ? '' : ` (was ${outcome.previous})`}: ${release}`);
            break;
        case 'current':
            runtime.out.stdout(`UNCHANGED current ${outcome.version} is installed already`);
            break;
        case 'pinned':
        case 'older':
            runtime.out.stdout(`NOTE ${keptAsideNote(outcome)}`);
            break;
    }
    return launcherWritten(runtime, kitHome);
}
/**
 * Writes the kit launcher of the version current names under the install lock, saying whether it changed: refused
 * while another process holds the lock, failed when none could be written.
 */
async function launcherWritten(runtime, kitHome) {
    const launcher = await syncKitLauncher(runtime.files, kitHome, commandLockOf(runtime, kitHome));
    if (launcher.kind === 'busy') {
        throw new RefusedError(`teamrig kit: the kit launcher is not written: ${KIT_LOCK_BUSY}`);
    }
    if (launcher.kind === 'missing') {
        runtime.out.stdout(`NOTE the kit launcher is not written: ${launcher.why}`);
        return EXIT.failed;
    }
    runtime.out.stdout(`${launcher.kind === 'written' ? 'WROTE' : 'UNCHANGED'} ${launcher.path}: the kit launcher of teamrig ${launcher.version}`);
    return EXIT.ok;
}
/** The channel `kit update` follows: `--channel`, else stable. */
function updateChannelOf(args) {
    const named = args.flags.get('channel') ?? 'stable';
    if (!isKitChannel(named)) {
        throw new UsageError(`teamrig kit update: --channel ${named} is no channel; name ${Object.keys(KIT_CHANNELS).join(' or ')}`);
    }
    return named;
}
/** The switch that installs a release without its attestation check, which only the person types. */
const NO_ATTESTATION_SWITCH = 'no-attestation';
/**
 * A program by its absolute path from PATH, never a bare name Windows would look for in the current folder first;
 * undefined when PATH has none, or only one run through another program.
 */
async function programOf(runtime, name) {
    const found = await findProgram({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, name);
    return found.kind === 'missing' || found.program.prefix.length > 0 ? undefined : found.program.command;
}
async function gitOf(runtime) {
    const git = await programOf(runtime, 'git');
    if (git === undefined) {
        throw new RefusedError('teamrig kit update: no git program is on PATH; install git and run this again; nothing written');
    }
    return git;
}
/** The gh program that checks the attestation, or undefined under --no-attestation; refused when PATH has none. */
async function attestationGhOf(args, runtime) {
    if (args.switches.has(NO_ATTESTATION_SWITCH))
        return undefined;
    const gh = await programOf(runtime, 'gh');
    if (gh === undefined) {
        throw new RefusedError(`teamrig kit update: no gh program is on PATH, which checks that the release workflow built the release; install gh, sign it in (gh auth login) and run this again, or add --${NO_ATTESTATION_SWITCH} to install without that check; nothing written`);
    }
    return gh;
}
/**
 * `teamrig kit update [--channel stable|preview] [--no-attestation] [--yes]`: the already-installed teamrig finds the
 * newest release tag at the head of the channel's branch, clones it by that tag into a folder of the kit home's
 * `install/`, checks the clone's HEAD is the tag's commit and that the release workflow attested its integrity list
 * under the tag's name (`gh attestation verify`; gh must be on PATH unless the person types `--no-attestation`, and
 * the run then says what it skipped), and installs it as `kit install` does: current moves to it unless a pin holds
 * it, and the launcher is written. It refuses a release older than current (only `kit use` moves down) and touches no
 * hooks file. Without `--yes` it shows the release and writes nothing; its write is a settings writer's, as
 * `kit install`'s is.
 */
export async function kitUpdate(args, runtime) {
    noPositionals(args);
    const channel = updateChannelOf(args);
    const branch = KIT_CHANNELS[channel];
    const kitHome = kitHomeOf(runtime);
    const git = { git: await gitOf(runtime), run: runtime.run };
    const gh = await attestationGhOf(args, runtime);
    const listed = await listChannel(git, branch);
    if (listed.kind === 'failed') {
        throw new RefusedError(`teamrig kit update: ${listed.why}; nothing written`);
    }
    const found = channelReleaseOf(listed.text, branch);
    if (found.kind === 'none') {
        throw new RefusedError(`teamrig kit update: the ${channel} channel: ${found.why}; nothing written`);
    }
    const { release } = found;
    const current = await readKitCurrent(runtime.files, kitHome);
    const order = current === undefined ? 1 : releaseOrder(release.version, current.version);
    if (current !== undefined && order < 0) {
        throw new RefusedError(`teamrig kit update: the ${channel} channel's ${release.tag} is older than current ${current.version}; an update never moves current down, teamrig kit use <version> does`);
    }
    if (current !== undefined && order === 0) {
        runtime.out.stdout(`UNCHANGED current ${current.version} is the ${channel} channel's newest release ${release.tag}`);
        return EXIT.ok;
    }
    const source = { kind: 'github-release', tag: release.tag, commit: release.commit };
    const text = `teamrig ${release.version} (${sourceText({ source })})`;
    const skipped = `the attestation check skipped (--${NO_ATTESTATION_SWITCH}): nothing shows the release workflow built ${release.tag}, only that its tag names it`;
    if (!args.switches.has(WRITE_SWITCH)) {
        runtime.out.stdout(`PREVIEW nothing written (add --${WRITE_SWITCH} to write): clone ${text} of the ${channel} channel into ${kitVersionFolder(kitHome, release.version)}` +
            `${gh === undefined ? '' : ', checking its attestation with gh'}; current ${current?.version ?? 'no version'} -> ${release.version} unless a pin holds it`);
        if (gh === undefined)
            runtime.out.stdout(`NOTE ${skipped}`);
        return EXIT.ok;
    }
    const folder = join(kitHome, 'install', `kit-update-${runtime.pid}`);
    await runtime.kitTree.removeFolder(folder);
    try {
        const clone = await cloneRelease(git, release, folder);
        if (clone.kind === 'failed') {
            throw new RefusedError(`teamrig kit update: ${clone.why}; nothing written`);
        }
        if (gh === undefined) {
            runtime.out.stdout(`NOTE ${skipped}`);
        }
        else {
            const check = await checkAttestation({ gh, run: runtime.run, files: runtime.files }, release, clone.pluginRoot, folder);
            if (check.kind === 'failed') {
                throw new RefusedError(`teamrig kit update: ${check.why}; nothing written`);
            }
            runtime.out.stdout(`VERIFIED ${release.tag}: the release workflow attested its integrity list, sha256 ${check.sha256}`);
        }
        const outcome = await installKitVersion({
            files: runtime.files,
            tree: runtime.kitTree,
            kitHome,
            from: clone.pluginRoot,
            version: release.version,
            source,
            lock: commandLockOf(runtime, kitHome),
        });
        return await installReported('kit update', outcome, text, runtime, kitHome);
    }
    finally {
        await runtime.kitTree.removeFolder(folder);
    }
}
/** Where release `a` stands to `b`: negative before, zero the same, positive after; a version neither parses as is after. */
function releaseOrder(a, b) {
    const wanted = parseVersion(a);
    const held = parseVersion(b);
    return wanted === undefined || held === undefined ? 1 : compareVersions(wanted, held);
}
/** Each existing hooks file whose host's lines run the kit launcher, read and planned before anything is written. */
async function hooksRemovals(runtime, kitHome) {
    const launcher = hookLauncher(kitHome);
    const removals = [];
    for (const { port, lines } of kitLauncherHooksOf(runtime)) {
        const target = port.file(runtime.userHome);
        const current = await readUserSettings(runtime, target);
        if (!current.exists)
            continue;
        const answer = lines.remove(current.json, launcher);
        if (!answer.ok) {
            throw new RefusedError(`teamrig kit uninstall: ${target}: ${answer.problem}; nothing removed`);
        }
        removals.push({ host: port.host, target, file: answer.value.file, removed: answer.value.counts.removed });
    }
    return removals;
}
/**
 * `teamrig kit uninstall [--yes]`: takes teamrig's handlers that run this kit home's launcher out of each hooks file of
 * the person's whose host runs the kit launcher (the person's own handlers and another kit home's stay, T6321; the old
 * file is kept in the kit's backups folder first), then removes the launcher, its shims, the records naming the version
 * in use and every kept version, under the install lock, and last takes the bin folder a session start put on the
 * user's PATH (src/restore/cli-on-path.ts) back off it, only that entry. The teams, the backups and the install clone
 * stay. Without `--yes` it counts what would go and removes nothing; any hooks file it cannot edit refuses the run
 * before anything is written. Its write is a settings writer's (src/core/settings-writers.ts): it changes a host's
 * hooks, so only the person runs it.
 */
export async function kitUninstall(args, runtime) {
    noPositionals(args);
    const kitHome = kitHomeOf(runtime);
    const removals = await hooksRemovals(runtime, kitHome);
    const parts = await kitInstallParts(runtime.files, kitHome);
    const { userPath } = runtime.restore;
    const bin = cliLauncherFolder(kitHome);
    const onPath = await userPath.names(bin);
    const stays = `NOTE ${join(kitHome, 'teams')}, the backups and the install clone stay; a host's teamrig plugin installs teamrig again at its next session start, so remove the plugin first`;
    if (!args.switches.has(WRITE_SWITCH)) {
        const preview = `PREVIEW nothing removed (add --${WRITE_SWITCH} to remove)`;
        for (const removal of removals) {
            const none = `UNCHANGED ${removal.target}: it holds none of teamrig's handlers that run ${hookLauncher(kitHome).path}`;
            runtime.out.stdout(removal.file === undefined ? none : `${preview} ${removal.target}: removed ${removal.removed}`);
        }
        runtime.out.stdout(`${preview} ${kitHome}: versions ${countedList(parts.versions)}; files ${countedList(parts.files)}`);
        if (onPath)
            runtime.out.stdout(`${preview} ${bin} from the user's PATH (${userPath.where})`);
        runtime.out.stdout(stays);
        return EXIT.ok;
    }
    // The lines go first: a line left running a removed launcher would fail every hook call of its host.
    for (const removal of removals) {
        if (removal.file === undefined)
            continue;
        const target = { configPath: removal.target, backupsDir: join(kitHome, 'backups'), backupName: `${removal.host}-hooks` };
        const backup = await writeConfigWithBackup(runtime.files, target, removal.file, runtime.clock);
        runtime.out.stdout(`WROTE ${removal.target}: removed ${removal.removed}; the old file is at ${backup}`);
    }
    const outcome = await uninstallKit({ files: runtime.files, tree: runtime.kitTree, kitHome, lock: commandLockOf(runtime, kitHome) });
    if (outcome.kind === 'busy') {
        throw new RefusedError(`teamrig kit uninstall: ${KIT_LOCK_BUSY}; the hooks files above no longer run it: run this again to remove the kit home`);
    }
    runtime.out.stdout(`REMOVED ${countedList(outcome.removed)}`);
    // The PATH goes last: a terminal opened meanwhile finds a folder with no teamrig in it, never a half-removed one.
    const pathProblem = onPath ? await removedFromPath(userPath, bin) : undefined;
    if (onPath && pathProblem === undefined)
        runtime.out.stdout(`REMOVED ${bin} from the user's PATH (${userPath.where}); terminals open already keep their PATH`);
    runtime.out.stdout(stays);
    if (pathProblem !== undefined) {
        runtime.out.stdout(`NOTE the user's PATH (${userPath.where}) still names ${bin}: ${pathProblem}; run it again`);
    }
    if (outcome.failed.length > 0) {
        runtime.out.stdout(`NOTE left in place, a running process holds a file in it: ${outcome.failed.join(', ')}; run it again once that process ends`);
    }
    return outcome.failed.length > 0 || pathProblem !== undefined ? EXIT.failed : EXIT.ok;
}
/** Takes `folder` off the user's PATH: undefined once done, else what stopped it. */
async function removedFromPath(userPath, folder) {
    try {
        await userPath.remove(folder);
        return undefined;
    }
    catch (error) {
        return errorMessage(error);
    }
}
