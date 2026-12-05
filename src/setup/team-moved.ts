import type { TeamMoved } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';

/**
 * The team config's record with `team.moved` set (T6037): a config with no `team` section gets one naming the team, as
 * `team.id` is required once the section is there; any mark it held before is replaced.
 */
export function withMoved(record: JsonRecord, team: string, moved: TeamMoved): JsonRecord {
  const section = record['team'];
  const link: JsonRecord = isRecord(section) ? section : { id: team };
  return { ...record, team: { ...link, moved: { to: moved.to, at: moved.at } } };
}

/** The team config's record with `team.moved` dropped, the rest of its `team` section as it was; undefined when it holds no mark. */
export function withoutMoved(record: JsonRecord): JsonRecord | undefined {
  const section = record['team'];
  if (!isRecord(section) || !('moved' in section)) {
    return undefined;
  }
  const link: JsonRecord = Object.fromEntries(Object.entries(section).filter(([key]) => key !== 'moved'));
  return { ...record, team: link };
}
