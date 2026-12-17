import { ID_PATTERN } from '../core/ids.ts';
import { KIT_NAME } from '../core/home.ts';
import { foundTeamOf, lookForTeam, openKit, type Kit } from './kit.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { teamsFolderOf } from './tree.ts';

/**
 * The team of a command that changes the person's own machine-wide settings for one team (such as
 * `automode install`), so it is often run from a folder no team points at (T7256): `--team`, naming any team with a
 * config in this kit home; else the team this folder or `$TEAMRIG_TEAM` names; else the kit home's only team, said
 * in a NOTE line. With several teams there and none named, it refuses with their names and the line to run again;
 * with none, the usual refusal says how to create one.
 */
export async function machineTeamKit(runtime: CliRuntime, asked: string | undefined, rerun: string): Promise<Kit> {
  if (asked !== undefined) {
    const kit = ID_PATTERN.test(asked) ? await openKit(runtime, asked) : undefined;
    if (kit === undefined || kit.load.status === 'missing') {
      throw new RefusedError(`no team ${asked} with a config in this kit home${teamsText(await kitHomeTeams(runtime))}`);
    }
    return kit;
  }
  const found = await lookForTeam(runtime);
  if (found.kind !== 'none') {
    return openKit(runtime, foundTeamOf(found).team);
  }
  const teams = await kitHomeTeams(runtime);
  const only = teams.length === 1 ? teams[0] : undefined;
  if (only !== undefined) {
    runtime.out.stdout(`NOTE no team found from this folder; acting for team ${only}, the only team in this kit home`);
    return openKit(runtime, only);
  }
  if (teams.length === 0) {
    // No team on this machine at all: foundTeamOf refuses, saying how to create one.
    return openKit(runtime, foundTeamOf(found).team);
  }
  throw new RefusedError(`no team found from this folder${teamsText(teams)}: run it again as ${KIT_NAME} ${rerun} --team <team>`);
}

/** The teams with a config in this kit home, by name. */
async function kitHomeTeams(runtime: CliRuntime): Promise<readonly string[]> {
  const folders = (await runtime.files.list(teamsFolderOf(runtime))).filter((folder) => ID_PATTERN.test(folder)).sort();
  const teams: string[] = [];
  for (const team of folders) {
    if ((await openKit(runtime, team)).load.status !== 'missing') {
      teams.push(team);
    }
  }
  return teams;
}

function teamsText(teams: readonly string[]): string {
  return teams.length === 0 ? '' : `; this kit home has team${teams.length === 1 ? '' : 's'} ${teams.join(', ')}`;
}
