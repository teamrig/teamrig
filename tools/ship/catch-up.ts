import type { MainMove } from './merge.ts';
import { pushOwnBranch } from './push.ts';
import { type Regeneration, type ReplayPlan, maskedAt, planReplay, regenerate, regenerationFor, workPathspec } from './regenerate.ts';
import { stackedOn } from './stacked.ts';
import { mainMovedPast } from './sync.ts';

/**
 * Brings a pushed change branch that main moved past up to main, for `ship.ts merge` (T2809). A merge queued
 * behind other heavy steps runs up to an hour or two later, and on a busy day main moves every few minutes, so a
 * merge that only refused a stale head could not land at all. The head is rebased onto main's tip in place and goes
 * on only when the rebase is clean and the change's own diff is the same, so what merges is what was reviewed and
 * approved; it is pushed to the same branch, so the same pull request, with a lease on the sha it was rebased from
 * (push.ts; the owner's rule of 11-21: a rebase never opens a new branch or pull request), and its checks run as any
 * head's. Anything else is refused with the repo dir back on the head as it was.
 *
 * In a repo whose profile calls teamrig's version files and dist regenerated, the change's commits of only those are
 * dropped instead, its work commits are replayed on main's tip, and the raise and the dist are made again on main
 * (regenerate.ts, T2988): every merge raises the version, so a rebase of a raise always conflicts. Its work diff is
 * held equal the same way. Elsewhere a change that raises the version conflicts with main's own raise: it ships
 * again with its plan (`ship.ts <dir> <plan.json> --merge`), which sets the raise again on main's version (sync.ts).
 *
 * A head stacked on a parent branch that merged first is caught up from the parent's tip inside it (stacked.ts,
 * T3343): only its own commits are rebased or replayed, and its own diff is read from there.
 */

export interface CatchUpDeps {
  /** Runs git in the repo dir and returns its trimmed stdout; throws when git fails. */
  git: (...args: string[]) => string;
  /** Runs git in the repo dir and returns its stdout byte for byte, for the diffs and version files compared; throws when git fails. */
  gitBytes: (...args: string[]) => Buffer;
  log: (line: string) => void;
  /** Writes a file of the repo dir, by its path in the repo (regenerate.ts). */
  writeText: (path: string, text: string) => void;
  /** Reads a file of the repo dir as it is on disk, by its path in the repo (regenerate.ts). */
  readText: (path: string) => string;
  /** Runs the repo's `npm run build` steps in the repo dir; throws when one fails (regenerate.ts). */
  build: () => void;
}

export interface CatchUpRequest {
  /** The branch main moved past, which should be checked out in the repo dir. */
  readonly head: string;
  /** main's tip on origin, which the head does not contain. */
  readonly tip: string;
  /** The branch merged into. */
  readonly main: string;
  /** The paths the repo's profile calls regenerated (repos.json), which regenerationFor reads. */
  readonly regenerated: readonly string[];
}

/** Pushed to the same branch at a new sha; main moved again before that push went through (the repo dir back on the head); or refused. */
export type CatchUp =
  | { readonly kind: 'rebased'; readonly head: string; readonly sha: string }
  | ({ readonly kind: 'moved' } & MainMove)
  | { readonly kind: 'refused'; readonly reason: string };

/** A hunk header's line numbers, which move with any line main added above; the counts and the context stay. */
const HUNK_LINES = /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/;

/**
 * What `from..to` changes, line for line, without the line numbers and blob ids that differ once the same change
 * sits on a newer main: two equal diffs add and remove the same lines in the same files, among the same lines
 * around them. The context is git's default 3 lines, as the reviewer and the lead saw the change: with none, a main
 * edit right above an added check (`parse(cmd)` becoming `parse(cmd).slice(1)`) left the diff equal while the check
 * now tests another value (the security review's F1). `--no-textconv` diffs the stored bytes: a repo's attributes
 * can name a textconv that prints the same text for two different contents, which made two changes read equal
 * (T3358). `--text` prints a binary file's content too, not one "Binary files differ" line that any swap keeps, and
 * the diff is read as latin1, one character per byte: a byte outside UTF-8 or a blank at its end counts (T8325).
 * `pathspec`, when given, limits it to those paths.
 */
export function ownDiff(gitBytes: CatchUpDeps['gitBytes'], from: string, to: string, pathspec: readonly string[] = []): string {
  return gitBytes('diff', '--unified=3', '--no-color', '--no-ext-diff', '--text', '--no-textconv', '--no-renames', from, to, ...(pathspec.length > 0 ? ['--', ...pathspec] : []))
    .toString('latin1')
    .split('\n')
    .filter((line) => !line.startsWith('index '))
    .map((line) => line.replace(HUNK_LINES, (_header, old: string | undefined, now: string | undefined) => `@@ -${old ?? ''} +${now ?? ''} @@`))
    .join('\n');
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function catchUp(deps: CatchUpDeps, request: CatchUpRequest): CatchUp {
  const { git, log } = deps;
  const { head, tip, main } = request;
  const sha = git('rev-parse', `refs/heads/${head}`);
  const past = `${main} moved to ${tip.slice(0, 7)}, which ${head} ${sha.slice(0, 7)} does not contain`;
  const refuse = (why: string): CatchUp => ({ kind: 'refused', reason: `${past}, and ${why}` });
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== head) {
    return refuse(`it is not checked out in the repo dir to be rebased there: rebase it onto origin/${main}, push it with --force-with-lease and merge again`);
  }
  if (git('status', '--porcelain') !== '') return refuse('the repo dir has uncommitted changes: commit them or set them aside, then merge again');

  const merged = git('merge-base', sha, tip);
  const stacked = stackedOn(git, request.regenerated, merged, sha, tip);
  if (stacked.kind === 'refused') return refuse(stacked.why);
  const base = stacked.kind === 'parent' ? stacked.tip : merged;
  if (stacked.kind === 'parent') {
    log(`${head} is stacked on a parent main holds already (${stacked.landed.map((commit) => commit.slice(0, 9)).join(', ')}): its own commits after ${base.slice(0, 9)} are caught up`);
  }
  const regeneration = regenerationFor(request.regenerated);
  const plan = regeneration === null ? null : planReplay(deps, regeneration, base, sha, tip);
  if (typeof plan === 'string') return refuse(`${plan}: ${WITH_PLAN}`);
  const caught = regeneration === null || plan === null ? rebase(deps, request, base, sha, stacked.kind === 'parent') : replay(deps, regeneration, plan, { base, sha, tip });
  if (caught.kind === 'refused') return refuse(caught.why);
  const rebased = git('rev-parse', 'HEAD');
  try {
    pushOwnBranch(git, main, sha);
  } catch (error) {
    const how = `${caught.done === null ? 'rebased' : 'caught up'} to ${head}`;
    const moved = movedAgain(git, main);
    caught.undo();
    if (moved === null) return refuse(`pushing it ${how} failed: ${messageOf(error)}`);
    const again = `${main} moved again to ${moved.tip.slice(0, 7)} while it was pushed ${how}, and that push failed: ${messageOf(error)}`;
    log(`${past}; ${again}: catching it up again`);
    return { kind: 'moved', tip: moved.tip, reason: `${head} ${sha.slice(0, 7)} was caught up, and ${again}` };
  }
  log(`${past}: ${caught.done === null ? 'rebased it cleanly with the same diff' : `replayed its work with the same diff, ${caught.done},`} and pushed it to ${head} ${rebased.slice(0, 7)}; merging that`);
  return { kind: 'rebased', head, sha: rebased };
}

/**
 * main's move past the caught-up head checked out, read after its push failed; null when main holds still or cannot
 * be read. The pre-push gate runs the local checks for minutes, and a merge that lands meanwhile (one whose host
 * share was set aside for its CI wait, T3336) takes the version this catch-up raised to: the plugin version gate then
 * fails the push (T4131). Another catch-up on the new tip raises the version again, as a ship's run does (T2725).
 */
function movedAgain(git: CatchUpDeps['git'], main: string): MainMove | null {
  try {
    return mainMovedPast(git, main);
  } catch {
    return null;
  }
}

const WITH_PLAN = "ship it again with its plan (ship.ts <dir> <plan.json> --merge), which sets the raise on main's version";

/** The head brought onto the tip in place, what was made again on it (null: a plain rebase), and how to drop it; or why not. */
type Caught = { readonly kind: 'caught'; readonly done: string | null; readonly undo: () => void } | { readonly kind: 'refused'; readonly why: string };

/**
 * The whole head rebased onto the tip in place, as before regeneration (a repo with no version files and dist to make
 * again); a stacked head (`fromParent`) only from its parent's tip, `base`.
 */
function rebase(deps: CatchUpDeps, request: CatchUpRequest, base: string, sha: string, fromParent: boolean): Caught {
  const { git, gitBytes } = deps;
  const own = ownDiff(gitBytes, base, sha);
  const undo = (): void => {
    git('reset', '--quiet', '--hard', sha);
  };
  const giveUp = (why: string): Caught => {
    undo();
    return { kind: 'refused', why };
  };
  try {
    git('rebase', '--quiet', ...(fromParent ? ['--onto', request.tip, base] : [request.tip]));
  } catch {
    git('rebase', '--abort');
    return giveUp(
      `rebasing it onto that tip conflicts: rebase it by hand, push it with --force-with-lease and merge again (a change that raises the plugin version ships again with its plan, which sets the raise on main's)`,
    );
  }
  if (ownDiff(gitBytes, request.tip, git('rev-parse', 'HEAD')) !== own) return giveUp('its diff changes when rebased onto that tip: rebase it by hand, check it, push it with --force-with-lease and merge again');
  return { kind: 'caught', done: null, undo };
}

interface Replay {
  readonly base: string;
  readonly sha: string;
  readonly tip: string;
}

/** The head's work commits replayed on the tip in place, then its raise and dist made again there (regenerate.ts). */
function replay(deps: CatchUpDeps, regeneration: Regeneration, plan: ReplayPlan, at: Replay): Caught {
  const { git, gitBytes } = deps;
  const pathspec = workPathspec(regeneration);
  const own = ownDiff(gitBytes, at.base, at.sha, pathspec);
  git('reset', '--quiet', '--hard', at.tip);
  // A failed build may leave new files in the dist, which only this replay made.
  const undo = (): void => {
    git('clean', '-fdq', '--', regeneration.dist);
    git('reset', '--quiet', '--hard', at.sha);
  };
  const giveUp = (why: string): Caught => {
    undo();
    return { kind: 'refused', why };
  };
  for (const commit of plan.work) {
    try {
      git('cherry-pick', '--allow-empty', commit);
    } catch {
      git('cherry-pick', '--abort');
      return giveUp(`replaying its commit ${commit.slice(0, 9)} onto that tip conflicts: rebase it by hand, ${WITH_PLAN}`);
    }
  }
  if (ownDiff(gitBytes, at.tip, git('rev-parse', 'HEAD'), pathspec) !== own) return giveUp(`its work diff changes when replayed onto that tip: rebase it by hand, check it, ${WITH_PLAN}`);
  // workPathspec leaves the version files out, so work in one (T5869) is held equal outside the version the raise sets.
  const changed = plan.edited.find((file) => maskedAt(gitBytes, 'HEAD', file) !== maskedAt(gitBytes, at.sha, file));
  if (changed !== undefined) return giveUp(`its work in ${changed.path} reads otherwise when replayed onto that tip: rebase it by hand, check it, ${WITH_PLAN}`);
  try {
    return { kind: 'caught', done: regenerate(deps, regeneration, plan, at.tip), undo };
  } catch (error) {
    return giveUp(`making its version raise or dist again on that tip failed: ${messageOf(error)}`);
  }
}
