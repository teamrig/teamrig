import type { Git } from '../lib/git.ts';
import { isRecord, recordField, stringField } from '../lib/guards.ts';
import type { RunGh } from './every-check.ts';
import type { GithubEvent } from './github-range.ts';

/**
 * A pull request push that only moved the same commits onto a newer base (T6369). The macOS leg is the one the org's
 * hosted runners cannot keep up with: every rebase after main moved cost one more macOS job, and a job left waiting is
 * cancelled with no step run. A push whose commits carry the same patches as the head before it, on a base that
 * moved, changes nothing macOS has not already passed on, so that run may leave the macOS leg out. Any doubt (no
 * `before`, an object git cannot fetch, a changed patch, a base that did not move, a before head whose macOS leg did not
 * pass) keeps the leg.
 */

/** The macOS test leg's name, as ci.yml's matrix writes it and tools/ship/repos.json lists it. */
export const MACOS_LEG = 'test (macos-latest, node 22)';

/** The three commits a `synchronize` push names: the head before it, the head after it and the base now. */
export interface PullPush {
  readonly repo: string;
  readonly before: string;
  readonly after: string;
  readonly base: string;
}

const SHA = /^[0-9a-f]{40}$/;

/** The push a `pull_request` `synchronize` event names; null for any other event or action, or a payload lacking one. */
export function pullPushOf(event: GithubEvent): PullPush | null {
  if (event.name !== 'pull_request' || !isRecord(event.payload)) return null;
  const payload = event.payload;
  if (stringField(payload, 'action') !== 'synchronize') return null;
  const pull = recordField(payload, 'pull_request') ?? {};
  const before = stringField(payload, 'before');
  const after = stringField(payload, 'after');
  const base = stringField(recordField(pull, 'base') ?? {}, 'sha');
  const repo = stringField(recordField(payload, 'repository') ?? {}, 'full_name');
  if (before === undefined || after === undefined || base === undefined || repo === undefined) return null;
  if (![before, after, base].every((sha) => SHA.test(sha))) return null;
  return { repo, before, after, base };
}

/** The lines of `git cherry` whose commit has no patch-equal commit on the other side (marked `+`). */
function unmatched(listing: string): string[] {
  return listing.split('\n').filter((line) => line.startsWith('+'));
}

/**
 * Whether `after` holds the same patches as `before`, on a base that moved: each of after's own commits has a
 * patch-equal commit among before's and each of before's among after's (`git cherry`, by patch id), and the two fork
 * from the base at different commits. Equal forks with equal patches is a push of the same commits again, not a
 * rebase: nothing new to prove, so it gains no skip either.
 */
export async function isPureRebase(git: Git, push: PullPush): Promise<boolean> {
  try {
    // A force-pushed head is on no branch the checkout fetched; GitHub still serves it by its sha.
    await git.text(['fetch', '--quiet', '--no-tags', 'origin', push.before]);
    const oldFork = (await git.text(['merge-base', push.base, push.before])).trim();
    const newFork = (await git.text(['merge-base', push.base, push.after])).trim();
    if (oldFork === newFork) return false;
    const newOwn = await git.text(['cherry', push.before, push.after, newFork]);
    const oldOwn = await git.text(['cherry', push.after, push.before, oldFork]);
    if (newOwn.trim() === '' || oldOwn.trim() === '') return false;
    return unmatched(newOwn).length === 0 && unmatched(oldOwn).length === 0;
  } catch {
    return false;
  }
}

/** Whether the check run named `name` on `sha` concluded with success, at its newest attempt. */
export async function checkPassed(gh: RunGh, repo: string, sha: string, name: string): Promise<boolean> {
  const path = `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`;
  let payload: unknown;
  try {
    payload = JSON.parse(await gh(['api', path]));
  } catch {
    return false;
  }
  const runs = isRecord(payload) && Array.isArray(payload['check_runs']) ? payload['check_runs'] : [];
  return runs.some((run: unknown) => isRecord(run) && stringField(run, 'name') === name && stringField(run, 'conclusion') === 'success');
}

/** What the run decided about the macOS leg, and why, for its log. */
export interface MacosCall {
  readonly skip: boolean;
  readonly why: string;
}

/**
 * Whether this run leaves the macOS leg out: only a pull request push that is a pure rebase of a head whose own macOS
 * leg passed. Every other run keeps it, merge queue groups and pushes to main included.
 */
export async function macosCall(event: GithubEvent, git: Git, gh: RunGh): Promise<MacosCall> {
  const push = pullPushOf(event);
  if (push === null) return { skip: false, why: 'not a pull request push' };
  if (!(await isPureRebase(git, push))) return { skip: false, why: `${push.after.slice(0, 7)} is not a pure rebase of ${push.before.slice(0, 7)}` };
  if (!(await checkPassed(gh, push.repo, push.before, MACOS_LEG))) {
    return { skip: false, why: `${MACOS_LEG} did not pass on ${push.before.slice(0, 7)}` };
  }
  return { skip: true, why: `${push.after.slice(0, 7)} rebases ${push.before.slice(0, 7)}, whose ${MACOS_LEG} passed, onto a newer base` };
}
