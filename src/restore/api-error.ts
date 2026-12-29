import { MS_PER_HOUR, MS_PER_MINUTE } from '../core/time.ts';
import type { TurnFailure } from '../ports/host/index.ts';
import type { RestoreEntry } from './entry.ts';
import { failureOf } from './failure-class.ts';
import type { RestoreRegistry } from './registry.ts';

/**
 * The retry of a tab whose last turn ended on an API error a later try may not meet: the wake check sends the turn on
 * a few times, spaced out, and the tab's next good turn clears the count (src/restore/entry.ts). A tab reopened between
 * two retries keeps what is left of them (`owesApiRetry`).
 */

/**
 * The wait before each retry of a class, counted from the later of the failure and the last retry; how many waits a
 * class has is its limit. The host already retried a transient error within the turn, so its first retry waits a
 * minute and the next ones longer. An unnamed failure may be lasting, and an answer over its length limit may run over
 * again, so each is sent on once. A usage limit has its own resume at the reset (src/restore/limit-resume.ts), an
 * expired login its own after a new login (src/restore/login.ts), and a lasting error fails the same way again.
 */
export const API_RETRY_WAITS_MS: Readonly<Record<TurnFailure, readonly number[]>> = {
  transient: [MS_PER_MINUTE, 5 * MS_PER_MINUTE, 15 * MS_PER_MINUTE],
  unnamed: [5 * MS_PER_MINUTE],
  'too-long': [MS_PER_MINUTE],
  'usage-limit': [],
  login: [],
  lasting: [],
};

/** How long after its failure a reopened tab's turn is still sent on: past it, the person who opens the tab has moved on. */
export const API_RETRY_KEEP_MS = 6 * MS_PER_HOUR;

/** How a failed turn is named where its host gave no error. */
export const UNNAMED_ERROR = 'unnamed';

/**
 * What `decideApiRetry` says of a tab: nothing to retry (`none`), a retry due at `at`, or a retry now: the error and
 * when its turn failed, which retry this is (`n`, from 1) of how many its class gets (`limit`), and the entry that
 * records it.
 */
export type ApiRetry =
  | { readonly kind: 'none' }
  | { readonly kind: 'later'; readonly at: number }
  | {
    readonly kind: 'retry';
    readonly code: string;
    readonly failedAt: number;
    readonly n: number;
    readonly limit: number;
    readonly entry: RestoreEntry;
  };

const NONE: ApiRetry = { kind: 'none' };

/**
 * Whether a start leaves a tab's failed turn to its retry: while the error's class has one left and the failure is
 * younger than `API_RETRY_KEEP_MS`. Not for a tab `restore run` reopened after the failure: its continue prompt sends
 * the turn on already, and a retry beside it would send it twice.
 */
export function owesApiRetry(entry: RestoreEntry, now: number): boolean {
  const { state, apiError, restoredAt } = entry;
  if (state !== 'error' || apiError === undefined || (restoredAt !== undefined && restoredAt >= apiError.failedAt)) {
    return false;
  }
  return apiError.retries < API_RETRY_WAITS_MS[failureOf(apiError)].length && now - apiError.failedAt < API_RETRY_KEEP_MS;
}

/**
 * Whether a tab's last turn should be sent again: only while its entry still says that turn ended on an error (a
 * prompt typed since makes it working, a good turn clears the error, an end closes it), with fewer retries sent than
 * the error's class has waits and the next wait passed. One count serves every class, so an error that changes between
 * failures wins no new retries.
 */
export function decideApiRetry(entry: RestoreEntry | undefined, now: number): ApiRetry {
  const apiError = entry?.apiError;
  if (entry === undefined || apiError === undefined || entry.endedAt !== undefined || entry.state !== 'error') {
    return NONE;
  }
  const { code, failedAt, retries, retriedAt } = apiError;
  const waits = API_RETRY_WAITS_MS[failureOf(apiError)];
  // Undefined past the limit.
  const wait = waits[retries];
  if (wait === undefined) {
    return NONE;
  }
  const at = Math.max(failedAt, retriedAt ?? failedAt) + wait;
  if (now < at) {
    return { kind: 'later', at };
  }
  const n = retries + 1;
  return {
    kind: 'retry',
    code: code ?? UNNAMED_ERROR,
    failedAt,
    n,
    limit: waits.length,
    entry: { ...entry, apiError: { ...apiError, retries: n, retriedAt: now } },
  };
}

/**
 * Decides a tab's retry and, for one due now, writes its entry with the retry counted before the prompt goes out, so
 * the next check waits for the next backoff. The hooks write the entry with no lock: the gap between this read and
 * write is a few milliseconds of a tab idle at its prompt, and a hook event landing in it loses only that event's
 * fields until the next one.
 */
export async function claimApiRetry(registry: RestoreRegistry, tab: string, now: number): Promise<ApiRetry> {
  const retry = decideApiRetry(await registry.read(tab), now);
  if (retry.kind === 'retry') {
    await registry.write(retry.entry);
  }
  return retry;
}

/** The error a tab was left on, and the retries sent since its last good turn. */
export interface SpentApiError {
  readonly code: string;
  readonly retries: number;
}

/**
 * The error a tab's last turn ended on with no retry left, at once for a class that gets none; undefined while one is
 * left, and for a usage limit or a login, which their own resumes send on.
 */
export function apiRetriesSpentOn(entry: RestoreEntry): SpentApiError | undefined {
  const { state, apiError } = entry;
  if (state !== 'error' || apiError === undefined) {
    return undefined;
  }
  const failure = failureOf(apiError);
  if (failure === 'usage-limit' || failure === 'login' || apiError.retries < API_RETRY_WAITS_MS[failure].length) {
    return undefined;
  }
  return { code: apiError.code ?? UNNAMED_ERROR, retries: apiError.retries };
}

/** The restore log's line for a retry: `tab` names the tab. */
export function apiRetryLine(tab: string, { code, n, limit }: { readonly code: string; readonly n: number; readonly limit: number }): string {
  return `api-error: retried ${tab}, its turn ended on ${code}; retry ${n} of ${limit}`;
}

/** The restore log's line for a tab left for the person: its error gets no retry, or its turn failed again after the last. */
export function apiGaveUpLine(tab: string, { code, retries }: SpentApiError): string {
  const after = retries === 0 ? ', which no retry cures' : ` after ${retries} ${retries === 1 ? 'retry' : 'retries'}`;
  return `api-error: gave up on ${tab}: its turn ended on ${code}${after}`;
}
