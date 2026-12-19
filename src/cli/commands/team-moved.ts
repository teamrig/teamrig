import { MACHINE_NAME_PATTERN, MACHINE_NAME_RULE } from '../../core/ids.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { withMoved, withoutMoved } from '../../setup/team-moved.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { configFileJson, configLockOf, leadOnly, openTeamKit, requireConfig, rosterOf, teamZone, type Kit } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { proveTeamAct, signedNote, type ProvingTeam } from '../team-owner-proof.ts';
import { loadTree, type TreeTeam } from '../tree.ts';

/**
 * `team moved <team> --to <machine> [--yes]` and `team unmove <team> [--yes]` (T6037, T5476 design, close the old
 * side): once a team is imported on another machine, the owner freezes the copy left here, so its writes are refused
 * (src/cli/moved-guard.ts) while its files stay for a rollback, and thaws it again. Each is the lead's dry run of its own
 * team or one below it; with `--yes`, the owner's alone (src/core/settings-writers.ts), it writes the team's config,
 * once an owner key is enrolled only after that key signed it (T7436): which copy takes writes is which register
 * answers the team's approvals.
 */

/** The names the config's copy before each write is kept under in the team's backups. */
export const MOVED_BACKUP_NAME = 'config.moved';
export const UNMOVE_BACKUP_NAME = 'config.unmove';

/** The team a lead marks, and the caller's own team it runs from. */
interface Marked {
  readonly name: string;
  readonly found: TreeTeam;
  readonly caller: ProvingTeam;
}

/** The team the caller's lead marks: its own, or one below it with no team below, loaded in the tree. */
async function teamToMark(args: ParsedArgs, runtime: CliRuntime, what: string): Promise<Marked> {
  const name = onePositional(args, 'team');
  const ownKit = await openTeamKit(runtime);
  const ownConfig = requireConfig(ownKit, runtime, 'read');
  leadOnly(await rosterOf(runtime, ownKit, ownConfig), callerOf(args.flags, runtime.env), what);
  const kitTree = await loadTree(runtime);
  const found = kitTree.teams.get(name);
  if (found === undefined) {
    throw new RefusedError(`no team ${name} with a config that loads in this kit home`);
  }
  const own = ownKit.paths.team;
  if (name !== own && !kitTree.tree.ancestorsOf(name).includes(own)) {
    throw new RefusedError(`team ${name} is neither team ${own} nor below it; its own lead or a lead above it ${what}`);
  }
  const children = kitTree.tree.childrenOf(name);
  if (children.length > 0) {
    throw new RefusedError(`team ${name} has teams below it (${children.join(', ')}); mark each of them first, so no team below a frozen one still works`);
  }
  return { name, found, caller: { kit: ownKit, config: ownConfig } };
}

/** The words of `team moved` the owner's key signs: the team and the machine, --yes left out. */
export function teamMovedAct(team: string, to: string): readonly string[] {
  return ['team', 'moved', team, '--to', to];
}

/** The words of `team unmove` the owner's key signs: the team, --yes left out. */
export function teamUnmoveAct(team: string): readonly string[] {
  return ['team', 'unmove', team];
}

/** Writes `next` as the team's config under its lock, once the file still holds the record it was made from. */
async function writeConfig(runtime: CliRuntime, kit: Kit, read: JsonRecord, next: JsonRecord, backupName: string, found: TreeTeam): Promise<string> {
  return await configLockOf(runtime, kit, found.config).run(async (writer) => {
    if (JSON.stringify(await configFileJson(runtime, kit.load.path)) !== JSON.stringify(read)) {
      throw new RefusedError(`${kit.load.path} changed since it was read; nothing was written, run the command again`);
    }
    return await writer.write(next, backupName);
  });
}

export async function teamMoved(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const to = args.flags.get('to');
  if (to === undefined) {
    throw new UsageError('--to <machine> names the machine the team moved to');
  }
  if (!MACHINE_NAME_PATTERN.test(to)) {
    throw new UsageError(`--to ${to} is no machine name: ${MACHINE_NAME_RULE}`);
  }
  const { name, found, caller } = await teamToMark(args, runtime, 'marks a team moved');
  const now = new Date(runtime.clock.now());
  const moved = { to, at: now.toISOString() };
  const before = found.config.team?.moved;
  const zone = teamZone(found.config, runtime);
  const writes = args.switches.has(WRITE_SWITCH);
  if (!writes) {
    runtime.out.stdout('DRY RUN nothing is written');
  }
  if (before !== undefined) {
    runtime.out.stdout(`MOVED team ${name} was marked moved to ${before.to} on ${zone.minute(new Date(before.at))}; the mark now names ${to}`);
  }
  runtime.out.stdout(`MOVED team ${name} is frozen here, moved to ${to}: its writes are refused, its files stay for a rollback`);
  if (!writes) {
    return EXIT.ok;
  }
  const record = await configFileJson(runtime, found.kit.load.path);
  // Signed outside the config lock, as the owner may take long; writeConfig refuses a file changed meanwhile.
  const proof = await proveTeamAct(runtime, found, caller, teamMovedAct(name, to), name);
  const backup = await writeConfig(runtime, found.kit, record, withMoved(record, name, moved), MOVED_BACKUP_NAME, found);
  runtime.out.stdout(`WROTE ${found.kit.load.path}: team ${name} moved to ${to} on ${zone.minute(now)}${signedNote(proof)} (old copy: ${backup})`);
  runtime.out.stdout(`NEXT close team ${name}'s sessions here and work it on ${to}; teamrig team unmove ${name} --yes thaws it`);
  return EXIT.ok;
}

export async function teamUnmove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const { name, found, caller } = await teamToMark(args, runtime, 'thaws a moved team');
  const moved = found.config.team?.moved;
  if (moved === undefined) {
    throw new RefusedError(`team ${name} is not marked moved; there is nothing to thaw`);
  }
  const writes = args.switches.has(WRITE_SWITCH);
  if (!writes) {
    runtime.out.stdout('DRY RUN nothing is written');
  }
  const zone = teamZone(found.config, runtime);
  runtime.out.stdout(`UNMOVE team ${name}, moved to ${moved.to} on ${zone.minute(new Date(moved.at))}, takes writes here again`);
  if (!writes) {
    return EXIT.ok;
  }
  const record = await configFileJson(runtime, found.kit.load.path);
  const next = withoutMoved(record);
  if (next === undefined) {
    throw new RefusedError(`${found.kit.load.path} holds no team.moved; nothing was written`);
  }
  const proof = await proveTeamAct(runtime, found, caller, teamUnmoveAct(name), name);
  const backup = await writeConfig(runtime, found.kit, record, next, UNMOVE_BACKUP_NAME, found);
  runtime.out.stdout(`WROTE ${found.kit.load.path}: team ${name} is no longer marked moved${signedNote(proof)} (old copy: ${backup})`);
  runtime.out.stdout(`NEXT if team ${name} was imported on ${moved.to}, remove that import there, so only one copy works`);
  return EXIT.ok;
}
