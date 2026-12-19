import { ANCESTOR_ROLES, type AncestorRole } from '../../config/roster.ts';
import { splitAddress } from '../../core/address.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { taskNumber, type Task } from '../../register/fold.ts';
import type { TaskElsewhere } from '../../register/tree.ts';
import { detachLines, planTeamDetach, type DetachChoices, type DetachPlan, type DetachTree, type DetachingTeam } from '../../setup/team-detach.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf, pairsOf } from '../inputs.ts';
import { configFileJson, configLockOf, leadOnly, openTeamKit, reloadTeamConfig, requireConfig, rosterOf, sessionIdOf, teamZone, type Kit } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { proveTeamAct, signedNote, type TeamActProof } from '../team-owner-proof.ts';
import { keptRulesAboveOf, readTeamRules } from '../team-rules.ts';
import { TreeTasks } from '../tree-tasks.ts';
import { loadTree, type KitTree, type TreeTeam } from '../tree.ts';

/**
 * `team detach <team> [--role <role>=<session>,...] [--yes]` (T5469, T5950 slice D): the lead's dry run of making a
 * team of its tree, its own or one below it, a root team of its own on this machine, planned as `team import` plans a
 * team whose parent stayed behind (src/setup/team-detach.ts). With `--yes` it writes the team's rules.md and config;
 * that write changes who approves the team's work, so it is the owner's step, refused where an agent runs it
 * (src/core/settings-writers.ts), and once an owner key is enrolled it writes only after that key signed it (T7436).
 * A team with teams below it is refused: v1 detaches one team, never a subtree.
 */

/** The name the config's copy before the detach is kept under in the team's backups. */
export const DETACH_BACKUP_NAME = 'config.detach';

function isAncestorRole(text: string): text is AncestorRole {
  return ANCESTOR_ROLES.some((role) => role === text);
}

/** The team's own sessions `--role` gives the roles a team above holds, by id; a role or session that is none refused. */
function rolesOf(text: string | undefined, team: TreeTeam): DetachChoices['roles'] {
  const roles: Partial<Record<AncestorRole, string>> = {};
  for (const [role, session] of pairsOf('role', text)) {
    if (!isAncestorRole(role)) {
      throw new UsageError(`--role ${role} is no role a team above holds: ${ANCESTOR_ROLES.join(', ')}`);
    }
    roles[role] = sessionIdOf(team.roster, session);
  }
  return roles;
}

/** The team the caller's lead may detach: its own, or one below it, loaded in the tree. */
function teamToDetach(kitTree: KitTree, own: string, team: string): TreeTeam {
  const found = kitTree.teams.get(team);
  if (found === undefined) {
    throw new RefusedError(`no team ${team} with a config that loads in this kit home`);
  }
  if (team !== own && !kitTree.tree.ancestorsOf(team).includes(own)) {
    throw new RefusedError(`team ${team} is neither team ${own} nor below it; its own lead or a lead above it detaches it`);
  }
  const children = kitTree.tree.childrenOf(team);
  if (children.length > 0) {
    throw new RefusedError(`team ${team} has teams below it (${children.join(', ')}); detach each of them first, or move the whole subtree with team export --subtree`);
  }
  return found;
}

/** Roles another team of the tree gives one of the team's sessions, which would point across the border once it leaves. */
function rolesHeldAcross(kitTree: KitTree, team: string): string[] {
  return [...kitTree.teams].flatMap(([other, { config }]) =>
    other === team
      ? []
      : Object.entries(config.roles).flatMap(([role, who]) => (who !== undefined && splitAddress(who)?.team === team ? [`team ${other}'s ${role} is ${who}`] : [])),
  );
}

/** The tasks of the tree's registers the detach reads: the team's own, the others' and the highest id issued. */
async function treeTasksOf(runtime: CliRuntime, kitTree: KitTree, team: string): Promise<Pick<DetachTree, 'tasks' | 'elsewhere' | 'highest'>> {
  const registers = await new TreeTasks(runtime, kitTree).registersFor(team);
  if (registers === undefined) {
    throw new RefusedError(`the teams above ${team} go round a loop; run: teamrig doctor`);
  }
  const elsewhere = new Map<string, TaskElsewhere>();
  for (const { team: holder, snapshot } of registers.filter((register) => register.team !== team)) {
    for (const task of snapshot.state.tasks.values()) {
      if (!elsewhere.has(task.id)) {
        elsewhere.set(task.id, { team: holder, task });
      }
    }
  }
  const own: ReadonlyMap<string, Task> = registers.find((register) => register.team === team)?.snapshot.state.tasks ?? new Map<string, Task>();
  const highest = Math.max(0, ...registers.map((register) => taskNumber(register.snapshot.state.nextId) - 1));
  return { tasks: own, elsewhere, highest };
}

/** The detaching team as it reads now: its config without a rush's overlay, the inherited week keys in it. */
async function detachingOf(runtime: CliRuntime, team: string, kit: Kit): Promise<DetachingTeam> {
  const config = requireConfig({ ...kit, load: await reloadTeamConfig(runtime, kit) }, runtime, 'write');
  const record = await configFileJson(runtime, kit.load.path);
  return { team, config, record, paths: kit.paths, roster: await rosterOf(runtime, kit, config) };
}

export async function teamDetach(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const name = onePositional(args, 'team');
  const ownKit = await openTeamKit(runtime);
  const ownConfig = requireConfig(ownKit, runtime, 'read');
  leadOnly(await rosterOf(runtime, ownKit, ownConfig), callerOf(args.flags, runtime.env), 'detaches a team');
  const kitTree = await loadTree(runtime);
  const found = teamToDetach(kitTree, ownKit.paths.team, name);
  const across = rolesHeldAcross(kitTree, name);
  if (across.length > 0) {
    throw new RefusedError(`team ${name}'s sessions hold roles of other teams; give them to sessions of those teams first: ${across.join('; ')}`);
  }
  const team = await detachingOf(runtime, name, found.kit);
  const rulesAbove = (await readTeamRules(runtime, found.kit, kitTree)).filter((rules) => rules.ancestor !== undefined);
  const tree: DetachTree = { rulesAbove, keptAbove: keptRulesAboveOf(found.kit, kitTree), ...(await treeTasksOf(runtime, kitTree, name)) };
  const day = teamZone(team.config, runtime).day(new Date(runtime.clock.now()));
  const choices: DetachChoices = { roles: rolesOf(args.flags.get('role'), found), day };
  const plan = planTeamDetach(team, tree, choices);
  if (!plan.ok) {
    throw new RefusedError(plan.problem);
  }
  const writes = args.switches.has(WRITE_SWITCH);
  if (!writes) {
    runtime.out.stdout('DRY RUN nothing is written');
  }
  detachLines(plan.value).forEach((line) => runtime.out.stdout(`DETACH ${line}`));
  if (writes) {
    // Signed outside the config lock, as the owner may take long; writeDetach refuses a file changed meanwhile.
    const proof = await proveTeamAct(runtime, found, { kit: ownKit, config: ownConfig }, teamDetachAct(name, choices.roles), name);
    await writeDetach(runtime, found.kit, team, plan.value, proof);
  }
  return EXIT.ok;
}

/** The words of `team detach` the owner's key signs: the team and each role given, by session id in role order, --yes left out. */
export function teamDetachAct(team: string, roles: DetachChoices['roles']): readonly string[] {
  const given = ANCESTOR_ROLES.flatMap((role) => {
    const session = roles[role];
    return session === undefined ? [] : [`${role}=${session}`];
  });
  return ['team', 'detach', team, ...(given.length === 0 ? [] : ['--role', given.join(',')])];
}

/** True when the config file holds just what the plan was made from. */
function sameRecord(a: JsonRecord, b: JsonRecord): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The team's rules.md with the rules of the teams above appended once, so a run again after one that stopped never adds them twice. */
export function withRulesAbove(text: string, append: string): string | undefined {
  if (append === '' || text.includes(append)) {
    return undefined;
  }
  return text === '' || text.endsWith('\n') ? `${text}${append}` : `${text}\n${append}`;
}

/**
 * Writes the detach under the team's config lock: the config is read again and must be the one planned from, the rules
 * of the teams above go into rules.md first and the config last, so a run that stops between them is run again whole.
 */
async function writeDetach(runtime: CliRuntime, kit: Kit, team: DetachingTeam, plan: DetachPlan, proof: TeamActProof): Promise<void> {
  await configLockOf(runtime, kit, team.config).run(async (writer) => {
    if (!sameRecord(await configFileJson(runtime, kit.load.path), team.record)) {
      throw new RefusedError(`${kit.load.path} changed since it was read; nothing was written, run the command again`);
    }
    const rules = withRulesAbove((await runtime.files.read(kit.paths.teamRules)) ?? '', plan.rulesAppend);
    if (rules !== undefined) {
      await runtime.files.write(kit.paths.teamRules, rules);
      runtime.out.stdout(`WROTE ${kit.paths.teamRules}: the rules of the teams above`);
    }
    const backup = await writer.write(plan.config, DETACH_BACKUP_NAME);
    runtime.out.stdout(`WROTE ${kit.load.path}: team ${team.team} is a root team${signedNote(proof)} (old copy: ${backup})`);
  });
  runtime.out.stdout(`NEXT restart team ${team.team}'s sessions, so each starts with its new roles and rules`);
}
