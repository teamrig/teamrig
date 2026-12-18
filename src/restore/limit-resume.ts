import { MS_PER_MINUTE } from '../core/time.ts';
import type { RateLimits, RateWindow } from '../ports/host/index.ts';
import type { RestoreEntry } from './entry.ts';
import type { RestoreRegistry } from './registry.ts';

/**
 * The resume of a tab whose last turn ended on the plan's usage limit (T6892): no try can pass before the limit's
 * window resets, so the wake check holds the tab until then and sends the turn on once, just after the reset. A turn
 * that fails on the limit again (the other window was the one full) is a new stop and waits for its own reset.
 */

/**
 * The stop codes of a usage limit, as the host's stop-failed event names them: Claude Code's `rate_limit` covers both
 * the five-hour and the weekly window of a claude.ai plan.
 */
export const USAGE_LIMIT_ERRORS: ReadonlySet<string> = new Set(['rate_limit']);

/** How long after the window's reset the turn is sent, so the host's clock and the plan's agree it has passed. */
export const LIMIT_RESUME_MARGIN_MS = MS_PER_MINUTE;

/**
 * The wait for a tab whose plan windows are unknown (no reading, or none resetting after the stop): one try an hour
 * after the stop. A try still on the limit fails at once, spending no turn, and waits again.
 */
export const LIMIT_UNKNOWN_WAIT_MS = 60 * MS_PER_MINUTE;

/**
 * What `decideLimitResume` says of a tab: nothing to resume (`none`), a resume due at `at` (the tab waits for it, and
 * nothing else wakes it before), or a resume now: the stop's code, when its turn failed, the reset it waited for
 * (undefined when unknown) and the entry that records the resume.
 */
export type LimitResume =
  | { readonly kind: 'none' }
  | { readonly kind: 'later'; readonly at: number }
  | { readonly kind: 'resume'; readonly code: string; readonly failedAt: number; readonly resetAt: number | undefined; readonly entry: RestoreEntry };

const NONE: LimitResume = { kind: 'none' };

/**
 * When the limit a turn stopped on at `failedAt` resets, from the tab's last reading of the plan's windows; undefined
 * when no window resets after the stop. A window read full holds the tab: the latest of those. A reading taken before
 * the stop may not show the window full yet, so the earliest window still to reset is the first try; one that was not
 * the full one fails again past its reset and waits for the next.
 */
export function limitResetOf(limits: RateLimits | null | undefined, failedAt: number): number | undefined {
  const windows = [limits?.fiveHour, limits?.sevenDay].filter((window): window is RateWindow => window !== null && window !== undefined && window.resetsAt > failedAt);
  const full = windows.filter((window) => window.usedPct >= 100);
  if (full.length > 0) {
    return Math.max(...full.map((window) => window.resetsAt));
  }
  return windows.length === 0 ? undefined : Math.min(...windows.map((window) => window.resetsAt));
}

/**
 * Whether an entry's last turn stopped on the usage limit and no resume was sent for that stop yet (a resume sent at or
 * after the stop is that stop's). An end does not clear it: a tab closed or restored while held still owes the resume
 * (T6924).
 */
export function holdsLimitStop(entry: RestoreEntry): boolean {
  const { apiError } = entry;
  if (entry.state !== 'error' || apiError === undefined || apiError.code === undefined || !USAGE_LIMIT_ERRORS.has(apiError.code)) {
    return false;
  }
  return apiError.retriedAt === undefined || apiError.retriedAt < apiError.failedAt;
}

/**
 * Whether a tab's last turn, stopped on the usage limit, is sent on: only while its entry still holds that stop (a
 * prompt typed since makes it working, a good turn clears the error, an end closes it), once per stop, and only past
 * the reset plus `LIMIT_RESUME_MARGIN_MS`.
 */
export function decideLimitResume(entry: RestoreEntry | undefined, limits: RateLimits | null | undefined, now: number): LimitResume {
  const apiError = entry?.apiError;
  if (entry === undefined || apiError === undefined || apiError.code === undefined || entry.endedAt !== undefined || !holdsLimitStop(entry)) {
    return NONE;
  }
  const { code, failedAt } = apiError;
  const resetAt = limitResetOf(limits, failedAt);
  const at = resetAt === undefined ? failedAt + LIMIT_UNKNOWN_WAIT_MS : resetAt + LIMIT_RESUME_MARGIN_MS;
  if (now < at) {
    return { kind: 'later', at };
  }
  return { kind: 'resume', code, failedAt, resetAt, entry: { ...entry, apiError: { ...apiError, retriedAt: now } } };
}

/**
 * Decides a tab's resume and, for one due now, writes its entry with the resume marked before the prompt goes out, so
 * the next check does not send it twice (the same unlocked write as `claimApiRetry`).
 */
export async function claimLimitResume(registry: RestoreRegistry, tab: string, limits: RateLimits | null | undefined, now: number): Promise<LimitResume> {
  const resume = decideLimitResume(await registry.read(tab), limits, now);
  if (resume.kind === 'resume') {
    await registry.write(resume.entry);
  }
  return resume;
}

/** The restore log's line for a resume: `tab` names the tab. */
export function limitResumeLine(tab: string, code: string): string {
  return `usage-limit: resumed ${tab}, its turn ended on ${code}`;
}
