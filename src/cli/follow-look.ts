import type { Files } from '../core/files.ts';
import { defaultFollows, followReadiness, type FollowReadiness } from '../delivery/follows.ts';
import { parseLedger, type LedgerRecord } from '../delivery/ledger.ts';
import type { StepKind } from '../delivery/process-request.ts';
import { MergeLog, type MergeRecord } from '../merge/merge-log.ts';
import { TASK_ID } from '../register/model.ts';
import type { JsonlEventLog } from '../register/store.ts';
import { UsageError } from './args.ts';

/** `--after none`: the step follows no task, not even its own task's after-links. */
export const FOLLOW_NONE = 'none';

/**
 * `--after <T1,T2|none>`: the tasks the step follows, `none` for none; undefined when unset, so the step follows its
 * task's after-links by default (`defaultFollows`).
 */
export function afterFlagOf(text: string | undefined): readonly string[] | undefined {
  if (text === undefined) {
    return undefined;
  }
  if (text === FOLLOW_NONE) {
    return [];
  }
  const ids = text.split(',').map((id) => id.trim());
  if (ids.some((id) => !TASK_ID.test(id))) {
    throw new UsageError(`--after is a comma-separated list of register task ids, such as T12,T14, or ${FOLLOW_NONE}`);
  }
  return ids;
}

/** The tasks a step follows: those `--after` names, else by default its own task's after-links (`defaultFollows`). */
export function followsOf(flag: readonly string[] | undefined, kind: StepKind, own: { readonly after: readonly string[] } | undefined, waitOnAfter: boolean): readonly string[] {
  return flag ?? defaultFollows(kind, own, waitOnAfter);
}

function later(a: string | undefined, b: string): string {
  return a === undefined || Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * When each task last merged: a queued merge step for it that passed (`teamrig queue --kind merge`, as a ship tool's
 * merge runs), or its record in the merges log (`teamrig merge`). A review run is no merge step, so it counts for none.
 */
export function lastMergesOf(ledger: readonly LedgerRecord[], merges: readonly MergeRecord[]): ReadonlyMap<string, string> {
  const at = new Map<string, string>();
  for (const record of ledger) {
    if (record.type === 'heavy' && record.kind === 'merge' && record.exitCode === 0 && record.endedAt !== null && record.task !== undefined) {
      at.set(record.task, later(at.get(record.task), record.endedAt));
    }
  }
  for (const record of merges) {
    if (record.task !== undefined) {
      at.set(record.task, later(at.get(record.task), record.at));
    }
  }
  return at;
}

/** Where a look at the followed tasks reads: the team's register, its delivery ledger and its merges log. */
export interface FollowSources {
  readonly files: Files;
  readonly register: Pick<JsonlEventLog, 'read'>;
  readonly ledger: string;
  readonly merges: string;
  readonly team: string;
}

/** A look at the followed tasks as they stand now, read afresh each time, so a status set or a merge while the step waits counts at its next look. */
export function followLookOf(sources: FollowSources, own: string | undefined, follows: readonly string[]): () => Promise<FollowReadiness> {
  return async () => {
    const { state } = await sources.register.read();
    const mergedAt = lastMergesOf(parseLedger((await sources.files.read(sources.ledger)) ?? ''), (await new MergeLog(sources.files, sources.merges).read()).records);
    return followReadiness({ own, follows, task: (id) => state.tasks.get(id), mergedAt: (id) => mergedAt.get(id), team: sources.team });
  };
}
