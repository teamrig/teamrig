import { join } from 'node:path';
import { writeConfigWithBackup } from '../../config/load.ts';
import { errorMessage, type JsonRecord } from '../../core/guards.ts';
import { resolveKitHome } from '../../core/home.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import type { Mutex } from '../../core/lock.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { clientRootOf } from '../../exec/client-integrity.ts';
import { hookLauncher, launcherFollowing, syncKitLauncher, type KitLauncherSync } from '../../kit/hook-launcher.ts';
import { kitAutoUpdateChosen, kitAutoUpdateHeldText, kitAutoUpdateText, readKitAutoUpdate, sameKitAutoUpdate, writeKitAutoUpdate, type KitAutoUpdate } from '../../kit/kit-auto-update.ts';
import { recordKitAutoInstalled } from '../../kit/kit-auto-install.ts';
import { kitInstallMutex } from '../../kit/speed-cache-seed.ts';
import { isKitChannel, KIT_CHANNELS, type KitChannel } from '../../kit/kit-release.ts';
import { applyKitUpdate, findKitUpdate, releaseSource, type KitUpdatePorts } from '../../kit/kit-update.ts';
import { findProgram } from '../../open/host-program.ts';
import { cliLauncherFolder, cliLauncherPath } from '../../restore/cli-launcher.ts';
import { cliOnPathSteps } from '../../restore/cli-on-path.ts';
import { restoreLogPath } from '../../restore/registry.ts';
import type { UserPath } from '../../restore/user-path.ts';
import { installRunningKit, keptAsideNote, KIT_COMMAND_LOCK, kitInstallLockPath, kitInstallOutcomeText, kitRepairNote, kitRepairOf } from '../../kit/kit-self-install.ts';
import {
  damagedPreviewWhy,
  KIT_LOCK_BUSY,
  kitInstallParts,
  kitLeftovers,
  listKitVersions,
  planKitUse,
  prunableKitVersions,
  pruneKitVersions,
  readKitCurrent,
  uninstallKit,
  useKitVersion,
  kitVersionFolder,
  type KitCurrent,
  type KitInstallOutcome,
  type KitSource,
  type KitUseTarget,
} from '../../kit/kit-versions.ts';
import { noPositionals, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { fileLockOf, type FileLockRuntime } from '../file-locks.ts';
import { kitLauncherHooksOf } from '../host.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readUserSettings } from '../user-settings.ts';
import { hooksFollowed } from './kit-use-hooks.ts';
import { denyRemovalPreview, denyRemovals, removeDenyLines } from './uninstall-deny-lines.ts';
import { hookRemovalPreview, hookRemovals, removeHookBlocks } from './uninstall-git-hooks.ts';
import { restoreSandboxLines, sandboxRestorePreview, sandboxRestores } from './uninstall-sandbox-lines.ts';

/**
 * `teamrig kit ...`: teamrig's own install under the kit home (src/kit/kit-versions.ts), the copy of each release a
 * session start ran, one named current; hosts run it once their hooks point at the kit home. `kit versions` lists
 * what is kept, `kit use` moves which one is current, `kit prune` removes the ones past the rollback window,
 * `kit update` installs a channel's newest release by its tag, `kit uninstall` removes the install, its hook lines first.
 */

const LATEST = 'latest';

export type KitRuntime = Pick<CliRuntime, 'kitTree' | 'installMark' | 'launcherFiles' | 'env' | 'userHome' | 'out'> & FileLockRuntime;

function kitHomeOf(runtime: KitRuntime): string {
  return resolveKitHome(runtime.env, runtime.userHome);
}

/** Writes one line of a kit command to the restore log. */
type KitLog = (line: string) => Promise<void>;

/**
 * The restore log's writer for `command`: each line `<time> <command>: <line>`, beside a session start's own `kit:`
 * lines, so the log names who moved current or wrote the launcher, a person's command or a session start (#3399: a
 * `kit use` with no line read as a start's pin). A line that cannot be written is told on stderr, never failed: the
 * change it names did happen.
 */
function kitLogOf(runtime: Pick<CliRuntime, 'files' | 'clock' | 'out'>, kitHome: string, command: string): KitLog {
  const path = restoreLogPath(kitHome);
  return async (line) => {
    try {
      await runtime.files.append(path, `${new Date(runtime.clock.now()).toISOString()} ${command}: ${line}\n`);
    } catch (error) {
      runtime.out.stderr(`NOTE ${path} is not written: ${errorMessage(error)}`);
    }
  };
}

/**
 * The kit home's install lock as the person's command takes it: a short wait for a session start's copy, with the
 * install's read-only mark lifted while the command changes it. A mark that cannot be set again is told, not failed:
 * the change did happen, and the next locked change sets it.
 */
function commandLockOf(runtime: KitRuntime, kitHome: string): Mutex {
  return kitInstallMutex(fileLockOf(runtime, kitInstallLockPath(kitHome), KIT_COMMAND_LOCK), runtime.installMark, runtime.launcherFiles, kitHome, (error) => {
    runtime.out.stderr(`NOTE ${errorMessage(error)}; the next teamrig kit change sets it again`);
  });
}

/** How a record names where its version came from. */
function sourceText({ source }: Pick<KitCurrent, 'source'>): string {
  return source.kind === 'github-release' ? `github-release ${source.tag} ${source.commit}` : source.kind;
}

/**
 * `teamrig kit versions`: the versions kept in the kit home, newest first, the one in use marked `current`, with
 * `pinned` when `teamrig kit use` pinned it, and those a prune would remove marked `past the rollback window`.
 */
export async function kitVersions(args: ParsedArgs, runtime: KitRuntime): Promise<ExitCode> {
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
    const marks =
      version === current?.version ? [current.pinned ? 'current, pinned' : 'current', sourceText(current)] : prunable.has(version) ? ['past the rollback window'] : [];
    runtime.out.stdout(marks.length === 0 ? version : `${version}  ${marks.join('  ')}`);
  }
  if (current === undefined) {
    runtime.out.stdout('NOTE no version is current: the records naming it are missing or disagree; teamrig kit use --latest names the newest');
  }
  return EXIT.ok;
}

/** The version `kit use` names: one positional, or `--latest`, never both. */
function useTargetOf(args: ParsedArgs): KitUseTarget {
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
 * one and clears the pin. Then it writes the kit launcher of the version it moved to, as `kit install` does, so
 * `teamrig` on PATH runs that version, and has that version rewrite each hooks file whose lines run the launcher
 * (kit-use-hooks.ts, T7890). Without `--yes` it shows the move and writes nothing. Its write is a settings
 * writer's (src/core/settings-writers.ts): it names the code every host's guards run once their hooks point at the kit
 * home, so only the person runs it.
 */
export async function kitUse(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = useTargetOf(args);
  const ports = { files: runtime.files, kitHome: kitHomeOf(runtime) };
  const team = args.common.get('team');
  const log = kitLogOf(runtime, ports.kitHome, 'kit use');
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
    return hooksFollowed(runtime, { kitHome: ports.kitHome, version: plan.next.version, team, write: false }, log);
  }
  // The launcher on PATH is a copy of current's own: it moves in the same lock run as current, so `teamrig` never
  // keeps running the version `kit use` moved away from.
  const following = launcherFollowing(commandLockOf(runtime, ports.kitHome), runtime.files, ports.kitHome);
  const outcome = await useKitVersion({ ...ports, lock: following.lock }, target);
  if (outcome.kind === 'refused') {
    await log(`refused: ${outcome.why}`);
    throw new RefusedError(`teamrig kit use: ${outcome.why}`);
  }
  await log(`${outcome.previous ?? 'none'} -> ${outcome.version}: current, ${outcome.pinned ? 'pinned' : 'no pin'}`);
  const from = outcome.previous === undefined ? '' : ` (was ${outcome.previous})`;
  const pin = outcome.pinned ? `pinned: a session start of a newer plugin leaves it in use until teamrig kit use --${LATEST}` : 'no pin';
  runtime.out.stdout(`WROTE current ${outcome.version}${from}, ${pin}`);
  // The lock run that moved current synced the launcher; with no such run on record, the sync takes its own.
  const launcher = following.synced() ?? (await syncKitLauncher(runtime.files, ports.kitHome, commandLockOf(runtime, ports.kitHome)));
  const launched = await launcherReported(runtime, launcher, log);
  // After the launcher: `setup hooks` refuses to write a line the kit home cannot run yet.
  const followed = await hooksFollowed(runtime, { kitHome: ports.kitHome, version: outcome.version, team, write: true }, log);
  return launched === EXIT.ok ? followed : launched;
}

/** A count, then the names when there are any: `2: a, b`, or `0`. */
function countedList(names: readonly string[]): string {
  return names.length === 0 ? '0' : `${names.length}: ${names.join(', ')}`;
}

/**
 * `teamrig kit prune [--yes]`: removes the kept versions past the rollback window, never the one in use nor the newest
 * newer one, and what stopped installs left (`versions/<v>.partial`, `<v>.replaced`, temp files). Without `--yes` it
 * names them and removes nothing. A version a running process holds open stays for the next prune.
 */
export async function kitPrune(args: ParsedArgs, runtime: KitRuntime): Promise<ExitCode> {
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

export type KitInstallRuntime = KitRuntime & Pick<CliRuntime, 'self' | 'files' | 'platform' | 'restore' | 'privateFolder'>;

/** What the PATH lines end with: a terminal open already keeps the PATH it started with. */
export const NEW_TERMINAL_NOTE = 'NOTE open a new terminal: one open already keeps the PATH it started with';

/**
 * Puts `teamrig` on the user's PATH as a plugin's session start does (src/restore/cli-on-path.ts): the kit home's bin
 * shims, then that folder added to the user's PATH, every entry kept. It runs once `launcherWritten` wrote the kit
 * launcher the shims run, or as a preview of that, so the PATH never names a folder with no launcher in it. Without
 * `write` it names each step and takes none; failed when a step fails.
 */
async function cliPutOnPath(runtime: KitInstallRuntime, kitHome: string, write: boolean): Promise<ExitCode> {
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
    } catch (error) {
      runtime.out.stdout(`FAILED ${step.line}: ${error instanceof Error ? error.message : String(error)}`);
      return EXIT.failed;
    }
    runtime.out.stdout(step.line);
  }
  runtime.out.stdout(NEW_TERMINAL_NOTE);
  return EXIT.ok;
}

/** The release `command` records: `--tag`, which must name this client's own version, and its 40-hex `--commit`. */
export function releaseSourceOf(args: ParsedArgs, command: string): KitSource {
  const tag = requiredFlag(args.flags, 'tag');
  const commit = requiredFlag(args.flags, 'commit');
  if (tag !== `v${KIT_VERSION}`) {
    throw new UsageError(`teamrig ${command}: --tag ${tag} is not this teamrig's release tag v${KIT_VERSION}`);
  }
  if (!COMMIT.test(commit)) {
    throw new UsageError(`teamrig ${command}: --commit ${commit} is not a 40-character git commit`);
  }
  return { kind: 'github-release', tag, commit };
}

/**
 * `teamrig kit install --tag <tag> --commit <sha> [--yes]`: copies the running teamrig, a clone of the release branch,
 * into the kit home's `versions/` as the release `--tag` at `--commit` names, makes it current unless a pin or a newer
 * version holds `current`, and writes the kit launcher hook lines run (`<kit home>/bin/teamrig.mjs`). It is the install
 * a session start does for a host whose plugin runs teamrig, for a host with none; the teamrig install script runs it
 * before `teamrig setup hooks`. Before the copy it makes the kit home the user's alone (src/core/private-folder.ts), as
 * a session start does. Last it puts `teamrig` on the user's PATH as that session start does (cliPutOnPath).
 * Without `--yes` it shows the install and writes nothing. Its write is a settings writer's
 * (src/core/settings-writers.ts): it moves the code every host's guards run, so only the person runs it.
 */
export async function kitInstall(args: ParsedArgs, runtime: KitInstallRuntime): Promise<ExitCode> {
  noPositionals(args);
  return installKitRelease(runtime, releaseSourceOf(args, 'kit install'), args.switches.has(WRITE_SWITCH), 'kit install');
}

/**
 * Installs the running teamrig as the release `source` names, as `kit install` does (`command` names the command
 * that runs it in its refusals), or with `write` false shows that install and writes nothing.
 */
export async function installKitRelease(runtime: KitInstallRuntime, source: KitSource, write: boolean, command: string): Promise<ExitCode> {
  const kitHome = kitHomeOf(runtime);
  const clientRoot = clientRootOf(runtime.self.script);
  const release = `teamrig ${KIT_VERSION} (${sourceText({ source })})`;
  if (!write) {
    const current = await readKitCurrent(runtime.files, kitHome);
    runtime.out.stdout(
      `PREVIEW nothing written (add --${WRITE_SWITCH} to write): copy ${release} from ${clientRoot} to ${kitVersionFolder(kitHome, KIT_VERSION)}; ` +
        `current ${current?.version ?? 'no version'} -> ${KIT_VERSION} unless a pin or a newer version holds it; ` +
        `then write ${cliLauncherPath(kitHome)}, the kit launcher, from the copy current names once it matches its integrity list`,
    );
    return cliPutOnPath(runtime, kitHome, false);
  }
  // Before the copy writes into it, so a new kit home is never left open by the umask and an open one is tightened (T7239).
  const privacy = await runtime.privateFolder.ensure(kitHome);
  if (privacy.line !== undefined) {
    runtime.out.stdout(`${privacy.wrote ? 'WROTE' : 'NOTE'} ${privacy.line}`);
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
  const log = kitLogOf(runtime, kitHome, command);
  if (outcome.kind === 'skipped') {
    if (outcome.why === 'no-integrity-list') {
      throw new RefusedError(`teamrig ${command}: ${clientRoot} holds no integrity list, so it is no built release; nothing written`);
    }
    runtime.out.stdout(`UNCHANGED ${release} runs from the kit home already`);
  }
  const written = outcome.kind === 'skipped' ? await launcherWritten(runtime, kitHome, log) : await installLogged(command, outcome, release, runtime, kitHome, log);
  return written === EXIT.ok ? cliPutOnPath(runtime, kitHome, true) : written;
}

/** Logs what an install the person ran changed or refused, then reports it as installReported does. */
async function installLogged(command: string, outcome: KitInstallOutcome, release: string, runtime: KitRuntime, kitHome: string, log: KitLog): Promise<ExitCode> {
  const text = kitInstallOutcomeText(outcome);
  if (text !== undefined) await log(text);
  return installReported(command, outcome, release, runtime, kitHome, log);
}

/**
 * Prints what an install of `release` did, a damaged kept copy it copied again first, then writes the kit launcher of
 * the version current names: refused for a held lock or a release the install would not take, failed when no launcher
 * could be written.
 */
async function installReported(command: string, outcome: KitInstallOutcome, release: string, runtime: KitRuntime, kitHome: string, log: KitLog): Promise<ExitCode> {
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
  return launcherWritten(runtime, kitHome, log);
}

/**
 * Writes the kit launcher of the version current names under the install lock, saying whether it changed: refused
 * while another process holds the lock, failed when none could be written.
 */
async function launcherWritten(runtime: KitRuntime, kitHome: string, log: KitLog): Promise<ExitCode> {
  return launcherReported(runtime, await syncKitLauncher(runtime.files, kitHome, commandLockOf(runtime, kitHome)), log);
}

/**
 * Says what a launcher sync did, and logs a launcher written or not written (an unchanged one changed nothing to
 * log): refused when the lock was busy, failed when no launcher could be written.
 */
async function launcherReported(runtime: Pick<CliRuntime, 'out'>, launcher: KitLauncherSync, log: KitLog): Promise<ExitCode> {
  if (launcher.kind === 'busy') {
    await log(`the kit launcher is not written: ${KIT_LOCK_BUSY}`);
    throw new RefusedError(`teamrig kit: the kit launcher is not written: ${KIT_LOCK_BUSY}`);
  }
  if (launcher.kind === 'missing') {
    await log(`the kit launcher is not written: ${launcher.why}`);
    runtime.out.stdout(`NOTE the kit launcher is not written: ${launcher.why}`);
    return EXIT.failed;
  }
  if (launcher.kind === 'written') {
    await log(`wrote the kit launcher of teamrig ${launcher.version}`);
  }
  runtime.out.stdout(`${launcher.kind === 'written' ? 'WROTE' : 'UNCHANGED'} ${launcher.path}: the kit launcher of teamrig ${launcher.version}`);
  return EXIT.ok;
}

type KitUpdateRuntime = KitRuntime & Pick<CliRuntime, 'files' | 'platform' | 'probe' | 'self' | 'run' | 'pid' | 'releaseAttestations' | 'releaseVerifier'>;

/** The channel a command follows: `--channel`, else stable. */
function channelOf(args: ParsedArgs, command: string): KitChannel {
  const named = args.flags.get('channel') ?? 'stable';
  if (!isKitChannel(named)) {
    throw new UsageError(`teamrig ${command}: --channel ${named} is no channel; name ${Object.keys(KIT_CHANNELS).join(' or ')}`);
  }
  return named;
}

/** The switch that installs a release without its attestation check, which only the person types. */
const NO_ATTESTATION_SWITCH = 'no-attestation';

/**
 * A program by its absolute path from PATH, never a bare name Windows would look for in the current folder first;
 * undefined when PATH has none, or only one run through another program.
 */
async function programOf(runtime: KitUpdateRuntime, name: string): Promise<string | undefined> {
  const found = await findProgram({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, name);
  return found.kind === 'missing' || found.program.prefix.length > 0 ? undefined : found.program.command;
}

async function gitOf(runtime: KitUpdateRuntime): Promise<string> {
  const git = await programOf(runtime, 'git');
  if (git === undefined) {
    throw new RefusedError('teamrig kit update: no git program is on PATH; install git and run this again; nothing written');
  }
  return git;
}

/** What checks a release's attestation: the release host's attestations, read anonymously, and the Sigstore verifier. */
function attestationPortsOf(runtime: KitUpdateRuntime): NonNullable<KitUpdatePorts['attestation']> {
  return { attestations: runtime.releaseAttestations, verify: runtime.releaseVerifier };
}

/**
 * `teamrig kit update [--channel stable|preview] [--no-attestation] [--yes]`: the already-installed teamrig finds the
 * newest release tag at the head of the channel's branch, clones it by that tag into a folder of the kit home's
 * `install/`, checks the clone's HEAD is the tag's commit and that the release workflow attested its integrity list
 * under the tag's name (teamrig reads the attestation from the release host's API and verifies its Sigstore bundle
 * itself, so no gh program or sign-in is needed; `--no-attestation` skips that check, and the run then says what it skipped), and
 * installs it as `kit install` does: current moves to it unless a pin holds it, and the launcher is written. It
 * refuses a release older than current (only `kit use` moves down) and touches no hooks file. Without `--yes` it shows
 * the release and writes nothing; its write is a settings writer's, as `kit install`'s is.
 */
export async function kitUpdate(args: ParsedArgs, runtime: KitUpdateRuntime): Promise<ExitCode> {
  noPositionals(args);
  const channel = channelOf(args, 'kit update');
  const kitHome = kitHomeOf(runtime);
  const git = { git: await gitOf(runtime), run: runtime.run };
  const attestation = args.switches.has(NO_ATTESTATION_SWITCH) ? undefined : attestationPortsOf(runtime);
  const found = await findKitUpdate({ git, files: runtime.files, kitHome }, channel);
  switch (found.kind) {
    case 'failed':
      throw new RefusedError(`teamrig kit update: ${found.why}; nothing written`);
    case 'older':
      throw new RefusedError(
        `teamrig kit update: the ${channel} channel's ${found.release.tag} is older than current ${found.current}; an update never moves current down, teamrig kit use <version> does`,
      );
    case 'current':
      runtime.out.stdout(`UNCHANGED current ${found.current} is the ${channel} channel's newest release ${found.release.tag}`);
      return EXIT.ok;
    case 'newer':
      break;
  }
  const { release, current } = found;
  const text = `teamrig ${release.version} (${sourceText({ source: releaseSource(release) })})`;
  const skipped = `the attestation check skipped (--${NO_ATTESTATION_SWITCH}): nothing shows the release workflow built ${release.tag}, only that its tag names it`;
  if (!args.switches.has(WRITE_SWITCH)) {
    runtime.out.stdout(
      `PREVIEW nothing written (add --${WRITE_SWITCH} to write): clone ${text} of the ${channel} channel into ${kitVersionFolder(kitHome, release.version)}` +
        `${attestation === undefined ? '' : ', checking its attestation'}; current ${current ?? 'no version'} -> ${release.version} unless a pin holds it`,
    );
    if (attestation === undefined) runtime.out.stdout(`NOTE ${skipped}`);
    return EXIT.ok;
  }
  const applied = await applyKitUpdate(
    { git, attestation, files: runtime.files, tree: runtime.kitTree, kitHome, pid: runtime.pid, lock: commandLockOf(runtime, kitHome) },
    release,
  );
  const log = kitLogOf(runtime, kitHome, 'kit update');
  if (applied.kind === 'failed') {
    await log(`failed: ${applied.why}; nothing written`);
    throw new RefusedError(`teamrig kit update: ${applied.why}; nothing written`);
  }
  runtime.out.stdout(
    applied.sha256 === undefined ? `NOTE ${skipped}` : `VERIFIED ${release.tag}: the release workflow attested its integrity list, sha256 ${applied.sha256}`,
  );
  return installLogged('kit update', applied.outcome, text, runtime, kitHome, log);
}

const AUTO_UPDATE_USAGE = 'teamrig kit auto-update [on [--channel stable|preview] | off] [--yes]';

/** The choice `kit auto-update` names: `on` with its channel, `off`, or none for the status line. */
function autoUpdateChoiceOf(args: ParsedArgs): KitAutoUpdate | undefined {
  const [word, ...more] = args.positionals;
  const channelNamed = args.flags.has('channel');
  if (more.length > 0 || (word !== undefined && word !== 'on' && word !== 'off')) {
    throw new UsageError(`teamrig kit auto-update takes on or off: ${AUTO_UPDATE_USAGE}`);
  }
  if (word !== 'on' && channelNamed) {
    throw new UsageError(`teamrig kit auto-update: --channel goes with on: ${AUTO_UPDATE_USAGE}`);
  }
  if (word === undefined) {
    if (args.switches.has(WRITE_SWITCH)) throw new UsageError(`teamrig kit auto-update: --${WRITE_SWITCH} goes with on or off: ${AUTO_UPDATE_USAGE}`);
    return undefined;
  }
  return word === 'on' ? { kind: 'on', channel: channelOf(args, 'kit auto-update') } : { kind: 'off' };
}

/**
 * `teamrig kit auto-update [on [--channel stable|preview] | off] [--yes]`: the person's choice whether a session start
 * installs the channel's newest release by itself, verified as `kit update` verifies it (src/kit/kit-auto-update.ts).
 * Bare, it says the choice; `on` (stable unless `--channel` names preview) and `off` show the change without `--yes`
 * and write it with it. On for the stable channel by default (T7650); its write is a settings writer's, as `kit
 * update`'s is, since it lets a session start move the code every host's guards run.
 */
export async function kitAutoUpdate(args: ParsedArgs, runtime: KitRuntime): Promise<ExitCode> {
  const choice = autoUpdateChoiceOf(args);
  const kitHome = kitHomeOf(runtime);
  const held = await readKitAutoUpdate(runtime.files, kitHome);
  const chosen = await kitAutoUpdateChosen(runtime.files, kitHome);
  if (choice === undefined) {
    runtime.out.stdout(`auto-update ${kitAutoUpdateHeldText(held, chosen)}`);
    return EXIT.ok;
  }
  const wanted = kitAutoUpdateText(choice);
  if (chosen && sameKitAutoUpdate(held, choice)) {
    runtime.out.stdout(`UNCHANGED auto-update is ${wanted} already`);
    return EXIT.ok;
  }
  if (!args.switches.has(WRITE_SWITCH)) {
    runtime.out.stdout(`PREVIEW nothing written (add --${WRITE_SWITCH} to write): auto-update ${kitAutoUpdateHeldText(held, chosen)} -> ${wanted}`);
    return EXIT.ok;
  }
  return chooseKitAutoUpdate(runtime, choice);
}

/**
 * Writes the person's auto-update choice under the kit home's install lock and says what it did: the write half of
 * `kit auto-update on|off --yes`, which `teamrig install`'s inputs step reuses once the person answered its question.
 */
export async function chooseKitAutoUpdate(runtime: KitRuntime, choice: KitAutoUpdate): Promise<ExitCode> {
  const kitHome = kitHomeOf(runtime);
  const wanted = kitAutoUpdateText(choice);
  const outcome = await writeKitAutoUpdate({ files: runtime.files, kitHome, lock: commandLockOf(runtime, kitHome) }, choice);
  switch (outcome.kind) {
    case 'busy':
      throw new RefusedError(`teamrig kit auto-update: ${KIT_LOCK_BUSY}`);
    case 'unchanged':
      runtime.out.stdout(`UNCHANGED auto-update is ${wanted} already`);
      return EXIT.ok;
    case 'written':
      runtime.out.stdout(`WROTE auto-update ${wanted} (was ${kitAutoUpdateHeldText(outcome.previous, outcome.chosenBefore)})`);
      return EXIT.ok;
  }
}

type KitAutoInstallRuntime = KitUpdateRuntime & Pick<CliRuntime, 'clock'>;

async function autoInstallFailed(runtime: KitAutoInstallRuntime, log: KitLog, why: string): Promise<ExitCode> {
  await log(`failed: ${why}; nothing written`);
  runtime.out.stdout(`FAILED teamrig kit auto-install: ${why}; nothing written`);
  return EXIT.failed;
}

/**
 * `teamrig kit auto-install`: internal; what a session start runs hidden while `kit auto-update` is on, by default or
 * by the person's choice (src/cli/commands/kit-auto-install.ts). It installs the chosen channel's newest release as `kit update --yes` does,
 * always with the attestation check (never a skip), never moving current down nor past a
 * `kit use` pin. Off, it checks nothing. A release it installs is recorded for the next session start to tell the
 * person (src/kit/kit-auto-install.ts); an install or a failure is logged to the restore log. It is no settings
 * writer: the default or the person's own `kit auto-update on --yes` let it run, it installs only an attested release
 * of the channel, and a hook's child runs it.
 */
export async function kitAutoInstall(args: ParsedArgs, runtime: KitAutoInstallRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kitHome = kitHomeOf(runtime);
  const choice = await readKitAutoUpdate(runtime.files, kitHome);
  if (choice.kind !== 'on') {
    runtime.out.stdout(`UNCHANGED auto-update is ${kitAutoUpdateText(choice)}: nothing checked`);
    return EXIT.ok;
  }
  const { channel } = choice;
  // The restore log is where the person and the drift check read a session start's kit changes.
  const log = kitLogOf(runtime, kitHome, 'kit auto-install');
  const git = await programOf(runtime, 'git');
  if (git === undefined) return autoInstallFailed(runtime, log, 'no git program is on PATH');
  const ports = { git: { git, run: runtime.run }, attestation: attestationPortsOf(runtime), files: runtime.files, tree: runtime.kitTree, kitHome, pid: runtime.pid };
  const found = await findKitUpdate(ports, channel);
  switch (found.kind) {
    case 'failed':
      return autoInstallFailed(runtime, log, found.why);
    case 'older':
    case 'current':
      runtime.out.stdout(`UNCHANGED current ${found.current} is at or past the ${channel} channel's newest release ${found.release.tag}`);
      return EXIT.ok;
    case 'newer':
      break;
  }
  const { release } = found;
  const applied = await applyKitUpdate({ ...ports, lock: commandLockOf(runtime, kitHome) }, release);
  if (applied.kind === 'failed') return autoInstallFailed(runtime, log, applied.why);
  const { outcome } = applied;
  if (outcome.kind === 'installed') {
    await recordKitAutoInstalled(runtime.files, kitHome, outcome.previous === undefined ? { version: outcome.version } : { version: outcome.version, previous: outcome.previous });
    await log(`installed ${outcome.version}${outcome.previous === undefined ? '' : ` (was ${outcome.previous})`} from ${release.tag}, attested sha256 ${applied.sha256 ?? 'none'}`);
  }
  const text = `teamrig ${release.version} (${sourceText({ source: releaseSource(release) })})`;
  return installReported('kit auto-install', outcome, text, runtime, kitHome, log);
}

/** One host's hooks file as `kit uninstall` found it: the file with teamrig's lines out, undefined when it holds none. */
interface HooksRemoval {
  readonly host: string;
  readonly target: string;
  readonly file: JsonRecord | undefined;
  readonly removed: number;
}

/** Each existing hooks file whose host's lines run the kit launcher, read and planned before anything is written. */
async function hooksRemovals(runtime: CliRuntime, kitHome: string): Promise<readonly HooksRemoval[]> {
  const launcher = hookLauncher(kitHome);
  const removals: HooksRemoval[] = [];
  for (const { port, lines } of kitLauncherHooksOf(runtime)) {
    const target = port.file(runtime.userHome);
    const current = await readUserSettings(runtime, target);
    if (!current.exists) continue;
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
 * file is kept in the kit's backups folder first) and the secret deny lines the install record says `teamrig install`
 * added (src/cli/commands/uninstall-deny-lines.ts, only those), puts back each sandbox setting it changed in a host's
 * config file (src/cli/commands/uninstall-sandbox-lines.ts, only one still as install set it) and takes out the block
 * of hook lines it put into each git hook script (src/cli/commands/uninstall-git-hooks.ts, only a block as install
 * recorded it), then removes the launcher, its shims, the records naming the version
 * in use and every kept version, under the install lock, and last takes the bin folder a session start put on the
 * user's PATH (src/restore/cli-on-path.ts) back off it, only that entry. The teams, the backups and the install clone
 * stay. Without `--yes` it counts what would go and removes nothing; any hooks file it cannot edit refuses the run
 * before anything is written. Its write is a settings writer's (src/core/settings-writers.ts): it changes a host's
 * hooks, so only the person runs it.
 */
export async function kitUninstall(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kitHome = kitHomeOf(runtime);
  const removals = await hooksRemovals(runtime, kitHome);
  const deny = await denyRemovals(runtime, kitHome);
  const sandbox = await sandboxRestores(runtime, kitHome);
  const gitHooks = await hookRemovals(runtime, kitHome);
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
    deny.removals.forEach((removal) => runtime.out.stdout(denyRemovalPreview(removal, preview)));
    sandbox.forEach((restore) => sandboxRestorePreview(restore, preview).forEach((line) => runtime.out.stdout(line)));
    for (const removal of gitHooks) {
      const line = hookRemovalPreview(removal, preview);
      if (line !== undefined) runtime.out.stdout(line);
    }
    runtime.out.stdout(`${preview} ${kitHome}: versions ${countedList(parts.versions)}; files ${countedList(parts.files)}`);
    if (onPath) runtime.out.stdout(`${preview} ${bin} from the user's PATH (${userPath.where})`);
    runtime.out.stdout(stays);
    return EXIT.ok;
  }
  // The lines go first: a line left running a removed launcher would fail every hook call of its host.
  for (const removal of removals) {
    if (removal.file === undefined) continue;
    const target = { configPath: removal.target, backupsDir: join(kitHome, 'backups'), backupName: `${removal.host}-hooks` };
    const backup = await writeConfigWithBackup(runtime.files, target, removal.file, runtime.clock);
    runtime.out.stdout(`WROTE ${removal.target}: removed ${removal.removed}; the old file is at ${backup}`);
  }
  await removeDenyLines(runtime, kitHome, deny);
  // After the deny lines, which save the record they read at the start: this step reads it again.
  await restoreSandboxLines(runtime, kitHome, sandbox);
  // The git hook blocks go before the launcher too: a block left calling a removed teamrig would refuse every commit.
  const modesKept = await removeHookBlocks(runtime, kitHome, gitHooks);
  const outcome = await uninstallKit({ files: runtime.files, tree: runtime.kitTree, kitHome, lock: commandLockOf(runtime, kitHome) });
  if (outcome.kind === 'busy') {
    throw new RefusedError(`teamrig kit uninstall: ${KIT_LOCK_BUSY}; the hooks files above no longer run it: run this again to remove the kit home`);
  }
  runtime.out.stdout(`REMOVED ${countedList(outcome.removed)}`);
  // The PATH goes last: a terminal opened meanwhile finds a folder with no teamrig in it, never a half-removed one.
  const pathProblem = onPath ? await removedFromPath(userPath, bin) : undefined;
  if (onPath && pathProblem === undefined) runtime.out.stdout(`REMOVED ${bin} from the user's PATH (${userPath.where}); terminals open already keep their PATH`);
  runtime.out.stdout(stays);
  if (pathProblem !== undefined) {
    runtime.out.stdout(`NOTE the user's PATH (${userPath.where}) still names ${bin}: ${pathProblem}; run it again`);
  }
  if (outcome.failed.length > 0) {
    runtime.out.stdout(`NOTE left in place, a running process holds a file in it: ${outcome.failed.join(', ')}; run it again once that process ends`);
  }
  return outcome.failed.length > 0 || pathProblem !== undefined || !modesKept ? EXIT.failed : EXIT.ok;
}

/** Takes `folder` off the user's PATH: undefined once done, else what stopped it. */
async function removedFromPath(userPath: UserPath, folder: string): Promise<string | undefined> {
  try {
    await userPath.remove(folder);
    return undefined;
  } catch (error) {
    return errorMessage(error);
  }
}
