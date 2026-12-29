import { appendFileSync } from 'node:fs';
import { isRecord } from '../lib/guards.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { profileFor, type RepoProfile } from '../ship/repos.ts';
import { clockText, currentSlot, minutesIn, nextSlot, quietEnd, slotHold, slotStart, type Channels } from './channels.ts';
import { holdLiftedAt, labelHold } from './release-hold.ts';
import { codeSpan, fetchGitHubApi, lastMergeOf, releasePulls, type Fetch, type ReleaseBranch, type RepoGet } from './release-merge.ts';
import type { Env } from './release-merge-commands.ts';

/**
 * The hourly nudge of the release clock (T5133), run by .github/workflows/release-slot.yml with its read-only token.
 * A release pull request held in one slot gets no new ci run when main stays quiet, so nothing would start the release
 * merge gate in the next slot. Each hour this says whether to run ci on the release branch now: only when a release
 * pull request is open, no release merged in this slot yet, and ci has not already been started on its head in this
 * slot. The workflow then runs ci, and release-merge.yml's gate decides on its end as for any other run. A release
 * held for this slot makes the workflow wait for the next slot and start itself again (T6178), and the gate starts the
 * workflow when it holds one, so a release no longer waits for a late hourly run. Inside a quiet window of channels.json
 * the wait runs to the window's end instead (T6268): a run each slot would only start ci the gate holds again.
 * A release a maintainer's label holds gets no ci run and no wait (T8213); once the label is off, the next run starts
 * ci even in the slot it already ran in, as the gate paused at that run's end.
 * Writes `dispatch=true|false`, `wait=<seconds>` and, on true, `ref=<release branch>` to GITHUB_OUTPUT; exit 0, or 1
 * when GitHub shows more than one open release pull request. A missing or malformed value throws.
 */

export interface SlotCommandDeps {
  readonly profiles: ReadonlyMap<string, RepoProfile>;
  readonly fetchFn: Fetch;
  readonly channels: Channels;
  readonly now: Date;
  readonly out: (line: string) => void;
}

/** ci's file name, which release.yml runs on the release branch too. */
export const CI_WORKFLOW = 'ci.yml';

/**
 * The longest one release-slot.yml run waits for a slot to start, kept well under its wait job's timeout; a longer wait,
 * such as overnight, ends by starting the workflow again, which waits the rest.
 */
export const SLOT_WAIT_CAP_SECONDS = 5 * 60 * 60;

/** How far past a slot's start the wait ends, so the run it starts reads the clock inside the new slot. */
export const SLOT_WAIT_MARGIN_SECONDS = 60;

/** Pages of issue events read at most: 1000 events, far past a release pull request's life, so more is refused as odd. */
const MAX_EVENT_PAGES = 10;
const EVENT_PAGE = 100;

const DAY_MINUTES = 24 * 60;

/**
 * The seconds a run waits at `now` for the next slot to start, by the zone's clock, capped at SLOT_WAIT_CAP_SECONDS.
 * A clock change before the slot leaves it an hour off at most: the run it starts reads the clock again and waits the
 * rest, so the count need not follow the change.
 */
export function slotWaitSeconds(now: Date, channels: Channels): number {
  const minutes = (nextSlot(now, channels) - minutesIn(now, channels.zone) + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
  const intoMinute = Math.floor((now.getTime() % 60_000) / 1000);
  return Math.min(SLOT_WAIT_CAP_SECONDS, minutes * 60 - intoMinute + SLOT_WAIT_MARGIN_SECONDS);
}

/**
 * The seconds a run held at `now` waits before it starts itself again: to the end of the quiet window it is in (T6268),
 * else to the next slot, capped as slotWaitSeconds is. Waiting only for the next slot inside a quiet window would start
 * ci on a release the gate holds again, a ci run each slot all night.
 */
export function holdWaitSeconds(now: Date, channels: Channels): number {
  const end = quietEnd(now, channels);
  if (end === null) return slotWaitSeconds(now, channels);
  const seconds = Math.ceil((end.getTime() - now.getTime()) / 1000);
  return Math.min(SLOT_WAIT_CAP_SECONDS, seconds + SLOT_WAIT_MARGIN_SECONDS);
}

/**
 * Run ci now, or not and why; `waitSeconds` is above 0 only when the release clock holds an open release, and says how
 * long the workflow waits before it starts itself again (T6178): GitHub runs the hourly cron only every few hours.
 */
export type SlotDecision =
  | { readonly dispatch: true; readonly reason: string }
  | { readonly dispatch: false; readonly reason: string; readonly odd: boolean; readonly waitSeconds: number };

function envValue(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** The head sha of the one open release pull request's list entry. */
function headSha(pull: unknown): string {
  const head = isRecord(pull) ? pull['head'] : undefined;
  const sha = isRecord(head) ? head['sha'] : undefined;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub's pull list[0].head.sha is not a commit sha");
  return sha;
}

/** When ci last started on `sha`, read from its newest run on the release branch (pull request or dispatch), or null. */
async function ciStartedOn(get: RepoGet, branch: ReleaseBranch, sha: string): Promise<Date | null> {
  const runs = await get(`/actions/workflows/${CI_WORKFLOW}/runs?branch=${encodeURIComponent(branch.head)}&per_page=1`);
  const list = isRecord(runs) ? runs['workflow_runs'] : undefined;
  if (!Array.isArray(list)) throw new Error("GitHub's workflow run list is not a list");
  const [newest]: unknown[] = list;
  if (!isRecord(newest) || newest['head_sha'] !== sha) return null;
  const created = newest['created_at'];
  const at = typeof created === 'string' ? new Date(created) : new Date(Number.NaN);
  if (Number.isNaN(at.getTime())) throw new Error("GitHub's workflow run created_at is not a time");
  return at;
}

/** When the hold label was last taken off this pull request, from every page of its issue events, or null. */
async function holdLifted(get: RepoGet, pull: unknown): Promise<Date | null> {
  const number = isRecord(pull) ? pull['number'] : undefined;
  if (typeof number !== 'number' || !Number.isInteger(number)) throw new Error("GitHub's pull list[0].number is not a whole number");
  const events: unknown[] = [];
  for (let page = 1; page <= MAX_EVENT_PAGES; page++) {
    const list = await get(`/issues/${number}/events?per_page=${EVENT_PAGE}&page=${page}`);
    if (!Array.isArray(list)) throw new Error("GitHub's issue event list is not a list");
    events.push(...list);
    if (list.length < EVENT_PAGE) return holdLiftedAt(events);
  }
  throw new Error(`the issue events page past ${MAX_EVENT_PAGES * EVENT_PAGE}`);
}

export async function slotDecision(get: RepoGet, branch: ReleaseBranch, channels: Channels, now: Date): Promise<SlotDecision> {
  const open = await releasePulls(get, branch, 'open');
  const [pull] = open;
  if (pull === undefined) return { dispatch: false, reason: 'no release pull request is open', odd: false, waitSeconds: 0 };
  if (open.length > 1) return { dispatch: false, reason: `${open.length} open pull requests come from the release branch`, odd: true, waitSeconds: 0 };
  const paused = labelHold(pull);
  if (paused !== null) return { dispatch: false, reason: paused, odd: false, waitSeconds: 0 };
  const hold = slotHold(now, lastMergeOf(await releasePulls(get, branch, 'closed')), channels);
  if (hold !== null) return { dispatch: false, reason: hold, odd: false, waitSeconds: holdWaitSeconds(now, channels) };
  const sha = headSha(pull);
  const started = await ciStartedOn(get, branch, sha);
  const slot = clockText(currentSlot(now, channels));
  if (started !== null && started.getTime() >= slotStart(now, channels).getTime()) {
    const lifted = await holdLifted(get, pull);
    if (lifted !== null && lifted.getTime() > started.getTime()) return { dispatch: true, reason: `ci runs on ${codeSpan(sha)} again: a maintainer's hold was lifted after its last start` };
    return { dispatch: false, reason: `ci already started on ${codeSpan(sha)} in the ${slot} slot: its end decides`, odd: false, waitSeconds: 0 };
  }
  return { dispatch: true, reason: `ci runs on ${codeSpan(sha)} for the ${slot} slot` };
}

export async function slotCommand(env: Env, deps: SlotCommandDeps): Promise<number> {
  const repo = envValue(env, 'GITHUB_REPOSITORY');
  const token = envValue(env, 'GITHUB_TOKEN');
  const output = envValue(env, 'GITHUB_OUTPUT');
  const summaryFile = envValue(env, 'GITHUB_STEP_SUMMARY');
  const profile = profileFor(deps.profiles, repo);
  if (profile.release === null) throw new Error(`repos.json names no release pull request for ${repo}`);
  const branch: ReleaseBranch = { repo, main: profile.main, head: profile.release.head };
  const api = fetchGitHubApi(deps.fetchFn, env['GITHUB_API_URL'] || undefined);
  const get: RepoGet = (path) => api({ method: 'GET', path: `/repos/${repo}${path}`, token });
  const decision = await slotDecision(get, branch, deps.channels, deps.now);
  const wait = decision.dispatch ? 0 : decision.waitSeconds;
  const waitNote = wait > 0 ? ` (waits ${wait} s, then runs this check again)` : '';
  const summary = `Release slot: ${decision.dispatch ? '' : 'no ci run: '}${decision.reason}${waitNote}\n`;
  appendFileSync(summaryFile, summary);
  deps.out(summary.trimEnd());
  appendFileSync(output, decision.dispatch ? `dispatch=true\nref=${branch.head}\nwait=0\n` : `dispatch=false\nwait=${wait}\n`);
  return !decision.dispatch && decision.odd ? EXIT_FINDINGS : EXIT_CLEAN;
}
