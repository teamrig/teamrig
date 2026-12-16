import { taskNumber } from './fold.ts';

/** One register of a team tree, by its team, with the task ids its working set holds. */
export interface HeldIds {
  readonly team: string;
  readonly ids: Iterable<string>;
}

/** A task id more than one register of a tree holds, and the teams holding it in the tree's walk order. */
export interface SharedTaskId {
  readonly id: string;
  readonly teams: readonly string[];
}

/**
 * The task ids two or more registers of one tree hold (T7157). One numbering per tree keeps new ids apart (T1139), but
 * teams that numbered apart and joined later, such as under a parent whose config came after them, can each hold one
 * id; a bare id then reads the first holder from the root, so a wait meant for another register reads the wrong task.
 * `registers` comes in the tree's walk order, which each id's teams keep; the ids come lowest first.
 */
export function sharedTaskIds(registers: readonly HeldIds[]): SharedTaskId[] {
  const holders = new Map<string, string[]>();
  for (const { team, ids } of registers) {
    for (const id of ids) {
      const teams = holders.get(id);
      if (teams === undefined) {
        holders.set(id, [team]);
      } else if (!teams.includes(team)) {
        teams.push(team);
      }
    }
  }
  return [...holders]
    .filter(([, teams]) => teams.length > 1)
    .map(([id, teams]) => ({ id, teams }))
    .sort((a, b) => taskNumber(a.id) - taskNumber(b.id));
}
