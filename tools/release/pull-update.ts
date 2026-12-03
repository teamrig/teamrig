import { appendFileSync, readFileSync } from 'node:fs';
import { isRecord } from '../lib/guards.ts';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { profileFor, type RepoProfile } from '../ship/repos.ts';
import { clockText, currentSlot, slotHold, slotStart, type Channels } from './channels.ts';
import { fetchGitHubApi, lastMergeOf, releasePulls, type Fetch, type ReleaseBranch, type RepoGet } from './release-merge.ts';
import type { Env } from './release-merge-commands.ts';
import { CI_WORKFLOW } from './release-slot.ts';

/**
 * Whether a run of .github/workflows/release.yml may open or update the release pull request (T5186). Each update
 * rewrites the pull request's head, which starts its ci over; when every push to main updated it, a busy main kept the
 * release from ever finishing a ci run. So the pull request moves once per preview slot (tools/release/channels.json):
 * on the first run of any kind, a push or the hourly schedule, that finds its head committed before the slot's start,
 * or on a run by hand. Once it moved, its head is newer than the slot's start and it stays still, its ci finishes once,
 * and release-merge.yml merges it. The decision reads the head's own time, not the run's: GitHub drops and delays
 * scheduled runs, and a gate only the hourly run opened, inside a slot's first hour, left the pull request unmoved
 * for a whole day (T5330).
 *
 * A head that already moved in this slot still takes main's commits when it cannot merge in the slot anyway (a release
 * already merged in it, a quiet window holds it, or its ci failed) and its ci has ended (T6044). Holding it then gained nothing: on 11-29 a
 * release merged at 13:58 IST, the head moved at 14:10 and its ci passed, and the pushes at 14:24, 14:37 and 14:50
 * were held, so the head the next slot released lacked a fix, and GitHub ran few hourly runs to move it. Waiting for
 * the ci's end keeps T5186's goal, at most one move per finished ci, and release.yml also runs when ci ends on the
 * release branch, so the move needs no later push or hourly run.
 */

/** Where ci stands on the release head: no run that counts, one still going, or the newest one's end. */
export type HeadCi = 'none' | 'running' | 'passed' | 'failed';

/** The open release pull request's head, as the gate needs it. */
export type ReleaseHead =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'one';
      readonly committedAt: Date;
      /** When the newest release pull request merged, or null when none did. */
      readonly lastRelease: Date | null;
      readonly ci: HeadCi;
      /** Whether main holds commits the head lacks. */
      readonly behindMain: boolean;
    }
  | { readonly kind: 'many'; readonly count: number };

export interface PullUpdate {
  readonly update: boolean;
  readonly reason: string;
}

/** The events release.yml runs the gate on besides a run by hand. */
const GATED_EVENTS: ReadonlySet<string> = new Set(['push', 'schedule', 'workflow_run']);

export function pullUpdate(event: string, now: Date, channels: Channels, head: ReleaseHead): PullUpdate {
  if (event === 'workflow_dispatch') return { update: true, reason: 'a run by hand updates the release pull request' };
  if (!GATED_EVENTS.has(event)) throw new Error(`release.yml runs on push, schedule, workflow_run or workflow_dispatch, not ${event}`);
  if (head.kind === 'none') return { update: true, reason: 'no release pull request is open: release-please may open one' };
  if (head.kind === 'many') return { update: false, reason: `${head.count} open pull requests come from the release branch: none is moved` };
  const slot = clockText(currentSlot(now, channels));
  if (head.committedAt.getTime() < slotStart(now, channels).getTime()) {
    return { update: true, reason: `the release pull request's head predates the ${slot} slot: it takes main's commits` };
  }
  const moved = `the release pull request already moved in the ${slot} slot`;
  if (head.ci === 'none' || head.ci === 'running') return { update: false, reason: `${moved} and its ci has not ended: it stays as it is` };
  if (!head.behindMain) return { update: false, reason: `${moved} and holds every commit of main: it stays as it is` };
  if (head.ci === 'failed') return { update: true, reason: `${moved}, but its ci failed: it takes main's commits` };
  const hold = slotHold(now, head.lastRelease, channels);
  if (hold === null) return { update: false, reason: `${moved} and its ci passed: release-merge.yml merges it as it is` };
  return { update: true, reason: `${hold}, so it cannot merge now: it takes main's commits` };
}

/** When `sha` was committed, read from GitHub's commit. */
async function committedAt(get: RepoGet, sha: string): Promise<Date> {
  const commit = await get(`/commits/${sha}`);
  const inner = isRecord(commit) ? commit['commit'] : undefined;
  const committer = isRecord(inner) ? inner['committer'] : undefined;
  const date = isRecord(committer) ? committer['date'] : undefined;
  const at = typeof date === 'string' ? new Date(date) : new Date(Number.NaN);
  if (Number.isNaN(at.getTime())) throw new Error("GitHub's commit.committer.date is not a time");
  return at;
}

/**
 * Where ci stands on `sha`, from its runs on that commit, newest first. A run held for a maintainer's approval
 * (`action_required`) never ran, so it is passed over: the approval may still start it.
 */
async function headCi(get: RepoGet, sha: string): Promise<HeadCi> {
  const runs = await get(`/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&per_page=100`);
  const list = isRecord(runs) ? runs['workflow_runs'] : undefined;
  if (!Array.isArray(list)) throw new Error("GitHub's workflow run list is not a list");
  const counted: unknown[] = list.filter((run) => !isRecord(run) || run['conclusion'] !== 'action_required');
  for (const run of counted) {
    if (!isRecord(run) || typeof run['status'] !== 'string') throw new Error("GitHub's workflow run status is not text");
    if (run['status'] !== 'completed') return 'running';
  }
  const [newest] = counted;
  if (newest === undefined) return 'none';
  return isRecord(newest) && newest['conclusion'] === 'success' ? 'passed' : 'failed';
}

/** Whether `main` holds commits `sha` lacks, from GitHub's compare of the two. */
async function behind(get: RepoGet, sha: string, main: string): Promise<boolean> {
  const compare = await get(`/compare/${sha}...${encodeURIComponent(main)}`);
  const ahead = isRecord(compare) ? compare['ahead_by'] : undefined;
  if (typeof ahead !== 'number') throw new Error("GitHub's compare ahead_by is not a number");
  return ahead > 0;
}

/**
 * The open release pull request's head: none; the one with its commit time, the last release's merge, its ci and
 * whether main moved past it; or how many when more than one.
 */
export async function releaseHead(get: RepoGet, branch: ReleaseBranch): Promise<ReleaseHead> {
  const open = await releasePulls(get, branch, 'open');
  const [pull] = open;
  if (pull === undefined) return { kind: 'none' };
  if (open.length > 1) return { kind: 'many', count: open.length };
  const head = pull['head'];
  const sha = isRecord(head) ? head['sha'] : undefined;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub's pull list[0].head.sha is not a commit sha");
  return {
    kind: 'one',
    committedAt: await committedAt(get, sha),
    lastRelease: lastMergeOf(await releasePulls(get, branch, 'closed')),
    ci: await headCi(get, sha),
    behindMain: await behind(get, sha, branch.main),
  };
}

function envValue(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/**
 * Throws unless the ci run that ended came from `repo` itself and from the release head: workflow_run carries this
 * repository's secrets, and a fork's branch of the same name fires it too. The job's `if` holds the same checks;
 * this one keeps the gate safe when the workflow's guard drifts.
 */
function assertOwnReleaseRun(eventPath: string, repo: string, releaseHead: string): void {
  const payload: unknown = JSON.parse(readFileSync(eventPath, 'utf8'));
  const run = isRecord(payload) ? payload['workflow_run'] : undefined;
  if (!isRecord(run)) throw new Error("the workflow_run event's payload has no workflow_run");
  const from = run['head_repository'];
  const fullName = isRecord(from) ? from['full_name'] : undefined;
  if (fullName !== repo) throw new Error(`the ci run that ended came from ${String(fullName)}, not ${repo}: the gate takes only this repository's runs`);
  const branch = run['head_branch'];
  if (branch !== releaseHead) throw new Error(`the ci run that ended ran on ${String(branch)}, not the release head ${releaseHead}`);
}

export interface PullUpdateDeps {
  readonly profiles: ReadonlyMap<string, RepoProfile>;
  readonly fetchFn: Fetch;
  readonly channels: Channels;
  readonly now: Date;
  readonly out: (line: string) => void;
}

/**
 * Writes `update=true|false` to GITHUB_OUTPUT and the reason to the step summary; a missing value throws. A run by
 * hand reads nothing from GitHub; any other run reads the open release pull request with the job's token. A
 * workflow_run first proves from GITHUB_EVENT_PATH that the ci run came from this repository's release head.
 */
export async function pullUpdateCommand(env: Env, deps: PullUpdateDeps): Promise<number> {
  const event = envValue(env, 'GITHUB_EVENT_NAME');
  const output = envValue(env, 'GITHUB_OUTPUT');
  const summaryFile = envValue(env, 'GITHUB_STEP_SUMMARY');
  let head: ReleaseHead = { kind: 'none' };
  if (event !== 'workflow_dispatch') {
    const repo = envValue(env, 'GITHUB_REPOSITORY');
    const token = envValue(env, 'GITHUB_TOKEN');
    const profile = profileFor(deps.profiles, repo);
    if (profile.release === null) throw new Error(`repos.json names no release pull request for ${repo}`);
    if (event === 'workflow_run') assertOwnReleaseRun(envValue(env, 'GITHUB_EVENT_PATH'), repo, profile.release.head);
    const api = fetchGitHubApi(deps.fetchFn, env['GITHUB_API_URL'] || undefined);
    const get: RepoGet = (path) => api({ method: 'GET', path: `/repos/${repo}${path}`, token });
    head = await releaseHead(get, { repo, main: profile.main, head: profile.release.head });
  }
  const decision = pullUpdate(event, deps.now, deps.channels, head);
  const summary = `Release pull request: ${decision.update ? 'updates' : 'no update'}: ${decision.reason}\n`;
  appendFileSync(summaryFile, summary);
  deps.out(summary.trimEnd());
  appendFileSync(output, `update=${decision.update}\n`);
  return EXIT_CLEAN;
}
