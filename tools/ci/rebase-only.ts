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

/** The diff of one commit against its parent, binary content included, so two commits' changes compare as text. */
export function commitDiffArgs(sha: string): string[] {
  return ['diff-tree', '--no-commit-id', '-p', '--binary', '--no-color', '--no-ext-diff', '--no-renames', sha];
}

/**
 * A commit's diff with only what a rebase alone changes taken out: the `index` lines (the whole files' blob ids, which
 * move with any other change to the file) and the line numbers of each hunk header. Whitespace, context lines, modes
 * and binary content stay, so any other difference shows. `git patch-id` is not used: it ignores whitespace.
 */
export function rebaseNeutral(diff: string): string {
  return diff
    .split('\n')
    .filter((line) => !line.startsWith('index '))
    .map((line) => line.replace(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/, '@@'))
    .join('\n');
}

/**
 * A commit's diff, rebase-neutral, read as latin1: one character per byte. Read as UTF-8, every byte outside it turns
 * into the same U+FFFD, so two commits that differ only there compared equal (T8325).
 */
async function ownDiffOf(git: Git, sha: string): Promise<string> {
  return rebaseNeutral((await git.bytes(commitDiffArgs(sha))).toString('latin1'));
}

/** The commits of `fork..head`, oldest first; null when the range holds a merge, whose own content no diff shows. */
async function ownCommits(git: Git, fork: string, head: string): Promise<string[] | null> {
  const range = `${fork}..${head}`;
  if ((await git.text(['rev-list', '--merges', range])).trim() !== '') return null;
  return (await git.text(['rev-list', '--reverse', range])).split('\n').filter((sha) => sha !== '');
}

/**
 * Whether `after` holds the same changes as `before`, on a base that moved: the two fork from the base at different
 * commits, neither side's own range holds a merge, and their own commits pair up in order with diffs equal byte for
 * byte but for what a rebase alone changes (rebaseNeutral). Equal forks is a push of the same commits again, not a
 * rebase: nothing new to prove, so it gains no skip either.
 */
export async function isPureRebase(git: Git, push: PullPush): Promise<boolean> {
  try {
    // A force-pushed head is on no branch the checkout fetched; GitHub still serves it by its sha.
    await git.text(['fetch', '--quiet', '--no-tags', 'origin', push.before]);
    const oldFork = (await git.text(['merge-base', push.base, push.before])).trim();
    const newFork = (await git.text(['merge-base', push.base, push.after])).trim();
    if (oldFork === newFork) return false;
    const oldOwn = await ownCommits(git, oldFork, push.before);
    const newOwn = await ownCommits(git, newFork, push.after);
    if (oldOwn === null || newOwn === null || oldOwn.length === 0 || oldOwn.length !== newOwn.length) return false;
    for (const [index, oldSha] of oldOwn.entries()) {
      const newSha = newOwn[index];
      if (newSha === undefined) return false;
      const [oldDiff, newDiff] = await Promise.all([ownDiffOf(git, oldSha), ownDiffOf(git, newSha)]);
      if (oldDiff !== newDiff) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The app whose check runs are the workflow's own jobs; any other app's run of the same name proves nothing. */
const ACTIONS_APP = 'github-actions';

/** Whether the GitHub Actions check run named `name` on `sha` concluded with success, at its newest attempt. */
export async function checkPassed(gh: RunGh, repo: string, sha: string, name: string): Promise<boolean> {
  const path = `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`;
  let payload: unknown;
  try {
    payload = JSON.parse(await gh(['api', path]));
  } catch {
    return false;
  }
  const runs = isRecord(payload) && Array.isArray(payload['check_runs']) ? payload['check_runs'] : [];
  return runs.some(
    (run: unknown) =>
      isRecord(run) &&
      stringField(run, 'name') === name &&
      stringField(run, 'conclusion') === 'success' &&
      stringField(recordField(run, 'app') ?? {}, 'slug') === ACTIONS_APP,
  );
}

/** What the run decided about the macOS leg, and why, for its log. */
export interface MacosCall {
  readonly skip: boolean;
  readonly why: string;
}

/**
 * Whether this run leaves the macOS leg out:
 * - a merge queue group (T7727): its pull request already passed the macOS leg, and the org's hosted macOS runners
 *   left groups waiting past GitHub's 15-minute acquire limit, so a cancelled leg dropped green pull requests from the
 *   queue. The push to main that lands the group runs macOS again on the same tree.
 * - a pull request push that is a pure rebase of a head whose own macOS leg passed.
 * Every other run keeps it, pushes to main included.
 */
export async function macosCall(event: GithubEvent, git: Git, gh: RunGh): Promise<MacosCall> {
  if (event.name === 'merge_group') return { skip: true, why: 'a merge queue group: its pull request passed macOS, and main runs it once it lands' };
  const push = pullPushOf(event);
  if (push === null) return { skip: false, why: 'not a pull request push' };
  if (!(await isPureRebase(git, push))) return { skip: false, why: `${push.after.slice(0, 7)} is not a pure rebase of ${push.before.slice(0, 7)}` };
  if (!(await checkPassed(gh, push.repo, push.before, MACOS_LEG))) {
    return { skip: false, why: `${MACOS_LEG} did not pass on ${push.before.slice(0, 7)}` };
  }
  return { skip: true, why: `${push.after.slice(0, 7)} rebases ${push.before.slice(0, 7)}, whose ${MACOS_LEG} passed, onto a newer base` };
}
