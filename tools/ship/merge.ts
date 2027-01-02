import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { nodeFiles } from '../../src/core/files.ts';
import { ENV } from '../../src/core/home.ts';
import { gateChanges } from '../ci/local-checks.ts';
import { createGit, gitWithLivePushIn } from '../lib/git.ts';
import type { ScrubRule } from '../scrub/rules.ts';
import { scrubRules } from '../scrub/run.ts';
import { realSleep, systemClock } from '../../src/core/lock.ts';
import { NODE_PRIORITIES, lowerStep, raiseToNormal, type Priorities } from '../../src/core/priority.ts';
import { TimeZone } from '../../src/core/zone.ts';
import { landedRun, type WorkCommit } from '../../src/merge/work-commits.ts';
import { clearanceText } from '../../src/cli/approval-clearance.ts';
import { type ClearMerge, type ClearTaskMerge, type ShipWrites, approvedRebase, clearMergeFrom, clearTaskMergeFrom, originRepoChanges, taskOfBranch, teamrigShipWritesOf, workCommitsOf } from './approval.ts';
import { shippedHostGlobs } from './host-globs.ts';
import { buildScriptOf, buildSteps } from './build-steps.ts';
import { type CatchUp, type CatchUpRequest, catchUp } from './catch-up.ts';
import { type CheckOutcome, type ChecksRead, type Gh, type JobsMemo, type RequiredChecks, type Verdict, GITHUB_REFUSAL, ghWithToken, heldRunsOf, readChecks, rerunFailedJobs, verdictOf } from './github.ts';
import { type Credential, SHIP_TOKEN_TARGET, readCredential, windowsPowerShell } from './keychain.ts';
import { type MergeOutcome, type PullRequest, commentOnPull, findOpenPull, openPull, rebaseMerge } from './pulls.ts';
import { type MergedHead, pullsOfHead, sweepAfterMerge } from './leftovers.ts';
import { type GateDeps, proveTree, realGateDeps } from './local-gate.ts';
import { type LandingTurn, type TurnAsk, frontTaskOf, processLandingTurn } from './landing-turn.ts';
import { type HeldReleaseRequest, type ReleaseCatchUpRequest, catchUpRelease, repushHeldRelease } from './release-catch-up.ts';
import { releaseRefusal } from './release-pull.ts';
import { queueLanding } from './merge-queue.ts';
import { reachGate } from './reach.ts';
import { realRenamedCallersDeps, renamedCallersRefusal } from './renamed-callers.ts';
import { type LocalChecks, type ReleasePull, type RepoProfile, profileFor, readProfiles, slugOf } from './repos.ts';
import { APPROVED_SHA } from './ship-plan.ts';
import { type PullTaskRead, labelPull, pullFaceOf, pullTaskFrom } from './pull-task.ts';
import { postedTextRefusal, postedTextsOf } from './pull-scrub.ts';
import { type Supersede, pullCommitsOf, supersedeFrom } from './superseded.ts';
import { NO_STEP_STATUS, type StepStatus, stepStatusOf, writeStatusFile } from './step-status.ts';
import { describeCredential } from './token-check.ts';

/**
 * `ship.ts merge`, the only merge route the auto-mode briefing grants for these repos.
 * Merges a pushed change branch (by default the one checked out in the repo dir, never main itself) into
 * a repo's main through a pull request: catch up a branch that main moved past (runMerge), find or open the PR, prove the
 * PR's head sha by the repo's gate in repos.json, refuse again if main moved meanwhile, then rebase-merge
 * pinned to that sha and confirm main's new tree is the tree the checks ran on. The gate is `ci` (wait until
 * every listed check passed on GitHub; a failed one stops at once, a missing or running one at the deadline
 * is a fail, and a job GitHub cancelled before any step ran is re-run up to the cap, each with a fresh window) or `local` (the head checked out
 * clean in the repo dir, with a pass record for its tree, else the local checks run there; see local-gate.ts). Before any GitHub call it refuses a change that renames a teamrig
 * command while a consumer on this machine still calls only the old name (see renamed-callers.ts). Once merged,
 * it deletes on origin the merged head while it is still at the merged sha, the branches an earlier push of the
 * same task left with no work main lacks, and that task's closed, unmerged pull requests' heads (leftovers.ts).
 *
 * `--release <task>` merges the repo's release pull request instead (T4645): the head its release tool pushed, read
 * from origin, only while it holds nothing but a release (release-pull.ts), on that task's approval; the merge never
 * opens that pull request. The release tool rewrites its head when main gains a commit its changelog shows; a main
 * that gained only hidden ones leaves the head behind, so the merge catches that head up itself and merges it on the
 * same approval (release-catch-up.ts, T5055). A head the release tool wrote again merges on the approval of the head
 * `--approved` names when both hold only a release (T5117), both heads printed.
 *
 * A rebase merge replays the branch onto main as it is at merge time, and GitHub merges a stale branch
 * whenever it does not conflict: what lands is then a tree no check ran on, and a commit that repeats one
 * already on main (a same-edit plugin version bump) is dropped. So the branch must contain main's tip.
 */

export interface Waiter {
  now(): number;
  /** `waitsFor` names what the sleep waits on when that is no work of the merge: a GitHub runner for its queued checks. */
  sleep(ms: number, waitsFor?: 'runner'): Promise<void>;
}

export interface Polling {
  timeoutMs: number;
  intervalMs: number;
}

/** `no-ci`: GitHub showed no CI of the head at all (no check suite, no status) for NO_CI_MINUTES. */
export type ChecksResult = {
  verdict: 'passed' | 'failed' | 'timeout' | 'no-ci';
  outcomes: CheckOutcome[];
  /** The checks listed as flaky that failed, were re-run and then passed: each a flake to fix (T2998). */
  passedOnRerun: string[];
};

/**
 * How long the wait reads no CI at all of the head before it ends. GitHub makes a pushed head's check suites within
 * a minute or two; in its 'Webhooks and Actions' incident of 12-02 pushes made none (0e61746 #2943, ddbba3e #2945),
 * and the merge waited out its 45 min deadline on CI that never came (T6400).
 */
export const NO_CI_MINUTES = 10;

/** Why a head GitHub started no CI for is not merged, and how a person starts it: the merge never does it itself. */
export const noCiRefusal = (sha: string, branch: string): string =>
  `GitHub started no CI run for ${sha} in ${NO_CI_MINUTES} min (no check suite or status of ${branch}); see https://www.githubstatus.com for an incident. To start one, push the branch again or close and reopen its pull request by hand, then merge again`;

const awaitsRerun = (outcome: CheckOutcome): boolean => outcome.state === 'unstarted' || outcome.state === 'flaky';

/** The checks that wait on a re-run, failed for the re-run call's error: nothing else can prove them. */
const rerunRefused = (outcomes: readonly CheckOutcome[], message: string): ChecksResult => ({
  verdict: 'failed',
  outcomes: outcomes.map(outcome => (awaitsRerun(outcome) ? { ...outcome, state: 'failed', detail: `${outcome.detail}; the re-run failed: ${message}`, reruns: [] } : outcome)),
  passedOnRerun: [],
});

/** Why a run is re-run: what its checks that wait on it show. */
const rerunWhy = (outcomes: readonly CheckOutcome[]): string =>
  outcomes.some(outcome => outcome.state === 'flaky') ? 'failed on a check listed as flaky (repos.json), so the same sha goes once more' : 'cancelled before any step ran (no runner came)';

/**
 * How many check reads in a row GitHub may give no answer to before the wait ends (#1234): a network blip often
 * outlasts one poll, and ending the wait costs the rebased head a fresh approval and a new run.
 */
export const CHECK_READ_TRIES = 4;

/**
 * The required checks of `sha`, or the error of a read GitHub gave no answer to (a 5xx, a timeout, a reset: T2988),
 * which the wait reads again at its next poll, so a short outage does not end a wait of up to 45 minutes. GitHub's
 * own refusal (a 4xx) throws at once, and so does the CHECK_READ_TRIES-th bad read in a row (`failedInRow` before it).
 */
function readAgain(read: () => ChecksRead, failedInRow: number, log: (line: string) => void): ChecksRead | Error {
  try {
    return read();
  } catch (error) {
    const message = messageOf(error);
    const tries = failedInRow + 1;
    if (tries >= CHECK_READ_TRIES || GITHUB_REFUSAL.test(message)) throw error;
    log(`reading the checks got no answer from GitHub (${message}): no answer ${tries} of ${CHECK_READ_TRIES} in a row, reading them again at the next poll`);
    return error instanceof Error ? error : new Error(message);
  }
}

/**
 * Polls the required checks until they pass, one fails, or the deadline. A run whose required jobs GitHub cancelled
 * before any step ran (no runner came), or whose only failures are checks listed as flaky (T2532, T2988), is re-run,
 * then waited on again; `evaluate` fails it past its cap (a flaky failure on attempt 2, a cancel on attempt 3), and an
 * attempt already re-run here is not re-run again while GitHub starts the next one. Each re-run waits a fresh
 * `polling.timeoutMs` from when it starts, since a re-run leg queues behind the same runner shortage as the first
 * (T6492). A read with no answer from GitHub is tried again (readAgain). A
 * head GitHub shows no CI of at all for NO_CI_MINUTES ends the wait as `no-ci`, not at the deadline. One jobs memo
 * spans the wait, so a run GitHub has not changed costs no jobs call (T6376).
 */
export async function waitForChecks(
  gh: Gh,
  repo: string,
  sha: string,
  branch: string,
  required: RequiredChecks,
  waiter: Waiter,
  polling: Polling,
  log: (line: string) => void = () => {},
  seen: (outcomes: readonly CheckOutcome[], verdict: Verdict) => void = () => {},
): Promise<ChecksResult> {
  let deadline = waiter.now() + polling.timeoutMs;
  const noCiBy = waiter.now() + NO_CI_MINUTES * 60_000;
  const rerun = new Set<string>();
  const memo: JobsMemo = new Map();
  // A job no runner came for is re-run too, but is no flake, so only the checks re-run as flaky are named.
  const flaked = new Set<string>();
  const recovered = (outcomes: readonly CheckOutcome[]): string[] => outcomes.filter(outcome => flaked.has(outcome.name) && outcome.state === 'passed').map(outcome => outcome.name);
  let readsFailed = 0;
  for (;;) {
    const read = readAgain(() => readChecks(gh, repo, sha, branch, required, waiter.now(), memo), readsFailed, log);
    readsFailed = read instanceof Error ? readsFailed + 1 : 0;
    if (read instanceof Error) {
      if (waiter.now() >= deadline) throw read;
      await waiter.sleep(Math.min(polling.intervalMs, Math.max(deadline - waiter.now(), 0)));
      continue;
    }
    const { outcomes, ciStarted } = read;
    const verdict = verdictOf(outcomes);
    seen(outcomes, verdict);
    if (verdict === 'passed' || verdict === 'failed') return { verdict, outcomes, passedOnRerun: recovered(outcomes) };
    if (!ciStarted && waiter.now() >= noCiBy) return { verdict: 'no-ci', outcomes, passedOnRerun: [] };
    if (verdict === 'rerun') {
      for (const { runId, attempt } of outcomes.flatMap(outcome => outcome.reruns)) {
        const key = `${runId}:${attempt}`;
        if (rerun.has(key)) continue;
        rerun.add(key);
        const waiting = outcomes.filter(outcome => outcome.reruns.some(run => run.runId === runId));
        const names = waiting.map(outcome => outcome.name);
        try {
          rerunFailedJobs(gh, repo, runId);
        } catch (error) {
          return rerunRefused(outcomes, error instanceof Error ? error.message : String(error));
        }
        for (const outcome of waiting) if (outcome.state === 'flaky') flaked.add(outcome.name);
        deadline = Math.max(deadline, waiter.now() + polling.timeoutMs);
        log(`re-ran run ${runId}: ${names.join(', ')} ${rerunWhy(waiting)}; waiting on its attempt ${attempt + 1}`);
      }
    }
    if (waiter.now() >= deadline) return { verdict: 'timeout', outcomes, passedOnRerun: recovered(outcomes) };
    await waiter.sleep(Math.min(polling.intervalMs, Math.max(deadline - waiter.now(), 0)), read.awaitsRunner ? 'runner' : undefined);
  }
}

export interface MergeRequest {
  repo: string;
  head: string;
  base: string;
  /** The sha the caller pushed and means to merge; a PR whose head differs is refused. */
  sha: string;
  title: string;
  body: string;
  /**
   * The `## <name>` sections the repo asks for that `body` lacks, named (`## Reach`); null when it holds each. Such a
   * body opens no pull request; one already open merges with a warning line, so no queued merge breaks (T3058).
   */
  lacks: string | null;
  /**
   * Whether the merge opens the pull request when none is open; false for the release pull request, which only its
   * release tool opens, from the head it wrote (T4645).
   */
  opens: boolean;
  /** The labels the pull request gets once it is found or opened at the head (pull-task.ts, T4796). */
  labels: readonly string[];
  /**
   * Why the pull request may not open, as its task links no issue (pull-task.ts, T4796); null when it may. One already
   * open merges with a warning line, as with `lacks`.
   */
  unlinked: string | null;
  /**
   * Why the note's reach may not open the pull request (reach.ts, T3417); null when it may. One already open merges
   * with a warning line, as with `lacks`, so no queued merge of an older note breaks.
   */
  reachRefused: string | null;
}

/** What a gate found for a sha: why it did not pass, or the checks that passed only on a re-run. */
export type Proven = { passed: false; reason: string } | { passed: true; passedOnRerun: readonly string[] };

/** What proves a pull request's head before it merges: the repo's gate. */
export interface Proof {
  /** Why `sha` cannot be proven here at all, checked before any pull request is found or opened; null when it can. */
  before(sha: string): string | null;
  prove(sha: string, log: (line: string) => void): Promise<Proven>;
}

const listed = (outcomes: readonly CheckOutcome[], state: CheckOutcome['state']): string =>
  outcomes
    .filter(outcome => outcome.state === state)
    .map(outcome => `${outcome.name} (${outcome.detail})`)
    .join('; ');

/** The `ci` gate: every check in `required` green on GitHub for the sha, in the runs of `branch` (the head merged). */
export function ciProof(gh: Gh, repo: string, branch: string, required: RequiredChecks, waiter: Waiter, polling: Polling, status: StepStatus = NO_STEP_STATUS): Proof {
  return {
    before: () => null,
    prove: async (sha, log) => {
      const started = waiter.now();
      const checks = await waitForChecks(gh, repo, sha, branch, required, waiter, polling, log, status.checks);
      for (const outcome of checks.outcomes) log(`check ${outcome.state}: ${outcome.name} (${outcome.detail})`);
      if (checks.verdict === 'failed') return { passed: false, reason: `failed: ${listed(checks.outcomes, 'failed')}` };
      if (checks.verdict === 'no-ci') return { passed: false, reason: noCiRefusal(sha, branch) };
      if (checks.verdict === 'timeout') {
        const open = [listed(checks.outcomes, 'pending'), listed(checks.outcomes, 'missing'), listed(checks.outcomes, 'unstarted'), listed(checks.outcomes, 'flaky')].filter(part => part !== '').join('; ');
        // A re-run gives the wait a fresh window, so it can run past polling.timeoutMs: name what it really waited.
        return { passed: false, reason: `not green after ${Math.round((waiter.now() - started) / 60_000)} min: ${open}` };
      }
      return { passed: true, passedOnRerun: checks.passedOnRerun };
    },
  };
}

/**
 * The `local` gate: the sha checked out with no changes in the repo dir, and its tree proven there (a pass
 * record, else every local check run). The record lives in the repo's git folder, so it proves this
 * machine's run of exactly that tree.
 */
export function localProof(dir: string, checks: LocalChecks, gate: GateDeps): Proof {
  const before = (sha: string): string | null => {
    const checkedOut = gate.git('rev-parse', 'HEAD');
    if (checkedOut !== sha) return `${dir} has ${checkedOut.slice(0, 7)} checked out, not ${sha.slice(0, 7)}: the local checks prove the checked-out tree, so check out the branch to merge`;
    return gate.git('status', '--porcelain') === '' ? null : `${dir} has uncommitted changes: commit or stash them, the local checks prove only a committed tree`;
  };
  return {
    before,
    prove: async sha => {
      const unready = before(sha);
      if (unready !== null) return { passed: false, reason: unready };
      const verdict = proveTree(dir, checks, gate);
      return verdict.passed ? { passed: true, passedOnRerun: [] } : { passed: false, reason: verdict.reason };
    },
  };
}

/** main on origin, as git in the repo dir sees it, so a test can stand in for it. */
export interface MainBranch {
  /** Fetches main and returns its sha on origin. */
  tip(): string;
  /** Whether `ancestor` is in `sha`'s history. */
  contains(sha: string, ancestor: string): boolean;
  /** The tree a fetched commit holds. */
  treeOf(sha: string): string;
}

/** main's tip that a head does not contain, and why that stops the merge. */
export interface MainMove {
  tip: string;
  reason: string;
}

/**
 * Merged, refused, moved past (main's tip is not in the head's history, before the merge or as GitHub merged: a
 * ship can rebase and go again, T2696), merged onto a main that moved between the last check and the merge
 * (GitHub's merge call cannot pin the base): main then holds a tree no check ran on, or merged with that check
 * unable to read main (#1452): the change landed, and only the comparison is left to do by hand.
 */
export type MergeResult =
  | { kind: 'merged'; pull: PullRequest; sha: string }
  | { kind: 'refused'; pull: PullRequest | null; reason: string }
  | ({ kind: 'moved'; pull: PullRequest | null } & MainMove)
  | { kind: 'drifted'; pull: PullRequest; sha: string; reason: string }
  | { kind: 'unchecked'; pull: PullRequest; sha: string; reason: string };

/** main's tip and why `head` cannot merge as checked, when that tip is not in its history; null when it is. */
function behindMain(main: MainBranch, { head, base, sha }: Pick<MergeRequest, 'head' | 'base' | 'sha'>, tip: string = main.tip()): MainMove | null {
  if (main.contains(sha, tip)) return null;
  return { tip, reason: `${base} moved to ${tip.slice(0, 7)}, which ${head} ${sha.slice(0, 7)} does not contain: rebase ${head} onto origin/${base}, push it and run merge again` };
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the drift check found once the merge landed: the checked tree, another one, or no answer from git. */
type Drift = { kind: 'same' } | { kind: 'drifted'; reason: string } | { kind: 'unread'; reason: string };

/** Whether main's merged tip holds the checked head's tree, another tree, or could not be read. */
function driftAfter(main: MainBranch, request: MergeRequest, merged: string): Drift {
  try {
    main.tip();
    if (main.treeOf(merged) === main.treeOf(request.sha)) return { kind: 'same' };
    return {
      kind: 'drifted',
      reason: `${request.base} moved just before the merge: ${merged.slice(0, 7)} is not the tree the checks passed on ${request.sha.slice(0, 7)}; check it (a plugin version bump may be lost) and ship a fix`,
    };
  } catch (error) {
    return { kind: 'unread', reason: `could not compare ${merged.slice(0, 7)} with the checked ${request.sha.slice(0, 7)}: ${messageOf(error)}` };
  }
}

/** A merge GitHub refuses for a rule set on the repo (required checks, branch protection), not for the change. */
const REPO_RULE = /required status check|protected branch|branch protection|repository rule/i;

/** GitHub's 405 when main moved between the last read and the merge call. */
const BASE_MODIFIED = /base branch was modified/i;

/** GitHub's 405 while an earlier call's merge of the same pull request is still landing (T3011). */
const MERGE_IN_PROGRESS = /merge already in progress/i;

/** How a merge GitHub says is already in progress is waited on: the clock, and how long and how often main is read. */
export interface Settle {
  waiter: Waiter;
  polling: Polling;
}

/**
 * A merge GitHub took but has not landed yet lands within seconds as a rule; three minutes covers a slow GitHub
 * without holding the ship slot long, and a read every 15 s costs one git fetch each.
 */
export const MERGE_SETTLE: Polling = { timeoutMs: 3 * 60_000, intervalMs: 15_000 };

/** The merge call's answer, or the failure that left GitHub's answer unknown. */
type MergeCall = MergeOutcome | { merged: 'unknown'; message: string };

function callMerge(gh: Gh, repo: string, pull: number, sha: string): MergeCall {
  try {
    return rebaseMerge(gh, repo, pull, sha);
  } catch (error) {
    // 405 not mergeable (protection, conflict) and 409 head moved come back as a gh failure.
    const message = messageOf(error);
    return GITHUB_REFUSAL.test(message) ? { merged: false, message } : { merged: 'unknown', message };
  }
}

/** main's tip when it moved past `checkedTip` onto the checked tree, which only this merge lands; null otherwise. */
function landedTip(main: MainBranch, sha: string, checkedTip: string, log: (line: string) => void): string | null {
  try {
    const tip = main.tip();
    return tip !== checkedTip && main.treeOf(tip) === main.treeOf(sha) ? tip : null;
  } catch (error) {
    log(`could not read main after the merge call: ${messageOf(error)}`);
    return null;
  }
}

/**
 * Rebase-merges the pull request pinned to the checked head. A call with no answer from GitHub may still have
 * merged (T2709: a 502 while main took the rebase and the pull request stayed open), so main is read: its new tip
 * holding the checked tree is the merge. Otherwise the call goes once more, still pinned, and main is read again
 * whatever it answers, since a late landing of the first call makes the second fail. A call GitHub answers with a
 * merge already in progress (T3011) is never repeated: main is read until it holds the checked tree, up to
 * `settle.polling.timeoutMs`.
 */
async function mergeOrLanded(gh: Gh, main: MainBranch, request: MergeRequest, pull: number, checkedTip: string, settle: Settle, log: (line: string) => void): Promise<MergeOutcome> {
  const landed = (failure: string): MergeOutcome | null => {
    const tip = landedTip(main, request.sha, checkedTip, log);
    if (tip === null) return null;
    log(`the merge call failed (${failure}), but ${request.base} moved to ${tip.slice(0, 7)} holding the checked tree: #${pull} merged; GitHub may show it open until its head is deleted`);
    return { merged: true, sha: tip };
  };
  const settled = async (call: MergeCall): Promise<MergeCall> => {
    if (call.merged !== false || !MERGE_IN_PROGRESS.test(call.message)) return call;
    const { waiter, polling } = settle;
    log(`GitHub says a merge of #${pull} is already in progress: reading ${request.base} every ${polling.intervalMs / 1000} s until it lands, never calling again`);
    const deadline = waiter.now() + polling.timeoutMs;
    for (let now = waiter.now(); now < deadline; now = waiter.now()) {
      await waiter.sleep(Math.min(polling.intervalMs, deadline - now));
      const tip = landed(call.message);
      if (tip !== null) return tip;
    }
    return { merged: false, message: `${call.message}; GitHub did not land it within ${polling.timeoutMs / 1000} s, so check #${pull} on GitHub before shipping again` };
  };
  const first = await settled(callMerge(gh, request.repo, pull, request.sha));
  if (first.merged !== 'unknown') return first;
  const late = landed(first.message);
  if (late !== null) return late;
  log(`the merge call failed (${first.message}) and ${request.base} does not hold the checked tree: trying once more`);
  const second = await settled(callMerge(gh, request.repo, pull, request.sha));
  if (second.merged === true) return second;
  const later = landed(second.message);
  if (later !== null) return later;
  if (second.merged === false) return second;
  return { merged: false, message: `${first.message}; again: ${second.message}; ${request.base} does not hold the checked tree, so check #${pull} on GitHub before shipping again` };
}

/** How a proven pull request lands on main: GitHub's merge call from here, or GitHub's merge queue (merge-queue.ts). */
export interface Landing {
  /** main's move that stops `request` landing as checked, read before its proof; null when none. */
  behind(request: MergeRequest): MainMove | null;
  /** Lands the proven pull request at `request.sha`, or says why it did not. */
  land(pull: PullRequest, request: MergeRequest, log: (line: string) => void): Promise<MergeResult>;
}

/**
 * GitHub's merge call from here, pinned to the checked head: main read once more after the proof, as it may have
 * moved while the checks ran, then the merge, then the tree main holds compared with the checked one.
 */
export function directLanding(gh: Gh, main: MainBranch, settle: Settle): Landing {
  return {
    behind: request => behindMain(main, request),
    land: async (pull, request, log) => {
      const checkedTip = main.tip();
      const moved = behindMain(main, request, checkedTip);
      if (moved !== null) return { kind: 'moved', pull, ...moved };
      const merged = await mergeOrLanded(gh, main, request, pull.number, checkedTip, settle, log);
      if (!merged.merged) {
        // Read main only for this answer: it names main's move, and the head is then simply behind it.
        const raced = BASE_MODIFIED.test(merged.message) ? behindMain(main, request) : null;
        if (raced !== null) return { kind: 'moved', pull, ...raced };
        const rule = REPO_RULE.test(merged.message) ? " (a rule set on the repo, not the change: changing it is the repo owner's call, so report it and stop)" : '';
        return { kind: 'refused', pull, reason: `GitHub refused the merge: ${merged.message}${rule}` };
      }
      const drift = driftAfter(main, request, merged.sha);
      switch (drift.kind) {
        case 'same':
          return { kind: 'merged', pull, sha: merged.sha };
        case 'drifted':
          return { kind: 'drifted', pull, sha: merged.sha, reason: drift.reason };
        case 'unread':
          return { kind: 'unchecked', pull, sha: merged.sha, reason: drift.reason };
      }
    },
  };
}

/**
 * GitHub moves a pull request's head to a push within seconds as a rule, yet once kept the old head after a merge's
 * own catch-up push had landed (T5611); two minutes, read every 10 s, covers the lag without holding the ship slot long.
 */
export const PULL_HEAD_SETTLE: Polling = { timeoutMs: 2 * 60_000, intervalMs: 10_000 };

/**
 * The open pull request once its head is the pushed `request.sha`, read again until `settle.polling.timeoutMs`; else
 * the refusal. The branch on origin is already at the sha (the merge checks it before), so a head that stays behind
 * is GitHub's lag, not a missing push: the refusal names that and the fix.
 */
async function pullAtHead(gh: Gh, request: MergeRequest, pull: PullRequest, settle: Settle, log: (line: string) => void): Promise<PullRequest | string> {
  const { repo, head, base, sha } = request;
  const { waiter, polling } = settle;
  log(`pull request #${pull.number} is at ${pull.headSha.slice(0, 7)}, not the pushed ${head} ${sha.slice(0, 7)}: reading it every ${polling.intervalMs / 1000} s until GitHub moves it`);
  let seen = pull.headSha;
  const deadline = waiter.now() + polling.timeoutMs;
  for (let now = waiter.now(); now < deadline; now = waiter.now()) {
    await waiter.sleep(Math.min(polling.intervalMs, deadline - now));
    const again = findOpenPull(gh, repo, head, base);
    if (again === null) return `pull request #${pull.number} from ${head} is no longer open: open it again, then run merge again`;
    if (again.headSha === sha) return again;
    seen = again.headSha;
  }
  return `the pull request head ${seen.slice(0, 7)} is still not the pushed ${head} ${sha.slice(0, 7)} after ${polling.timeoutMs / 1000} s: GitHub did not move #${pull.number} to the branch's head; close and reopen #${pull.number} on GitHub, or push ${head} again, then run merge again`;
}

/**
 * Why a merge finding no open pull request for its head may not open one, or null when it may: the release pull request
 * only its tool opens, and a note that lacks a template section, links no issue or states no reach opens nothing. One
 * already open merges with these as warning lines, so no queued merge breaks (T3058).
 */
export function unopenedRefusal(request: Pick<MergeRequest, 'head' | 'base' | 'opens' | 'lacks' | 'unlinked' | 'reachRefused'>): string | null {
  if (!request.opens) return `no open pull request from ${request.head} into ${request.base}: the release tool opens it, never a merge`;
  if (request.lacks !== null) return lackingSections(request.lacks);
  return request.unlinked ?? request.reachRefused;
}

export async function mergeThroughPull(
  request: MergeRequest,
  gh: Gh,
  main: MainBranch,
  proof: Proof,
  log: (line: string) => void,
  supersede: Supersede,
  landing: Landing,
  headSettle: Settle,
  status: StepStatus = NO_STEP_STATUS,
): Promise<MergeResult> {
  const { repo, head, base, sha } = request;
  const stale = landing.behind(request);
  if (stale !== null) return { kind: 'moved', pull: null, ...stale };
  const unready = proof.before(sha);
  if (unready !== null) return { kind: 'refused', pull: null, reason: unready };
  const found = findOpenPull(gh, repo, head, base);
  const unopened = found === null ? unopenedRefusal(request) : null;
  if (unopened !== null) return { kind: 'refused', pull: null, reason: unopened };
  const pull = found ?? openPull(gh, repo, head, base, request.title, request.body);
  log(`${found === null ? 'opened' : 'found'} pull request #${pull.number} ${pull.url}`);
  if (found !== null && request.lacks !== null) log(`warning: pull request #${pull.number} lacks ${request.lacks}, which this repo's template asks for: add it to its text`);
  if (found !== null && request.unlinked !== null) log(`warning: pull request #${pull.number}: ${request.unlinked}`);
  if (found !== null && request.reachRefused !== null) log(`warning: pull request #${pull.number}: ${request.reachRefused}`);
  const atHead = pull.headSha === sha ? pull : await pullAtHead(gh, request, pull, headSettle, log);
  if (typeof atHead === 'string') return { kind: 'refused', pull, reason: atHead };
  labelPull(gh, repo, atHead.number, request.labels, log);
  // Before the checks, which may run long: the earlier pushes' pull requests stop asking for review now (T4780). The
  // release pull request has no earlier pushes: its tool rewrites one head.
  if (request.opens) supersede(atHead);
  status.pull(atHead);

  const proven = await proof.prove(sha, log);
  if (!proven.passed) return { kind: 'refused', pull: atHead, reason: proven.reason };
  if (proven.passedOnRerun.length > 0) flakesNoted(gh, repo, atHead.number, proven.passedOnRerun, log);
  return landing.land(atHead, request, log);
}

/**
 * Names the checks that passed only on a re-run, in the log and on the pull request, so each flake is seen and fixed
 * rather than re-run for good (T2998). A comment that fails is logged: it never stops a proven merge.
 */
function flakesNoted(gh: Gh, repo: string, pull: number, names: readonly string[], log: (line: string) => void): void {
  log(`passed only on a re-run: ${names.join(', ')}; each is a flake to fix, not to re-run for good`);
  try {
    commentOnPull(gh, repo, pull, `Proven after a re-run: ${names.map(name => `\`${name}\``).join(', ')} failed on the first attempt and passed on the second. Each is a flaky check to fix.`);
  } catch (error) {
    log(`could not comment on #${pull}: ${messageOf(error)}`);
  }
}

/** git's refusal of a fetch whose remote ref another fetch of the same repo (another worktree) moved under it. */
const REF_RACE = /incorrect old value provided|cannot lock ref/i;

/** main on origin through git in the repo dir. */
export function mainBranchOf(git: MergeDeps['git'], main: string): MainBranch {
  const fetchMain = (): void => {
    try {
      git('fetch', '--quiet', 'origin', main);
    } catch (error) {
      // The other fetch already moved the ref, so one more fetch reads it (#1452); any other failure stands.
      if (!REF_RACE.test(messageOf(error))) throw error;
      git('fetch', '--quiet', 'origin', main);
    }
  };
  return {
    tip: () => {
      fetchMain();
      return git('rev-parse', `refs/remotes/origin/${main}`);
    },
    contains: (sha, ancestor) => git('merge-base', sha, ancestor) === ancestor,
    treeOf: sha => git('rev-parse', `${sha}^{tree}`),
  };
}

export interface MergeArgs {
  dir: string;
  /** The branch to merge; null means the one checked out in the repo dir. */
  head: string | null;
  timeoutMin: number;
  intervalS: number;
  /** A Markdown file whose text opens the body of a pull request the merge opens (a gap, a follow-up); null for none. */
  noteFile: string | null;
  /** The head sha the caller's approver approved (T2788); a merge of any other head is refused. */
  approved: string | null;
  /**
   * The release task (`T<id>`) on whose approval the repo's release pull request merges (`--release`, T4645); null for
   * a change branch, cleared on the task its name holds.
   */
  release: string | null;
  /**
   * `--preflight` (T6679): judge what the merge would refuse before it needs the host (the pushed head, the note, the
   * approval) and exit, merging nothing; a queue runs it before the host-lock wait, so a bad note fails at once.
   */
  preflight: boolean;
}

export function parseArgs(argv: readonly string[]): MergeArgs {
  const usage = 'usage: ship.ts merge <repo dir> [--head <branch> | --release <task>] [--approved <sha>] [--timeout-min <n>] [--interval-s <n>] [--note-file <path>] [--preflight]';
  const [dir, ...flags] = argv;
  if (dir === undefined || dir.startsWith('--')) throw new Error(usage);
  // The one switch, taken out wherever it stands, so every other flag keeps its value after it.
  const rest = flags.filter(flag => flag !== '--preflight');
  const parsed: MergeArgs = { dir, head: null, timeoutMin: 45, intervalS: 60, noteFile: null, approved: null, release: null, preflight: rest.length < flags.length };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) throw new Error(`${flag ?? ''} needs a value`);
    if (flag === '--head' && /^[\w./-]+$/.test(value)) parsed.head = value;
    else if (flag === '--timeout-min' && /^\d+$/.test(value) && Number(value) > 0) parsed.timeoutMin = Number(value);
    else if (flag === '--interval-s' && /^\d+$/.test(value) && Number(value) > 0) parsed.intervalS = Number(value);
    else if (flag === '--note-file' && !value.startsWith('--')) parsed.noteFile = value;
    else if (flag === '--approved' && APPROVED_SHA.test(value)) parsed.approved = value;
    else if (flag === '--release' && /^T\d+$/.test(value)) parsed.release = value;
    else throw new Error(`${usage} (got ${flag} ${value})`);
  }
  if (parsed.release !== null && parsed.head !== null) throw new Error(`${usage} (--release merges the branch repos.json names for the release pull request, so it takes no --head)`);
  if (parsed.release !== null && parsed.noteFile !== null) throw new Error(`${usage} (--release opens no pull request, so it takes no --note-file)`);
  return parsed;
}

/** Why no pull request opens on a note lacking the template's `lacks` sections (missingSections). */
export const lackingSections = (lacks: string): string => `the pull request would lack ${lacks}, which this repo's template asks for: write it in a --note-file and ship again`;

/** The PR body: the note when there is one, the commits it ships, then the attribution line. */
export function pullBody(subjects: readonly string[], note: string | null = null, limit = 60): string {
  const shown = subjects.slice(0, limit).map(subject => `- ${subject}`);
  if (subjects.length > limit) shown.push(`- … and ${subjects.length - limit} more`);
  const opening = note === null || note.trim() === '' ? [] : [note.trim(), '', '## Commits'];
  return [...opening, ...shown, '', '🤖 Generated with [Claude Code](https://claude.com/claude-code)'].join('\n');
}

/**
 * The host share of the queued step a merge runs in (`teamrig step-away` and `step-back`, T3336). On the `ci` gate the
 * merge only waits on GitHub, so it sets the share aside and the host's one ship slot goes to the next step in line.
 */
export interface StepShare {
  /** Sets the step's share aside; false when it keeps it (no queued step, a step holding the whole host, a failure). */
  away(): Promise<boolean>;
  /**
   * Takes the share back in its turn before local work (a catch-up, the local gate); null once held, a share it never
   * set aside included, as teamrig step-back answers NONE then, else why not. `small` asks for a small share of the
   * host instead of the whole of it, for work that runs no heavy check (lightCatchUp, T8501).
   */
  back(small?: boolean): Promise<string | null>;
}

/** The step's share through the CLI `runCli` runs; nothing outside a queued step ($TEAMRIG_HOST_LOCK unset). */
export function stepShareOf(env: Readonly<Record<string, string | undefined>>, runCli: (args: readonly string[]) => Promise<number>): StepShare {
  const queued = (env[ENV.hostLock] ?? '').trim() !== '';
  return {
    away: async () => queued && (await runCli(['step-away'])) === 0,
    back: async (small = false) => {
      if (!queued) return null;
      const code = await runCli(['step-back', ...(small ? ['--small'] : [])]);
      return code === 0 ? null : `teamrig step-back exited ${code}`;
    },
  };
}

/**
 * `share` with this process at normal priority while it holds the share after a `back`, and lowered again once it is
 * set aside. A queued step runs below normal, and what it starts inherits that: on a full CPU the replay's git, a second
 * at normal, took a minute a commit while every other step waited for the host the merge held (T8187). The merge lowers
 * itself only once its share is away, so one that keeps its share goes on at normal. A step that held the host from its
 * start stays low until its first `back`: until then it only reads. POSIX raises no process without privilege, so there
 * the merge stays at its step's priority.
 */
export function promptWhileHeld(share: StepShare, priorities: Priorities = NODE_PRIORITIES, pid: number = process.pid): StepShare {
  return {
    away: async () => {
      const away = await share.away();
      if (away) lowerStep(priorities, pid);
      return away;
    },
    back: async small => {
      const lost = await share.back(small);
      if (lost === null) raiseToNormal(priorities, pid);
      return lost;
    },
  };
}

/**
 * `share` with the merge's landing turn given up while `back` waits in the host line, and taken again once it ends: a
 * merge that waits for the host cannot land, so it holds no other merge meanwhile (landing-turn.ts, T8230).
 */
function asideInLine(share: StepShare, turn: LandingTurn): StepShare {
  return {
    away: () => share.away(),
    back: async small => {
      turn.stepAside();
      try {
        return await share.back(small);
      } finally {
        turn.stepIn();
      }
    },
  };
}

/**
 * `given` with the time the merge spends waiting on others added up in `waitedMs`: in the host line for its share, for
 * its landing turn behind older merges, and for a runner while its unfinished checks are all queued (T8230). The waits
 * never nest, so no time counts twice.
 */
function apartFromMerge(given: MergeDeps): { readonly deps: MergeDeps; readonly waitedMs: () => number } {
  const { waiter, turn } = given;
  const share = asideInLine(given.share, turn);
  let waited = 0;
  const apart = async <T>(wait: () => Promise<T>): Promise<T> => {
    const from = waiter.now();
    try {
      return await wait();
    } finally {
      waited += waiter.now() - from;
    }
  };
  return {
    deps: {
      ...given,
      share: { away: () => share.away(), back: small => apart(() => share.back(small)) },
      turn: { ...turn, wait: (log, ask) => apart(() => turn.wait(log, ask)) },
      waiter: {
        now: () => waiter.now(),
        sleep: (ms, waitsFor) => (waitsFor === 'runner' ? apart(() => waiter.sleep(ms, waitsFor)) : waiter.sleep(ms)),
      },
    },
    waitedMs: () => waited,
  };
}

/**
 * `share` asked to be set aside once per hold: a second `away` with no `back` between answers as the first did, with
 * no second `teamrig step-away`. runMerge sets the share aside as a catch-up's push ends, and the ci gate's proof asks
 * again as it starts (T8187).
 */
function askedOnce(share: StepShare): StepShare {
  let asked: Promise<boolean> | null = null;
  return {
    away: () => (asked ??= share.away()),
    back: small => {
      asked = null;
      return share.back(small);
    },
  };
}

/**
 * The landing turn, then the step's host share, both held for a catch-up: null, or why the share was not taken back.
 * Only the turn's holder catches up, so main never moves past a second merge's CI run (T8332). A merge waits for the
 * turn with its share set aside, and one that lost the turn while it waited in the host line waits for it again.
 * `task` is the one whose change it merges, which the front orders by; `small` is the share it asks back.
 */
async function turnThenShare(deps: Pick<MergeDeps, 'turn' | 'share' | 'out'>, task: string | null, small: boolean): Promise<string | null> {
  const { turn, share, out } = deps;
  for (;;) {
    if (!turn.held()) {
      const away = await share.away();
      await turn.wait(out, { task, current: () => !away });
    }
    const lost = await share.back(small);
    if (lost !== null || turn.held()) return lost;
  }
}

/**
 * The merge queue route's proof with the step's host share set aside as it starts, when runMerge has not already: from
 * its wait on GitHub's checks to the landing, no local work needs the host's ship slot. A head already behind main is turned
 * back before it.
 */
function awayDuring(proof: Proof, share: StepShare): Proof {
  return {
    before: sha => proof.before(sha),
    prove: async (sha, log) => {
      await share.away();
      return proof.prove(sha, log);
    },
  };
}

/**
 * The ci gate's proof, then the merge's turn: a head whose checks passed waits for the merges before it to land, so it
 * reads main once after them and is caught up once, not once for each (T4196). `current` says whether a sha holds main
 * as origin has it: such a head lands past merges that must still catch up (T8332). It is asked at each look at the line,
 * so a main it cannot read, as when one fetch fails, only keeps the head in line, and is told once per reason.
 *
 * The step's share is set aside as the proof starts, as awayDuring does. A merge that keeps it (a step holding the whole
 * host, or no queued step) goes past a holder that is aside: that one may wait for the very host this merge holds.
 */
function inTurn(proof: Proof, turn: LandingTurn, share: StepShare, task: TurnAsk['task'], current: (sha: string) => boolean): Proof {
  return {
    before: sha => proof.before(sha),
    prove: async (sha, log) => {
      const away = await share.away();
      turn.proving();
      const proven = await proof.prove(sha, log);
      let told = '';
      const holdsMain = (): boolean => {
        if (!away) return true;
        try {
          return current(sha);
        } catch (error) {
          const reason = messageOf(error);
          if (reason !== told) log(`could not read whether ${sha.slice(0, 7)} holds main, so it keeps its place in line: ${reason}`);
          told = reason;
          return false;
        }
      };
      if (proven.passed) await turn.wait(log, { task, current: holdsMain });
      return proven;
    },
  };
}

/** The CLI of the checkout this tool runs from (main's current code, T3223), its lines going to the step's log. */
const OWN_CLI = join(import.meta.dirname, '..', '..', 'src', 'cli', 'main.ts');

function runOwnCli(args: readonly string[]): Promise<number> {
  return new Promise(settle => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', OWN_CLI, ...args], { stdio: 'inherit', windowsHide: true });
    child.on('error', () => settle(1));
    child.on('exit', code => settle(code ?? 1));
  });
}

/**
 * The `## <name>` sections the repo's profile asks for that a note lacks, named (`## Reach, ## Tests`); null when it
 * holds each.
 */
export function missingSections(note: string | null, sections: readonly string[]): string | null {
  const headings = new Set((note ?? '').split('\n').map(line => /^##\s+(.+?)\s*$/.exec(line)?.[1]).filter(name => name !== undefined));
  const missing = sections.filter(name => !headings.has(name));
  if (missing.length === 0) return null;
  return missing.map(name => `## ${name}`).join(', ');
}

/** The files the head changes against main's merge base, which the reach check reads for tooling (reach.ts). */
export function changedFiles(git: (...args: string[]) => string, main: string, sha: string): string[] {
  return git('diff', '--name-only', `refs/remotes/origin/${main}...${sha}`).split('\n').filter(line => line !== '');
}

/** What the command reaches outside itself, so a test can stand in for each. */
export interface MergeDeps {
  /** Runs git in the repo dir and returns its trimmed stdout; throws when git fails. */
  git: (...args: string[]) => string;
  profiles: ReadonlyMap<string, RepoProfile>;
  credential: () => Credential;
  ghFor: (token: string) => Gh;
  /** GitHub check polling, for a repo whose gate is `ci`. */
  waiter: Waiter;
  /** The repo dir's files and processes, for a repo whose gate is `local`. */
  gate: GateDeps;
  /** Why the change from main (`base`) to `tip` may not merge for a renamed command a consumer still calls, or null. */
  renamedCallers: (base: string, tip: string, repo: string) => string | null;
  /** After a head merged: deletes it, its task's leftovers and its task's closed heads on origin (leftovers.ts); never throws. */
  sweep: (merged: MergedHead, profile: RepoProfile, gh: Gh) => void;
  /** Whether the caller may merge the branch at its head on the approval it names (approval.ts, T2788). */
  clearMerge: ClearMerge;
  /** Whether the caller may merge the release pull request's head on the approval of the release task it names (T4645). */
  clearTaskMerge: ClearTaskMerge;
  /** Why the release pull request's head at `sha` holds more than a release, or null when it holds only that (release-pull.ts). */
  releaseRefusal: (profile: RepoProfile, release: ReleasePull, sha: string) => string | null;
  /** A head main moved past, rebased onto main's tip and pushed as a new branch when its diff stays the same (catch-up.ts). */
  catchUp: (request: CatchUpRequest) => CatchUp;
  /** The release pull request's head main moved past only by commits its changelog hides, rebased and pushed (release-catch-up.ts, T5055). */
  releaseCatchUp: (request: ReleaseCatchUpRequest) => CatchUp;
  /** The release pull request's head whose runs GitHub holds for approval, rebased onto main and pushed again (release-catch-up.ts, T5915). */
  releaseRepush: (request: HeldReleaseRequest) => CatchUp;
  /** The work commits `rev` carries over origin's main, with their patch ids (approval.ts `workCommitsOf`). */
  workOf: (rev: string) => readonly WorkCommit[];
  /** `rev`'s leading work commits whose patch origin's main carries under another sha: a parent that merged first (work-commits.ts `landedRun`). */
  landedOf: (rev: string) => readonly WorkCommit[];
  /** The register's task of a head branch, which dresses its pull request (pull-task.ts, T4796). */
  pullTask: PullTaskRead;
  /** The queued step's host share, set aside while the merge waits on GitHub (T3336). */
  share: StepShare;
  /** This merge's place in the repo's line: once its checks pass, it waits for older merges to land (landing-turn.ts, T4196). */
  turn: LandingTurn;
  /** The scrub's generic rules and the repo's private denylist, or why they cannot be loaded (scrub/run.ts, T3442). */
  scrubRules: () => Promise<readonly ScrubRule[] | string>;
  /** Where the merge of a head in a repo writes its pull request and checks for `teamrig queue --json` (step-status.ts). */
  stepStatus: (repo: string, head: string) => StepStatus;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** The branch checked out in the repo dir; a detached HEAD has none. */
function checkedOutBranch(git: MergeDeps['git']): string {
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch === 'HEAD') throw new Error('the repo dir has a detached HEAD: pass --head <branch>');
  return branch;
}

/** How a merge run ended: its exit code once it said why, or main moved past the head and nothing was said yet. */
export type MergeExit = { kind: 'done'; code: number } | ({ kind: 'moved' } & MainMove);

const done = (code: number): MergeExit => ({ kind: 'done', code });

/** A release head whose `pull_request` runs GitHub holds for a maintainer's approval, with their links (T5915). */
interface HeldHead {
  readonly kind: 'held';
  readonly sha: string;
  readonly runs: readonly string[];
}

/** How one merge run ended: a MergeExit, or a release head whose runs are held, which runMerge pushes again. */
export type RunExit = MergeExit | HeldHead;

/**
 * Why the merge of `head` at `sha` may not go on, or null when it may. Checked once the head is pushed, before any
 * credential is read or pull request opened.
 */
export type MergeGate = (head: string, sha: string) => Promise<string | null>;

/** The gate of a ship's own merge: the ship cleared the head and checked its change before it pushed (ship-commits.ts). */
const CLEARED_BY_SHIP: MergeGate = () => Promise.resolve(null);

/**
 * The gate of `ship.ts merge`: the caller's clearance of the first head on the approval `args` names. runMerge calls
 * it again only for a head catch-up.ts made from that cleared head, so that head merges on the first one's clearance
 * when it carries the cleared head's work commits patch for patch (a rebase onto main's tip, nothing else): the
 * approval names the first sha, and asking again for a sha nobody could approve beforehand would stop every caught-up
 * merge (T2809). The catch-up rebases the branch as it is then, so a commit added to it while the merge waited is
 * refused, not merged on the old approval (T4710). A refused first head never reaches a catch-up, since mergeRun
 * returns its refusal as done.
 *
 * A first head that is not the approved one clears on that approval only as its rebase, the same work commits patch
 * for patch (approval.ts `approvedRebase`, as `ship.ts --merge` reads it): a run again on the head an earlier run's
 * catch-up pushed, after GitHub failed that run's merge call, needs no new approval (#1450), while a commit added on
 * top of it is refused.
 */
function approvalGate(args: MergeArgs, deps: MergeDeps): MergeGate {
  let cleared: { head: string; sha: string; by: string } | null = null;
  return async (head, sha) => {
    if (cleared !== null) {
      const caught = approvedRebase((gitArgs) => deps.git(...gitArgs), deps, cleared.sha, sha);
      if (caught.kind !== 'rebased') return `${caught.reason}. Ask for approval of the new head, naming it`;
      deps.out(`merge of ${head} ${sha.slice(0, 9)}: caught up from ${cleared.head} ${cleared.sha.slice(0, 9)}, ${cleared.by}`);
      return null;
    }
    const rebase = args.approved === null || sha.startsWith(args.approved) ? null : approvedRebase((gitArgs) => deps.git(...gitArgs), deps, args.approved, sha);
    if (rebase !== null && rebase.kind !== 'rebased') {
      return rebase.kind === 'differs' ? `${rebase.reason}. Ask for approval of the new head, naming it` : rebase.reason;
    }
    const clearance = await deps.clearMerge(head, rebase === null ? sha : rebase.approved, args.approved);
    if (clearance.kind === 'refused') return clearance.reason;
    const by = clearanceText(clearance);
    const carried = rebase === null ? '' : `carries the approved ${rebase.approved.slice(0, 9)}'s ${rebase.work} work commit(s), patch for patch, `;
    deps.out(`merge of ${head} ${sha.slice(0, 9)}: ${carried}${by}`);
    cleared = { head, sha, by };
    return null;
  };
}

/** The gate of `ship.ts merge --release`, with the head it last cleared and the caught-up head it lets through on that. */
interface ReleaseGate {
  readonly gate: MergeGate;
  /** The release head's sha the gate last let through, which a catch-up leases on; null before any. */
  cleared(): string | null;
  /** Lets `sha`, the cleared head caught up by release-catch-up.ts, through on the cleared head's approval. */
  carry(sha: string): void;
}

/**
 * The gate of `ship.ts merge --release` (T4645): the caller's clearance of the release pull request's head on the
 * approval of the release task `task`, since the branch the release tool names names no task. A head runMerge caught
 * up from the cleared one (release-catch-up.ts: the same diff rebased onto main, T5055) passes on that clearance.
 *
 * Any other head, one the release tool wrote again on a newer main among them, clears on the approval of the head
 * `--approved` names when both hold only a release (T5117, owner order 11-22): mergeRun refused the live head
 * otherwise before this gate, and `approvedRelease` holds the approved one to the same check. The release tool writes
 * a release from commit subjects main already merged, so a new version and notes on a newer main need no new round.
 */
function releaseGate(task: string, args: MergeArgs, deps: MergeDeps): ReleaseGate {
  let cleared: { sha: string; by: string } | null = null;
  let carried: string | null = null;
  return {
    gate: async (head, sha) => {
      if (cleared !== null && sha === carried) {
        deps.out(`merge of the release pull request ${head} ${sha.slice(0, 9)}: caught up from ${cleared.sha.slice(0, 9)}, ${cleared.by} on ${task}`);
        cleared = { sha, by: cleared.by };
        return null;
      }
      const approved = args.approved === null || sha.startsWith(args.approved) ? null : approvedRelease(deps, args.approved);
      if (approved !== null && approved.kind === 'refused') return approved.reason;
      const clearance = await deps.clearTaskMerge(task, approved === null ? sha : approved.sha, args.approved);
      if (clearance.kind === 'refused') return clearance.reason;
      const by = clearanceText(clearance);
      const carries = approved === null ? '' : `carries the approved ${approved.sha.slice(0, 9)}, both heads only a release, `;
      deps.out(`merge of the release pull request ${head} ${sha.slice(0, 9)}: ${carries}${by} on ${task}`);
      cleared = { sha, by };
      return null;
    },
    cleared: () => cleared?.sha ?? null,
    carry: sha => {
      carried = sha;
    },
  };
}

/** The release head `--approved` names, read in full, or why an approval of it cannot carry to another head. */
type ApprovedRelease = { readonly kind: 'release'; readonly sha: string } | { readonly kind: 'refused'; readonly reason: string };

const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * The release head `approved` names, when it holds only a release (release-pull.ts, as the live head was held to): the
 * commit as this repo has it, else fetched from origin by its full sha, since the release tool's push of a newer head
 * leaves the approved one on no branch. Refused when it cannot be read or holds more than a release.
 */
function approvedRelease(deps: MergeDeps, approved: string): ApprovedRelease {
  const commitOf = (): string | null => {
    try {
      return deps.git('rev-parse', '--verify', '--quiet', `${approved}^{commit}`);
    } catch {
      return null;
    }
  };
  let sha = commitOf();
  if (sha === null && FULL_SHA.test(approved)) {
    try {
      deps.git('fetch', '--quiet', 'origin', approved);
    } catch {
      // Not on origin either: refused below, as an unknown sha.
    }
    sha = commitOf();
  }
  if (sha === null) {
    return { kind: 'refused', reason: `--approved ${approved} is not the release head, nor a commit here or on origin to carry its approval from: give the approved head's full sha` };
  }
  const profile = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  // mergeRun's releaseHead refused a repo with no release pull request before any gate ran.
  if (profile.release === null) throw new Error('the release gate ran for a repo that lists no release pull request');
  const refusal = deps.releaseRefusal(profile, profile.release, sha);
  if (refusal !== null) return { kind: 'refused', reason: `the approved ${sha.slice(0, 9)} holds more than a release, so its approval carries to no other head: ${refusal}` };
  return { kind: 'release', sha };
}

/**
 * The move with main's tip as it is now: main goes on moving while a merge waits in the host line for its share, and a
 * catch-up onto the tip read before that wait is behind main again at once, for one more wait and one more CI run
 * (T8230). The move in hand stands when main cannot be read.
 */
function ontoNewestMain(deps: MergeDeps, move: MainMove): MainMove {
  const { main } = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  try {
    return { ...move, tip: mainBranchOf(deps.git, main).tip() };
  } catch (error) {
    deps.out(`could not read ${main} again before the catch-up, which goes onto ${move.tip.slice(0, 7)}: ${messageOf(error)}`);
    return move;
  }
}

/** Catches up the release head `gate` cleared onto main's tip `move` names (release-catch-up.ts, T5055). */
function catchUpReleaseHead(deps: MergeDeps, gate: ReleaseGate, move: MainMove): CatchUp {
  const profile = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  const sha = gate.cleared();
  // mergeRun reads the release head and clears it before it reads any move of main.
  if (profile.release === null || sha === null) throw new Error('main moved past a release head that was never read and cleared');
  return deps.releaseCatchUp({ head: profile.release.head, sha, tip: move.tip, main: profile.main });
}

/**
 * Pushes the release head `held` names again, rebased onto main's tip, so runs this merge's credentials start replace
 * the ones GitHub holds (release-catch-up.ts `repushHeldRelease`, T5915). A head this run pushed itself and still held
 * is refused with its runs' links: a second push would be held the same way.
 */
function repushReleaseHead(deps: MergeDeps, held: HeldHead, pushed: ReadonlySet<string>): CatchUp {
  const links = held.runs.join(', ');
  if (pushed.has(held.sha)) {
    return { kind: 'refused', reason: `the release pull request's head ${held.sha.slice(0, 7)}, which this merge pushed, still has runs waiting for a maintainer's approval: ${links}` };
  }
  const profile = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  // mergeRun reads held runs only for a release head, after releaseHead refused a repo that lists none.
  if (profile.release === null) throw new Error('held runs were read for a repo that lists no release pull request');
  const tip = deps.git('rev-parse', `refs/remotes/origin/${profile.main}`);
  return deps.releaseRepush({ head: profile.release.head, sha: held.sha, tip, main: profile.main, held: held.runs });
}

/** How a head lands: by GitHub's merge queue, or by a direct merge once GitHub's checks (`ci`) or this host's (`local`) passed. */
type LandingRoute = 'queue' | RepoProfile['gate'];

/** The route of the head `args` names: a release pull request may need the queue where the repo's own ones do not (T5853). */
function landingRouteOf(args: MergeArgs, profile: RepoProfile): LandingRoute {
  return profile.queue || (args.release !== null && profile.release?.queue === true) ? 'queue' : profile.gate;
}

/** Whether a head `args` names takes the landing turn: the queue orders its own landings, and the local gate runs on this host's share. */
function takesTurn(args: MergeArgs, deps: MergeDeps): boolean {
  return landingRouteOf(args, profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')))) === 'ci';
}

/** The task whose change `args` merges from `head`: the release task, else the one the branch names. */
function mergedTaskOf(args: MergeArgs, head: string): string | null {
  return args.release ?? taskOfBranch(head);
}

/**
 * Whether a catch-up of the head `args` names fits a small share of the host (T8501): its push runs the short checks
 * only, as the repo leaves the rest to required CI (`"mergeChecks": "changed"`), and its diff changes no gate path, whose
 * push also runs the witness specs. The build's inputs are all gate paths, so an empty answer means no build and no
 * plugin tests either. A release is caught up on another branch by another tool, so it takes the whole host, as does a
 * diff that cannot be read.
 */
function lightCatchUp(args: MergeArgs, deps: MergeDeps): boolean {
  if (args.release !== null) return false;
  const { main, mergeChecks } = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  if (mergeChecks !== 'changed') return false;
  const head = args.head ?? checkedOutBranch(deps.git);
  try {
    // Both sides of a rename: a file moved out of a gate path changes the gate too.
    const changed = deps.git('diff', '--name-only', '--no-renames', `refs/remotes/origin/${main}...refs/heads/${head}`);
    return gateChanges(changed.split('\n')).length === 0;
  } catch (error) {
    deps.out(`could not read what ${head} changes, so its catch-up takes the whole host: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Takes what a catch-up of the head `args` names needs: its landing turn where it takes one, and its host share. */
function readyToCatchUp(args: MergeArgs, deps: MergeDeps): Promise<string | null> {
  const small = lightCatchUp(args, deps);
  return takesTurn(args, deps) ? turnThenShare(deps, mergedTaskOf(args, args.head ?? checkedOutBranch(deps.git)), small) : deps.share.back(small);
}

/**
 * Sets the step's host share aside as soon as a catch-up's push of `head` at `sha` ended, since the reads before the
 * checks' wait need no host and held it for minutes on a loaded one (T8187). When main moved past the pushed head
 * meanwhile, the share is kept, as the next catch-up would only wait in line for it again, and the move is returned.
 * The queue takes a head behind main, so it reads no main; the local gate's checks run here, so it keeps the share.
 */
async function awayOncePushed(args: MergeArgs, deps: MergeDeps, head: string, sha: string): Promise<MainMove | null> {
  const profile = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  const route = landingRouteOf(args, profile);
  if (route === 'local') return null;
  const move = route === 'queue' ? null : behindMain(mainBranchOf(deps.git, profile.main), { head, base: profile.main, sha });
  if (move === null) await deps.share.away();
  return move;
}

/** Catches up the change branch `args` merges onto main's tip `move` names (catch-up.ts, T2809). */
function catchUpChangeHead(args: MergeArgs, deps: MergeDeps, move: MainMove): CatchUp {
  // The checkout has not changed since the run read it, and a catch-up that main moved past put it back.
  const head = args.head ?? checkedOutBranch(deps.git);
  const { main, regenerated } = profileFor(deps.profiles, slugOf(deps.git('remote', 'get-url', 'origin')));
  return deps.catchUp({ head, tip: move.tip, main, regenerated });
}

/**
 * How long, on its own time, a `ship.ts merge` goes on catching up a head main keeps moving past (T5134). No count of
 * moves stops it: each catch-up goes on only clean and with the same patches (catch-up.ts refuses any other), so a
 * move costs a CI run, never the approval, and a busy evening moved main past healthy merges more than any fixed count
 * allowed (T5027, T4916 refused at 3 on 11-22). Only a main that never stops moving reaches three hours. The waits on
 * others are left out, as they say nothing of main: the one in the host line for its share, which refused merges at
 * their second move (T8152), the one for its landing turn behind older merges, and the one for a GitHub runner while
 * its checks are only queued (T8230).
 */
export const MERGE_MOVING_MS = 3 * 60 * 60_000;

/**
 * `ship.ts merge` as a command. A merge waits in the queue behind other heavy steps, often past another merge, so a
 * head main moved past is caught up (catch-up.ts: rebased onto main in place when clean with the same diff, pushed
 * to the same branch and pull request with a lease) and merged; anything else main's move does is refused (T2809). Main may also move while a
 * catch-up's push runs its gate, as another merge whose share was set aside for its CI wait lands (T3336): that head
 * is caught up again on the new tip, which raises the plugin version again (T4131). On the ci gate a merge takes the
 * repo's landing turn before it catches up and keeps it until it lands (landing-turn.ts), so the merges ahead of it
 * cost it one catch-up, not one each (T4196, T8332). It goes on
 * for every clean move until MERGE_MOVING_MS of its own time, then refuses at the next one (T5134). A ship's own merge
 * (mergeBranch) gets the move back instead and goes again from its plan (T2696).
 */
export async function runMerge(args: MergeArgs, given: MergeDeps): Promise<number> {
  if (args.preflight) return preflightRun(args, given);
  const own = apartFromMerge({ ...given, share: askedOnce(given.share) });
  const { deps } = own;
  let current = args;
  const release = args.release === null ? null : releaseGate(args.release, args, deps);
  const gate = release === null ? approvalGate(args, deps) : release.gate;
  const started = deps.waiter.now();
  let move: MainMove | null = null;
  let moves = 0;
  // The release heads this run pushed because GitHub held their runs: one held again is refused, never pushed again.
  const repushed = new Set<string>();
  for (;;) {
    if (move === null) {
      const exit = await mergeRun(current, deps, gate);
      if (exit.kind === 'done') return exit.code;
      if (exit.kind === 'held') {
        const unheld = await readyToCatchUp(current, deps);
        if (unheld !== null) {
          deps.err(`REFUSED GitHub holds the release head's runs, and its host share was not taken back to push it again: ${unheld}`);
          return 1;
        }
        const pushed = repushReleaseHead(deps, exit, repushed);
        if (pushed.kind === 'refused') {
          deps.err(`REFUSED ${pushed.reason}`);
          return 1;
        }
        if (pushed.kind === 'rebased') {
          repushed.add(pushed.sha);
          // mergeRun reads held runs only with --release, so its gate is the release one.
          release?.carry(pushed.sha);
          await awayOncePushed(current, deps, pushed.head, pushed.sha);
          continue;
        }
        move = pushed;
      } else {
        move = exit;
      }
    }
    moves += 1;
    const ranMs = deps.waiter.now() - started - own.waitedMs();
    if (ranMs >= MERGE_MOVING_MS) {
      deps.err(`REFUSED ${move.reason} (main moved ${moves} times in ${Math.floor(ranMs / 60_000)} min of this merge's own time, past its ${MERGE_MOVING_MS / 60_000} min bound: run merge again)`);
      return 1;
    }
    // A catch-up is local work (rebase, build, specs): the step takes its host share back first, held or not (T3336,
    // T7350: a --light step starts away, so even a head behind main from its start was never held), after its landing turn.
    const lost = await readyToCatchUp(current, deps);
    if (lost !== null) {
      deps.err(`REFUSED ${move.reason}, and its host share was not taken back for the catch-up: ${lost}`);
      return 1;
    }
    const newest = ontoNewestMain(deps, move);
    const caught: CatchUp = release === null ? catchUpChangeHead(current, deps, newest) : catchUpReleaseHead(deps, release, newest);
    if (caught.kind === 'refused') {
      deps.err(`REFUSED ${caught.reason}`);
      return 1;
    }
    if (caught.kind === 'moved') {
      move = caught;
      continue;
    }
    if (release === null) {
      current = { ...current, head: caught.head };
      move = await awayOncePushed(current, deps, caught.head, caught.sha);
      continue;
    }
    // A release run reads its head from origin again, where the catch-up pushed it, and clears it before any other
    // catch-up, as that leases on the cleared head: a move of main here is found again by that run, its share still held.
    release.carry(caught.sha);
    await awayOncePushed(current, deps, caught.head, caught.sha);
    move = null;
  }
}

/** The head a merge run merges: its branch, its sha, whether the run may open its pull request, and why it may not merge. */
interface MergeHead {
  readonly head: string;
  readonly sha: string;
  readonly opens: boolean;
  /** Why the head may not merge whatever its approval, or null. */
  readonly refusal: string | null;
}

/** A change branch: the one `args` names or the repo dir has checked out, pushed as it is locally. */
function changeHead(args: MergeArgs, deps: MergeDeps, profile: RepoProfile): MergeHead {
  const head = args.head ?? checkedOutBranch(deps.git);
  if (head === profile.main) throw new Error(`${head} is the branch merged into: ship a change branch`);
  deps.git('fetch', '--quiet', 'origin', head, profile.main);
  const local = deps.git('rev-parse', `refs/heads/${head}`);
  const pushed = deps.git('rev-parse', `refs/remotes/origin/${head}`);
  const sha = local === pushed ? local : resumedFromPushed(head, local, pushed, deps);
  return { head, sha, opens: true, refusal: null };
}

/** Whether two runs of work commits carry the same patches in the same order. */
function samePatches(a: readonly WorkCommit[], b: readonly WorkCommit[]): boolean {
  return a.length === b.length && a.every((commit, i) => commit.patch === b[i]?.patch);
}

/**
 * The pushed head of a branch whose local head is not pushed but only replays it (T7044): a merge killed mid catch-up
 * leaves the worktree on its unpushed rebase of the same work commits, and the re-run goes on from what origin has,
 * catching up again itself. Any other difference is work origin lacks, so the head must be pushed first.
 */
function resumedFromPushed(head: string, local: string, pushed: string, deps: MergeDeps): string {
  const notPushed = `${head} ${local.slice(0, 7)} is not pushed: push it first`;
  const work = deps.workOf(local);
  if (work.length === 0 || !samePatches(work, deps.workOf(pushed))) throw new Error(notPushed);
  const replay = `it replays the pushed ${pushed.slice(0, 7)} patch for patch`;
  // reset --keep moves the branch checked out in the repo dir; any other branch, or local changes, stay the caller's.
  if (deps.git('rev-parse', '--abbrev-ref', 'HEAD') !== head) throw new Error(`${notPushed} (${replay}, but is not checked out in the repo dir)`);
  if (deps.git('status', '--porcelain') !== '') throw new Error(`${notPushed} (${replay}, but the repo dir has changes)`);
  deps.git('reset', '--quiet', '--keep', `refs/remotes/origin/${head}`);
  deps.out(`resumed ${head} at the pushed ${pushed.slice(0, 7)}: the local ${local.slice(0, 7)} replayed its ${work.length} work commit(s) unpushed`);
  return pushed;
}

/**
 * The release pull request's branch as origin has it (T4645): the release tool pushes it, so no local branch is read,
 * and the head may merge only while it holds nothing but a release (release-pull.ts).
 */
function releaseHead(deps: MergeDeps, profile: RepoProfile, repo: string): MergeHead {
  const release = profile.release;
  if (release === null) throw new Error(`${repo} lists no release pull request in repos.json: name its "release" head and changelog`);
  deps.git('fetch', '--quiet', 'origin', release.head, profile.main);
  const sha = deps.git('rev-parse', `refs/remotes/origin/${release.head}`);
  return { head: release.head, sha, opens: false, refusal: deps.releaseRefusal(profile, release, sha) };
}

/** A head a merge run judged mergeable before it read a credential: pushed, approved, its posted text scrubbed. */
interface JudgedHead extends MergeHead {
  readonly repo: string;
  readonly profile: RepoProfile;
  /** The subjects of the commits the head carries over main, oldest first. */
  readonly subjects: readonly string[];
  /** The `--note-file` text, or null with none. */
  readonly note: string | null;
}

/**
 * The checks of a merge run that need neither a credential nor the host: the head, its scrub, its approval and the
 * callers of a renamed command. Returns the head, or why it may not merge; a usage or git error throws.
 */
async function judgedHead(args: MergeArgs, deps: MergeDeps, gate: MergeGate): Promise<JudgedHead | string> {
  const { git } = deps;
  const repo = slugOf(git('remote', 'get-url', 'origin'));
  const profile = profileFor(deps.profiles, repo);
  const merged = args.release === null ? changeHead(args, deps, profile) : releaseHead(deps, profile, repo);
  const { head, sha, opens, refusal } = merged;
  const subjects = git('log', '--reverse', '--format=%s', `refs/remotes/origin/${profile.main}..${sha}`).split('\n').filter(line => line !== '');
  if (subjects.length === 0) throw new Error(`${head} has nothing that ${profile.main} lacks`);
  const note = args.noteFile === null ? null : deps.gate.readText(args.noteFile);
  if (args.noteFile !== null && note === null) throw new Error(`--note-file ${args.noteFile}: no such file`);
  // Only an opening run posts the text; a release pull request opens nothing (the release tool wrote it).
  if (opens) {
    const unscrubbed = postedTextRefusal(postedTextsOf(subjects, args.noteFile, note), await deps.scrubRules());
    if (unscrubbed !== null) return unscrubbed;
  }
  if (refusal !== null) return refusal;
  const unapproved = await gate(head, sha);
  if (unapproved !== null) return unapproved;
  const callers = deps.renamedCallers(`refs/remotes/origin/${profile.main}`, sha, repo);
  if (callers !== null) return callers;
  return { ...merged, repo, profile, subjects, note };
}

/** The credential's gh, or null once the missing credential is told. */
function ghOf(deps: MergeDeps): Gh | null {
  const credential = deps.credential();
  if (credential.kind === 'found') return deps.ghFor(credential.secret);
  deps.err(describeCredential(credential));
  return null;
}

/** The request a judged head merges by: its pull request's title, body and labels, and why it may not open one. */
async function requestOf(judged: JudgedHead, gh: Gh, deps: MergeDeps): Promise<MergeRequest> {
  const { repo, profile, head, sha, opens, subjects, note } = judged;
  // The release pull request is never opened here, so nothing dresses it: its tool wrote its title.
  const face = opens ? pullFaceOf(gh, { repo, head, subjects, note, task: await deps.pullTask(head) }, deps.out) : { title: head, note, labels: [], unlinked: null };
  // The release pull request states no reach: its tool writes its note.
  const reachRefused = opens ? reachGate(note, profile.pullSections, () => changedFiles(deps.git, profile.main, sha)) : null;
  return { repo, head, base: profile.main, sha, title: face.title, body: pullBody(subjects, face.note), lacks: missingSections(note, profile.pullSections), opens, labels: face.labels, unlinked: face.unlinked, reachRefused };
}

/**
 * `ship.ts merge --preflight` (T6679): what the merge would refuse before it needs the host or writes anything, so a
 * queue learns of a bad note, scrub word or approval at once rather than after the host-lock wait. It reads the pushed
 * head, the approval and the open pull request, then exits 0 with `PREFLIGHT OK` or 1 with the merge's own refusal.
 * A pull request already open takes a lacking note as a warning at the merge, so it passes here too.
 */
export async function preflightRun(args: MergeArgs, deps: MergeDeps): Promise<number> {
  const gate = args.release === null ? approvalGate(args, deps) : releaseGate(args.release, args, deps).gate;
  const judged = await judgedHead(args, deps, gate);
  if (typeof judged === 'string') {
    deps.err(`REFUSED ${judged}`);
    return 1;
  }
  const gh = ghOf(deps);
  if (gh === null) return 1;
  const request = await requestOf(judged, gh, deps);
  const unopened = findOpenPull(gh, judged.repo, judged.head, judged.profile.main) === null ? unopenedRefusal(request) : null;
  if (unopened !== null) {
    deps.err(`REFUSED ${unopened}`);
    return 1;
  }
  deps.out(`PREFLIGHT OK ${judged.head} ${judged.sha.slice(0, 7)}`);
  return 0;
}

/** The merge itself; prints every outcome but a move of main past the head, which it returns to the caller. */
export async function mergeRun(args: MergeArgs, deps: MergeDeps, gate: MergeGate): Promise<RunExit> {
  const judged = await judgedHead(args, deps, gate);
  if (typeof judged === 'string') {
    deps.err(`REFUSED ${judged}`);
    return done(1);
  }
  const { git } = deps;
  const { repo, profile, head, sha, opens } = judged;
  const gh = ghOf(deps);
  if (gh === null) return done(1);
  // The release tool's push starts runs GitHub may hold for approval; their checks would never report (T5915).
  if (args.release !== null) {
    const held = heldRunsOf(gh, repo, sha);
    if (held.length > 0) return { kind: 'held', sha, runs: held };
  }
  const polling = { timeoutMs: args.timeoutMin * 60_000, intervalMs: args.intervalS * 1000 };
  const main = mainBranchOf(git, profile.main);
  const status = deps.stepStatus(repo, sha);
  const checks = (): Proof => ciProof(gh, repo, head, { names: profile.checks, summary: profile.summary, flaky: profile.flaky, conditional: profile.conditional, checkMinutes: profile.checkMinutes }, deps.waiter, polling, status);
  const route = landingRouteOf(args, profile);
  const queued = route === 'queue';
  // Under the merge queue the queue orders the landings, so the head takes no landing turn: one would hold every
  // queued head of the repo behind the oldest for nothing (T3386).
  if (route === 'local') {
    // The local gate's checks run here: a step admitted with no host share (--light, T7350) takes the whole host first.
    const lost = await deps.share.back();
    if (lost !== null) {
      deps.err(`REFUSED its host share was not taken back for the local gate's checks: ${lost}`);
      return done(1);
    }
  }
  const proof = queued ? awayDuring(checks(), deps.share) : route === 'ci' ? inTurn(checks(), deps.turn, deps.share, mergedTaskOf(args, head), checked => behindMain(main, { head, base: profile.main, sha: checked }) === null) : localProof(args.dir, profile.local, deps.gate);
  const result = await mergeThroughPull(
    await requestOf(judged, gh, deps),
    gh,
    main,
    proof,
    deps.out,
    supersedeFrom(gh, repo, profile.main, pullCommitsOf(git, profile.main, profile.regenerated), deps.out),
    queued ? queueLanding(gh, main, deps.waiter, polling, profile.summary) : directLanding(gh, main, { waiter: deps.waiter, polling: MERGE_SETTLE }),
    { waiter: deps.waiter, polling: PULL_HEAD_SETTLE },
    status,
  );
  if (result.kind === 'moved') {
    // Caught up (runMerge) or shipped again (mergeBranch), each taking its host share back for that local work.
    return { kind: 'moved', tip: result.tip, reason: result.reason };
  }
  if (result.kind === 'refused') {
    deps.err(`REFUSED ${result.reason}`);
    return done(1);
  }
  deps.out(`MERGED #${result.pull.number} into ${profile.main}, now at ${result.sha.slice(0, 7)}`);
  // The sweep reads and deletes branches on origin, and the next merge can land meanwhile (T8347).
  deps.turn.end();
  // A drifted or unchecked merge landed too: head's work is on main either way.
  deps.sweep({ repo, head, sha }, profile, gh);
  if (result.kind === 'drifted') {
    deps.err(`DRIFTED ${result.reason}`);
    return done(1);
  }
  if (result.kind === 'unchecked') {
    // The merge landed: a check that could not read main is no failure of it, so the exit stays 0 (#1452).
    deps.err(`UNCHECKED the drift check could not run: ${result.reason}; check by hand that ${result.sha.slice(0, 7)} holds the tree the checks passed on`);
  }
  return done(0);
}

/**
 * `out` with the time each line was printed at its end, on `zone`'s clock: a merge's log then shows which step held the
 * host and for how long (T8187). At the end, not the start: the queue reads a step's lines by how they begin.
 */
export function timedLines(out: (line: string) => void, now: () => number, zone: TimeZone): (line: string) => void {
  return line => out(`${line} [${zone.second(new Date(now()))}]`);
}

/** The real git, keychain, gh, clock and local checks for a repo dir. */
export function realMergeDeps(dir: string): MergeDeps {
  const machineZone = TimeZone.resolve(undefined, Intl.DateTimeFormat().resolvedOptions().timeZone);
  const out = timedLines(line => console.log(line), () => systemClock.now(), machineZone);
  const err = (line: string): void => console.error(line);
  // Untrimmed, so a -z path list keeps a name that starts or ends with a space whole.
  const runGit = gitWithLivePushIn(dir);
  const git = (...gitArgs: string[]): string => runGit(gitArgs).trim();
  const kitReader = { env: process.env, userHome: homedir(), files: nodeFiles(realSleep), clock: systemClock };
  const profiles = readProfiles();
  const changes = originRepoChanges(runGit, profiles);
  const hostGlobs = shippedHostGlobs();
  /** Origin's main ref and the writes work is read by, from the repo's profile, read at each approval read. */
  const mainOf = (): { readonly ref: string; readonly writes: ShipWrites } => {
    const profile = profileFor(readProfiles(), slugOf(git('remote', 'get-url', 'origin')));
    return { ref: `refs/remotes/origin/${profile.main}`, writes: teamrigShipWritesOf(profile.regenerated) };
  };
  return {
    git,
    profiles,
    credential: () => readCredential(SHIP_TOKEN_TARGET, windowsPowerShell),
    ghFor: token => ghWithToken(token),
    waiter: { now: () => Date.now(), sleep: ms => new Promise(done => setTimeout(done, ms)) },
    gate: realGateDeps(dir, out),
    scrubRules: () => scrubRules(undefined, { git: createGit(dir), readFile: path => readFile(path) }),
    renamedCallers: (base, tip, repo) => renamedCallersRefusal({ base, tip, repo }, { env: process.env, userHome: homedir() }, realRenamedCallersDeps(dir, out)),
    sweep: (merged, profile, gh) => sweepAfterMerge(merged, profile, { git, pullsOf: pullsOfHead(gh, merged.repo), out, err }),
    clearMerge: clearMergeFrom(process.env, kitReader, changes, hostGlobs),
    clearTaskMerge: clearTaskMergeFrom(process.env, kitReader, changes, hostGlobs),
    // The untrimmed git: a trim would hide a whitespace edit in the diff the release check reads.
    releaseRefusal: (profile, release, sha) => releaseRefusal(runGit, `refs/remotes/origin/${profile.main}`, sha, release, teamrigShipWritesOf(profile.regenerated).versionFiles),
    catchUp: request =>
      catchUp(
        {
          git,
          log: out,
          readText: (path) => readFileSync(join(dir, path), 'utf8'),
          writeText: (path, text) => writeFileSync(join(dir, path), text),
          build: () => {
            for (const step of buildSteps(buildScriptOf(readFileSync(join(dir, 'package.json'), 'utf8')))) {
              execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...step], { cwd: dir, stdio: 'inherit' });
            }
          },
        },
        request,
      ),
    releaseCatchUp: request => catchUpRelease({ git, log: out }, request),
    releaseRepush: request => repushHeldRelease({ git, log: out }, request),
    workOf: rev => {
      const main = mainOf();
      return workCommitsOf(runGit, rev, main.ref, main.writes);
    },
    landedOf: rev => {
      const main = mainOf();
      return landedRun(workCommitsOf(runGit, rev, main.ref, main.writes), workCommitsOf(runGit, main.ref, rev, main.writes));
    },
    pullTask: pullTaskFrom(process.env, kitReader),
    share: promptWhileHeld(stepShareOf(process.env, runOwnCli)),
    turn: processLandingTurn(dir, git, () => frontTaskOf(kitReader)),
    stepStatus: stepStatusOf(process.env, writeStatusFile),
    out,
    err,
  };
}

/** Parses `argv` and runs `run` on its deps; a usage or git error is one line, never a stack, and ends as `failed`. */
async function fromArgv<T>(argv: readonly string[], depsFor: (dir: string) => MergeDeps, run: (args: MergeArgs, deps: MergeDeps) => Promise<T>, failed: T): Promise<T> {
  let err: (line: string) => void = line => console.error(line);
  try {
    const args = parseArgs(argv);
    const deps = depsFor(args.dir);
    err = deps.err;
    return await run(args, deps);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return failed;
  }
}

/** `ship.ts merge ...`: the exit code. */
export function mergeCommand(argv: readonly string[], depsFor: (dir: string) => MergeDeps = realMergeDeps): Promise<number> {
  return fromArgv(argv, depsFor, runMerge, 1);
}

/** The merge a ship runs (ship.ts): like `mergeCommand`, but a move of main past the branch comes back to the ship. */
export function mergeBranch(argv: readonly string[], depsFor: (dir: string) => MergeDeps = realMergeDeps): Promise<MergeExit> {
  return fromArgv(argv, depsFor, async (args, given) => {
    const deps = { ...given, share: asideInLine(askedOnce(given.share), given.turn) };
    return shipExit(await mergeRun(args, deps, CLEARED_BY_SHIP), args, deps);
  }, done(1));
}

/**
 * A ship's merge run as the ship reads it: a ship never merges the release pull request, so no head of it is held. A
 * move goes back to the ship, which ships again from its plan: a catch-up as runMerge's, so the step takes its landing
 * turn and its host share first.
 */
async function shipExit(exit: RunExit, args: MergeArgs, deps: MergeDeps): Promise<MergeExit> {
  if (exit.kind === 'moved') {
    const lost = await readyToCatchUp(args, deps);
    if (lost === null) return exit;
    deps.err(`REFUSED ${exit.reason}, and its host share was not taken back to ship again: ${lost}`);
    return done(1);
  }
  if (exit.kind !== 'held') return exit;
  deps.err(`REFUSED ${exit.sha.slice(0, 7)}'s runs wait for a maintainer's approval: ${exit.runs.join(', ')}`);
  return done(1);
}
