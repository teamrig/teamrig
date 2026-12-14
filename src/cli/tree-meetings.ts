import type { TeamMeetings } from '../meeting/live.ts';
import { MeetingSchedule } from '../meeting/schedule.ts';
import { MeetingStore } from '../meeting/state.ts';
import type { CliRuntime } from './runtime.ts';
import { loadTree } from './tree.ts';

/** The other teams' meetings, and the files they were read from: each team's booked meetings and its daily meeting. */
export interface TreeMeetingsRead {
  readonly teams: readonly TeamMeetings[];
  readonly files: readonly string[];
}

/**
 * The meetings of every other team in `team`'s tree (T4299): the owner meets one at a time, the tree over. Read
 * without their locks, as a start or a notice only reads them; a team whose config did not load is left out, as
 * loadTree does. The files let a tab watch them (T6141).
 */
export async function otherTeamsMeetingsRead(runtime: CliRuntime, team: string): Promise<TreeMeetingsRead> {
  const { tree, teams } = await loadTree(runtime);
  const others: TeamMeetings[] = [];
  const files: string[] = [];
  for (const [other, { kit }] of teams) {
    if (other !== team && tree.sameTree(other, team)) {
      const booked = (await new MeetingSchedule(runtime.files, kit.paths.meetings).read()).meetings;
      others.push({ team: other, booked, daily: await new MeetingStore(runtime.files, kit.paths.meeting).read() });
      files.push(kit.paths.meetings, kit.paths.meeting);
    }
  }
  return { teams: others, files };
}

/** The meetings of every other team in `team`'s tree, as otherTeamsMeetingsRead reads them. */
export async function otherTeamsMeetingsOf(runtime: CliRuntime, team: string): Promise<TeamMeetings[]> {
  return [...(await otherTeamsMeetingsRead(runtime, team)).teams];
}
