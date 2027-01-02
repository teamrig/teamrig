import type { RegisterSnapshot } from './snapshot.ts';
import { HeldElsewhere, type OtherRegisters, type TasksElsewhere } from './tree.ts';
import type { RetiredLookup } from './waits.ts';

/**
 * How a reader looks up a retired task (T5806): from the tombstones a compaction leaves in the snapshot
 * (tombstones.ts), one register's or a whole team tree's joined. A lookup that is not whole misses some retired tasks,
 * so a wait on an id it lacks reads as it did before tombstones: finished.
 */

/** The lookup of a register none of whose tasks retired. */
export const NONE_RETIRED: RetiredLookup = { whole: true, statusOf: () => undefined };

/** The lookup of retired tasks nobody could read. */
export const RETIRED_UNREAD: RetiredLookup = { whole: false, statusOf: () => undefined };

/** One register's retired tasks: none when its state holds every task; not whole when a teamrig before tombstones left them unnamed. */
export function retiredOf({ retired }: Pick<RegisterSnapshot, 'retired'>): RetiredLookup {
  if (retired === null) {
    return NONE_RETIRED;
  }
  const { tombstones } = retired;
  return tombstones === null ? RETIRED_UNREAD : { whole: true, statusOf: (id) => tombstones.get(id)?.status };
}

/** Several registers' retired tasks as one lookup, the first to name an id winning; whole only when each is. */
export function joinRetired(lookups: readonly RetiredLookup[]): RetiredLookup {
  return {
    whole: lookups.every((lookup) => lookup.whole),
    statusOf: (id) => {
      for (const lookup of lookups) {
        const status = lookup.statusOf(id);
        if (status !== undefined) {
          return status;
        }
      }
      return undefined;
    },
  };
}

/**
 * What a register reads elsewhere, once its `own` retired tasks join those of the others, so its waits can tell a
 * retired task from an unknown id. `others` itself when nobody read what retired there.
 */
export function withOwnRetired(own: RetiredLookup, others: OtherRegisters): TasksElsewhere {
  const { away, retiredThere } = others;
  if (retiredThere === undefined) {
    return others;
  }
  const retired = joinRetired([own, retiredThere]);
  return new HeldElsewhere(others, away === undefined ? { retired } : { away, retired });
}
