import { OWNER_DECIDER } from '../cases/draft.ts';
import type { CaseHeader } from '../cases/record.ts';
import type { Flag } from './check.ts';
import type { Task } from './fold.ts';

const HOUR_MS = 3_600_000;

/**
 * CASE-UNCONFIRMED (#2931): a draft case record left unconfirmed past `afterHours` since it was written, so its why
 * is added while the case is fresh. It rides on the record's first task the register holds and names the session
 * that confirms it (`case confirm`): the one that decided it, or the task's owner for one the owner decided. A draft
 * none of whose tasks the working set holds raises none.
 */
export function caseDraftFlags(drafts: readonly CaseHeader[], tasks: ReadonlyMap<string, Task>, at: number, afterHours: number): Flag[] {
  return drafts.flatMap((draft) => {
    const task = draft.tasks.map((id) => tasks.get(id)).find((held) => held !== undefined);
    const hours = Math.floor((at - draft.at) / HOUR_MS);
    if (draft.status !== 'draft' || task === undefined || hours < afterHours) {
      return [];
    }
    const confirmer = draft.decidedBy === OWNER_DECIDER ? task.owner : draft.decidedBy;
    const detail = `case record ${draft.id} (${draft.kind}) ${draft.title} is a draft ${hours} h after it was written: ${confirmer} confirms it with case confirm ${draft.id} --why "<why>"`;
    return [{ kind: 'CASE-UNCONFIRMED' as const, task, detail }];
  });
}
