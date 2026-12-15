import type { TimeZone } from '../core/zone.ts';
import type { TeamMoved } from './types.ts';

/** What `team.moved` (T6037) says of a team: where it moved and when, on the team's clock, and that it is frozen here. */
export function movedFact(team: string, moved: TeamMoved, zone: TimeZone): string {
  return `team ${team} moved to ${moved.to} on ${zone.minute(new Date(moved.at))}: it is frozen here`;
}

/**
 * The start note of a session of a team marked moved (T6527): said once at the start, so the session stops at once
 * instead of meeting the refusal on each write it tries.
 */
export function movedStartNote(team: string, moved: TeamMoved, zone: TimeZone, command: string): string {
  return (
    `MOVED: ${movedFact(team, moved, zone)}, so every write of it is refused. Take no task here and end your turn: ` +
    `the team is worked on ${moved.to}. Only the owner thaws it here, with: ${command} team unmove ${team} --yes`
  );
}
