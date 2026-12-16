import { join } from 'node:path';
import { KIT_NAME } from '../../core/home.ts';
import { readManifest, type BackupManifest } from '../../setup/backup-manifest.ts';
import { SETUP_KINDS, teamSkillsOf } from '../../setup/backup-places.ts';
import { applyRestore, locationsOf, planRestore, type RestoreOutcome, type RestorePlan } from '../../setup/backup-restore.ts';
import { backupSetup, listBackups, setupBackupsDir, STAMP, type BackupResult, type ListedBackup, type SetupPorts } from '../../setup/backup.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { runSetupHost, setupHostOf } from '../setup-host.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { projectOf, setupTeamOf } from './setup.ts';

/**
 * `setup backup [--project <dir>]` copies the person's setup of the AI CLI this run works in byte for byte (each place
 * its paths name: instruction files, settings, rules, skills, parked skills, agent types, its other setup places such
 * as commands, the project's memory, and the project's team's own skills folder with the parked skills beside it when
 * `paths.skills` moves it) into
 * `<the person's state folder>/teamrig/setup-backups/<UTC second>/` with a manifest of each file's SHA-256, outside the
 * kit home every session reads. `setup restore [<stamp>] [--yes] [--remove-new]` lists the backups, previews one, and
 * with --yes backs the setup up first and then puts the backup's files back. Neither ever prints a file's text.
 */

function portsOf(runtime: CliRuntime): SetupPorts {
  return { files: runtime.files, probe: runtime.probe, bytes: runtime.fileBytes };
}

function rootOf(runtime: CliRuntime): string {
  return setupBackupsDir(runtime.env, runtime.userHome, runtime.platform);
}

function backedUpLines(result: BackupResult): string[] {
  const bytes = result.manifest.files.reduce((sum, entry) => sum + entry.bytes, 0);
  const whys = [...new Set(result.manifest.skipped.map((folder) => folder.why))];
  // A setup with no team skills folder of its own keeps none, so its line would only say so.
  const kinds = SETUP_KINDS.filter((kind) => kind !== 'team-skills' || result.manifest.teamSkills !== undefined);
  return [
    `BACKED UP ${result.manifest.files.length} file(s), ${bytes} bytes to ${result.dir}`,
    ...kinds.map((kind) => `  ${kind}: ${result.counts.get(kind) ?? 0} file(s)`),
    ...(whys.length === 0 ? [] : [`  skipped ${result.manifest.skipped.length} folder(s): ${whys.join(', ')}; the manifest lists them`]),
  ];
}

export async function backup(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const flag = args.flags.get('project');
  const project = await projectOf(runtime, flag);
  // The team setup scan reads for the same --project, so the backup keeps the skills folder a slimming edits.
  const team = await setupTeamOf(runtime, flag === undefined ? undefined : project);
  const run = runSetupHost(runtime);
  const at = { host: run.id, hostHome: run.hostHome, project, teamSkills: teamSkillsOf(team?.kit.paths.skills, run.host.paths.skills(runtime.userHome)) };
  const result = await backupSetup(portsOf(runtime), run.host, at, rootOf(runtime), runtime.clock.now());
  backedUpLines(result).forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}

function listedLine(listed: ListedBackup): string {
  switch (listed.read.kind) {
    case 'read':
      return `  ${listed.stamp}  ${listed.read.manifest.files.length} file(s)  ${listed.read.manifest.project}`;
    case 'missing':
      return `  ${listed.stamp}  no manifest: the backup did not finish`;
    case 'unreadable':
      return `  ${listed.stamp}  unreadable manifest`;
    case 'host':
      return `  ${listed.stamp}  of ${listed.read.host}: ${listed.read.why}`;
  }
}

function listLines(root: string, listed: readonly ListedBackup[]): string[] {
  if (listed.length === 0) {
    return [`NONE no setup backup in ${root} yet; ${KIT_NAME} setup backup makes one`];
  }
  return [`BACKUPS ${listed.length} in ${root}`, ...listed.map(listedLine)];
}

/** The files a restore writes, in the manifest's order. */
function plannedLines(plan: RestorePlan): string[] {
  return plan.files.flatMap(({ entry, action }) => {
    if (action === 'restore') {
      return [`  RESTORE ${entry.source}: changed since the backup`];
    }
    return action === 'recreate' ? [`  RECREATE ${entry.source}: deleted since the backup`] : [];
  });
}

function damagedLines(plan: RestorePlan): string[] {
  return plan.files.filter((file) => file.action === 'damaged').map((file) => `  DAMAGED ${file.entry.source}: its copy in the backup does not match the manifest; not written`);
}

function newLines(plan: RestorePlan, removeNew: boolean): string[] {
  const fate = removeNew ? '--remove-new removes it' : 'kept (--remove-new removes it)';
  return plan.added.map((path) => `  NEW ${path}: not in the backup; ${fate}`);
}

function unchangedOf(plan: RestorePlan): number {
  return plan.files.filter((file) => file.action === 'unchanged').length;
}

/** The preview: each file a restore writes, damages and new files, and UNCHANGED as one count line, as a setup holds hundreds of files. */
function planLines(plan: RestorePlan, removeNew: boolean): string[] {
  const unchanged = unchangedOf(plan);
  return [...plannedLines(plan), ...damagedLines(plan), ...newLines(plan, removeNew), ...(unchanged === 0 ? [] : [`  UNCHANGED ${unchanged} file(s)`])];
}

const DONE: Readonly<Record<RestoreOutcome['step'], string>> = { restore: 'RESTORED', recreate: 'RECREATED', remove: 'REMOVED' };

function outcomeLine(outcome: RestoreOutcome): string {
  return outcome.failed === undefined ? `  ${DONE[outcome.step]} ${outcome.path}` : `  FAILED ${outcome.path}: ${outcome.failed}`;
}

function aboutLine(stamp: string, manifest: BackupManifest): string {
  return `setup backup ${stamp} (${manifest.files.length} file(s), made ${manifest.createdAt}) of ${manifest.project}`;
}

export async function restore(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const [stamp, extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"`);
  }
  const yes = args.switches.has('yes');
  const removeNew = args.switches.has('remove-new');
  const root = rootOf(runtime);
  const ports = portsOf(runtime);
  if (stamp === undefined) {
    if (yes || removeNew) {
      throw new UsageError('setup restore needs a backup stamp before --yes or --remove-new; setup restore lists them');
    }
    listLines(root, await listBackups(ports, root, setupHostOf(runtime))).forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
  }
  if (!STAMP.test(stamp)) {
    throw new UsageError(`"${stamp}" is not a backup stamp such as 20261025T120000Z; setup restore lists them`);
  }
  const dir = join(root, stamp);
  const read = await readManifest(runtime.files, dir, setupHostOf(runtime));
  if (read.kind === 'missing') {
    throw new Error(`no setup backup ${stamp} in ${root}; setup restore lists them`);
  }
  if (read.kind === 'unreadable') {
    throw new Error(`the manifest of setup backup ${stamp} is not one this ${KIT_NAME} wrote; nothing written`);
  }
  if (read.kind === 'host') {
    throw new RefusedError(`setup backup ${stamp} is of ${read.host}, whose folders this run cannot name: ${read.why}; nothing written`);
  }
  const { manifest, host } = read;
  const plan = await planRestore(ports, host, dir, manifest);
  const damaged = plan.files.some((file) => file.action === 'damaged');
  const writes = plan.files.filter((file) => file.action === 'restore' || file.action === 'recreate').length + (removeNew ? plan.added.length : 0);
  if (writes === 0) {
    const settled = !damaged && plan.added.length === 0;
    runtime.out.stdout(settled ? `UNCHANGED the setup matches setup backup ${stamp}: ${manifest.files.length} file(s)` : `UNCHANGED nothing to write from ${aboutLine(stamp, manifest)}`);
    (settled ? [] : planLines(plan, removeNew)).forEach((line) => runtime.out.stdout(line));
    return damaged ? EXIT.failed : EXIT.ok;
  }
  if (!yes) {
    runtime.out.stdout(`PREVIEW nothing written (add --yes to write): ${aboutLine(stamp, manifest)}`);
    planLines(plan, removeNew).forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
  }
  const before = await backupSetup(ports, host, locationsOf(manifest), root, runtime.clock.now());
  backedUpLines(before).forEach((line) => runtime.out.stdout(line));
  const outcomes = await applyRestore(ports, dir, plan, removeNew);
  const done = outcomes.filter((outcome) => outcome.failed === undefined);
  runtime.out.stdout(`WROTE ${done.length} of ${outcomes.length} file(s) from setup backup ${stamp}; ${unchangedOf(plan)} unchanged`);
  [...outcomes.map(outcomeLine), ...damagedLines(plan), ...(removeNew ? [] : newLines(plan, false))].forEach((line) => runtime.out.stdout(line));
  const recreated = done.some((outcome) => outcome.step === 'recreate');
  runtime.out.stdout(`UNDO ${KIT_NAME} setup restore ${before.stamp} --yes${recreated ? ' --remove-new' : ''}`);
  return damaged || done.length < outcomes.length ? EXIT.failed : EXIT.ok;
}
