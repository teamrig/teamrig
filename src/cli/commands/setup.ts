import { resolve } from 'node:path';
import { isApprovalWord, isSandboxName, ownLaunchOf } from '../../config/launch.ts';
import { SHIPPED_CONFIG_FORMAT } from '../../config/migrate.ts';
import { isLaunchSandbox, type KitConfig, type LaunchRestriction } from '../../config/types.ts';
import { KIT_NAME, resolveKitHome, teamConfigFile } from '../../core/home.ts';
import { describeRequirement } from '../../requirements/requirements.ts';
import { applyIgnore, ignoreLines, ignoreStep, type IgnoreStep } from '../../setup/pointer-ignore.ts';
import { applySetupTask, setupTaskDryLines, setupTaskLines, setupTaskStep } from '../../setup/setup-task.ts';
import { tabStatusLine } from '../../setup/tab-status-note.ts';
import { applyTeamSetup, planTeamSetup, teamSpecOf, type FileStep, type SetupPlan, type TeamSpec } from '../../setup/team-create.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { autoModeInstallFindings } from '../automode-install-check.ts';
import { pointerTeam, resolveTeam } from '../../core/team.ts';
import { hostIdOf, hostNameIfKnown, identityOf, launcherIfTold, pathsIfKnown } from '../host.ts';
import { unpassedRestriction } from '../../open/session-start.ts';
import { openKit, requireConfig, teamFolders, teamProjectOf, type Kit } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { teamRegister } from '../team-register.ts';
import { loadTree } from '../tree.ts';
import { titleHoldOf } from './hook-tab-status.ts';

/** The session that leads a team created without `--lead`. */
export const DEFAULT_LEAD = 'lead';

/** The project a command sets up: `--project`, else the folder the host says the session started in, else the current folder. */
export async function projectOf(runtime: CliRuntime, flag: string | undefined): Promise<string> {
  const given = flag ?? identityOf(runtime).projectDir;
  const project = resolve(runtime.cwd, given === undefined || given === '' ? '.' : given);
  if ((await runtime.probe.kind(project)) !== 'folder') {
    throw new RefusedError(`the project folder ${project} does not exist`);
  }
  return project;
}

/**
 * The folder a team's session works in: `--project`, else its own `launch.<id>.project`, else the team's
 * ({@link teamProjectOf}), else as {@link projectOf}.
 */
export function sessionProjectOf(runtime: CliRuntime, config: KitConfig, id: string, flag: string | undefined, from: string): Promise<string> {
  return projectOf(runtime, flag ?? ownLaunchOf(config, id).project ?? teamProjectOf(config, from));
}

/** {@link sessionProjectOf} for each session a pass over the team reads. */
export function sessionFoldersOf(runtime: CliRuntime, config: KitConfig, flag: string | undefined, from: string): (id: string) => Promise<string> {
  return (id) => sessionProjectOf(runtime, config, id, flag, from);
}

/** The team a project's Claude Code setup is read or backed up for, with its config. */
export interface SetupTeam {
  readonly name: string;
  readonly kit: Kit;
  readonly config: KitConfig;
  /** The pointer file or `$TEAMRIG_TEAM` the team was found by. */
  readonly from: string;
}

/**
 * The team of the project a setup command is asked about, by its pointer alone: the caller's `$TEAMRIG_TEAM` names
 * the caller's team, not that project's. Without --project, the caller's team. Undefined before one exists.
 */
export async function setupTeamOf(runtime: CliRuntime, asked: string | undefined): Promise<SetupTeam | undefined> {
  const found = asked === undefined ? await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd])) : await pointerTeam(runtime.files, [asked]);
  switch (found.kind) {
    case 'none':
      return undefined;
    case 'broken':
      throw new RefusedError(`${found.from} ${found.problem}`);
    case 'team': {
      const kit = await openKit(runtime, found.team);
      return { name: found.team, kit, config: requireConfig(kit, runtime, 'read'), from: found.from };
    }
  }
}

/** One line per file: what the run wrote, or would write, and what it left as it was. */
function stepLines(step: FileStep, dryRun: boolean): string[] {
  if (step.kind === 'keep') {
    return [`UNCHANGED ${step.path}: ${step.why}`];
  }
  return dryRun ? [`WOULD CREATE ${step.path}:`, ...step.text.trimEnd().split('\n')] : [`CREATED ${step.path}`];
}

/** What to do next: a root team's lead adds its first tasks; a sub-team's lead gets its first task from its parent's lead, then opens its own sessions. */
function nextLine(team: string, lead: string, parent: string | undefined): string {
  if (parent === undefined) {
    return `Next: ${KIT_NAME} add --session ${lead} --owner <id> --priority p<n> --title "<first task>" --description "<what and why>" for each session, then ${KIT_NAME} open <id> for each.`;
  }
  return `Next: ${parent}'s lead runs ${KIT_NAME} add --team ${team} --priority p<n> --title "<first task>" --description "<what and why>", then ${KIT_NAME} open ${team}/${lead}: ${team}'s lead hands its sessions their parts and opens them.`;
}

function summaryLines(plan: SetupPlan, ignore: IgnoreStep, tabStatus: string, setupTask: readonly string[], autoMode: readonly string[], dryRun: boolean): string[] {
  const { team, lead, sessions, parent } = plan.spec;
  const workers = sessions.filter((id) => id !== lead);
  const lines = [...stepLines(plan.config, dryRun), ...stepLines(plan.pointer, dryRun), ...ignoreLines(ignore, dryRun), tabStatus, ...setupTask];
  if (dryRun) {
    return ['DRY RUN nothing is written', ...lines];
  }
  const under = parent === undefined ? '' : `, under team ${parent}`;
  return [...lines, `Team ${team}${under}: lead ${lead}, sessions ${workers.join(', ')}.`, ...autoMode, nextLine(team, lead, parent)];
}

/**
 * The new team's auto mode step (T6902): its lines and teamrig's allow rules reach the AI CLI's settings only through
 * `automode install`, which changes the person's permission settings and so is never run here; until it is, a
 * session's teamrig commands stop at a prompt or auto mode's classifier, so team create names the line to type. None
 * on a dry run, or once the machine holds them.
 */
async function autoModeStepOf(runtime: CliRuntime, team: string, project: string, dryRun: boolean): Promise<string[]> {
  if (dryRun) {
    return [];
  }
  const kit = await openKit(runtime, team);
  return autoModeInstallFindings(runtime, kit.paths, requireConfig(kit, runtime, 'read'), project);
}

/**
 * A root team's setup task, the lead's first (setup-task.ts): added and started on a team with no tasks yet, kept on
 * a repeat. A sub-team's lead gets its first task from its parent's lead instead. A dry run only reads.
 */
async function setupTaskOf(runtime: CliRuntime, spec: TeamSpec, dryRun: boolean): Promise<string[]> {
  if (spec.parent !== undefined) {
    return [];
  }
  const kit = await openKit(runtime, spec.team);
  if (dryRun && kit.load.status === 'missing') {
    return setupTaskDryLines({ kind: 'add' }, spec.lead);
  }
  const config = requireConfig(kit, runtime, 'read');
  const register = teamRegister(runtime, kit.paths, config);
  const step = setupTaskStep(await register.snapshot(), spec.lead);
  if (dryRun || step.kind !== 'add') {
    return setupTaskDryLines(step, spec.lead);
  }
  requireConfig(kit, runtime, 'write');
  const outcome = await applySetupTask(register, spec.lead, config.register.ownerSource);
  if (!outcome.ok) {
    throw new RefusedError(`team ${spec.team} is set up, but its setup task was not written (${outcome.problem}); run the command again`);
  }
  return setupTaskLines(outcome.value, spec.lead);
}

/** The words `--network` takes, and whether each lets a session's commands reach the network. */
const NETWORK_WORDS: Readonly<Record<string, boolean>> = { on: true, off: false };

/** `--network on|off` as `open.restriction.network`; undefined when it is left out. */
function networkFlagOf(args: ParsedArgs): boolean | undefined {
  const word = args.flags.get('network');
  if (word === undefined) {
    return undefined;
  }
  // By its own keys only, so a word such as `constructor` never reads the object's prototype.
  const network = Object.entries(NETWORK_WORDS).find(([key]) => key === word)?.[1];
  if (network === undefined) {
    throw new UsageError(`--network "${word}": expected on or off`);
  }
  return network;
}

/**
 * The new team's `open.restriction` from `--sandbox`, `--approval` and `--network`, each checked as the config checks
 * it, and refused when the host this run works in, where the team runs, cannot pass it: its first start would be refused.
 */
function restrictionFlagsOf(args: ParsedArgs, runtime: CliRuntime): LaunchRestriction {
  const sandbox = args.flags.get('sandbox');
  const approval = args.flags.get('approval');
  const network = networkFlagOf(args);
  const sandboxProblem = sandbox === undefined ? undefined : isSandboxName(sandbox);
  if (sandboxProblem !== undefined) {
    throw new UsageError(`--sandbox "${sandbox ?? ''}": ${sandboxProblem}`);
  }
  const approvalProblem = approval === undefined ? undefined : isApprovalWord(approval);
  if (approvalProblem !== undefined) {
    throw new UsageError(`--approval "${approval ?? ''}": ${approvalProblem}`);
  }
  const restriction: LaunchRestriction = {
    ...(isLaunchSandbox(sandbox) ? { sandbox } : {}),
    ...(approval === undefined ? {} : { approval }),
    ...(network === undefined ? {} : { network }),
  };
  const unpassed = unpassedRestriction(restriction, launcherIfTold(runtime)?.restrictions);
  if (unpassed.length > 0) {
    throw new RefusedError(`this AI CLI cannot start a session under ${unpassed.join(' and ')}, so the team's sessions could not open; leave the flag out to keep the AI CLI's own config`);
  }
  return restriction;
}

/**
 * `team create <team> --sessions a,b [--lead <id>] [--parent <team>] [--project <dir>] [--sandbox <kind>]
 * [--approval <word>] [--network on|off] [--dry-run]`: writes the team's config in the kit home, tab status on, its
 * `open.restriction` holding `--sandbox`, `--approval` and `--network` when given, and the project's pointer to it, kept out of git
 * in this clone (pointer-ignore.ts) whether it is new or was already there, and gives a root team's lead its
 * first task, setting the team up, in progress (setup-task.ts). It says whether the team's tabs
 * will show their status circle, and what the user does if not (tab-status-note.ts). It refuses a different
 * team of the same id, a place in a tree its limits forbid, a session name another team uses, and a
 * project tied to a team outside the new team's tree; a repeat with the same team writes nothing but a missing exclude line. It
 * first says what teamrig lacks on this machine (a `WARN` line each), so a refusal still shows it.
 */
export async function teamCreate(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = onePositional(args, 'team');
  const spec = teamSpecOf(team, requiredFlag(args.flags, 'sessions'), args.flags.get('lead') ?? DEFAULT_LEAD, args.flags.get('parent'));
  if (!spec.ok) {
    throw new UsageError(spec.problem);
  }
  const restriction = restrictionFlagsOf(args, runtime);
  (await runtime.requirements.problems()).forEach((problem) => runtime.out.stdout(`WARN ${describeRequirement(problem, { command: KIT_NAME, host: hostNameIfKnown(runtime) })}`));
  const project = await projectOf(runtime, args.flags.get('project'));
  const configPath = teamConfigFile(resolveKitHome(runtime.env, runtime.userHome), team);
  const format = runtime.configFormat ?? SHIPPED_CONFIG_FORMAT;
  const { tree } = await loadTree(runtime);
  // The team runs where it was created: its sessions open, and its files install, on the host this run works in.
  const planned = await planTeamSetup(runtime.files, runtime.userHome, format, spec.value, [hostIdOf(runtime)], restriction, configPath, project, tree);
  if (!planned.ok) {
    throw new RefusedError(planned.problem);
  }
  // A caller that must know this run made the team (the sandbox writer binds a tab to its lead) asks for --new; the
  // config's create is exclusive (applyTeamSetup), so one that appears after this check still fails the run.
  if (args.switches.has('new') && planned.value.config.kind === 'keep') {
    throw new RefusedError(`team ${team} already exists at ${configPath}; --new creates a team only where none is`);
  }
  const ignore = ignoreStep(runtime.pointerGit, planned.value.pointer.path);
  const dryRun = args.switches.has('dry-run');
  const done = dryRun ? planned : await applyTeamSetup(runtime.files, planned.value);
  if (!done.ok) {
    throw new RefusedError(done.problem);
  }
  if (!dryRun) {
    await applyIgnore(runtime.files, ignore);
  }
  const tabStatus = tabStatusLine({
    team,
    configOn: done.value.tabStatus,
    configPath,
    title: titleHoldOf(runtime),
    // Creating a team needs no file of the host, so a host whose folders are not known still gets its team: the note then names no file.
    settingsPath: pathsIfKnown(runtime)?.userSettings(runtime.userHome),
  });
  const setupTask = await setupTaskOf(runtime, spec.value, dryRun);
  const autoMode = await autoModeStepOf(runtime, team, project, dryRun);
  summaryLines(done.value, ignore, tabStatus, setupTask, autoMode, dryRun).forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}
