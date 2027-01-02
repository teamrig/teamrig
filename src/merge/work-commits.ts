import { createHash } from 'node:crypto';

/** One commit a branch carries over its base. */
export interface WorkCommit {
  readonly sha: string;
  readonly subject: string;
  /** A merge commit, whose own changes no patch shows. */
  readonly merge: boolean;
  /**
   * The commit's patch id, like `git patch-id` (what `git range-diff` marks `=`): a hash of its diff with hunk
   * positions and blob ids dropped, so a rebase over other lines keeps it, while any change to its lines moves it.
   * Empty for a merge commit. Two ids compare only when one reader made both.
   */
  readonly patch: string;
}

export const named = (commit: WorkCommit): string => `${commit.sha.slice(0, 9)} "${commit.subject}"`;

/** How a hunk header (`@@ -12,3 +12,4 @@ heading`) starts: where the hunk sits and the base's nearby line, both moved by a rebase. */
const HUNK_HEADER = '@@ ';
/** How an `index <blob>..<blob> <mode>` line starts: its blob ids change with any line of the file a rebase brings in. */
const INDEX_LINE = 'index ';

/**
 * `patch` with each hunk header cut to `@@`. A line ends at a newline only, as git ends it: a multi-line pattern would
 * also end one at a CR, U+2028 or U+2029 inside it, and the id must count every character of a changed line (T8323).
 */
export function cutHunkHeaders(patch: string): string {
  return patch
    .split('\n')
    .map((line) => (line.startsWith(HUNK_HEADER) ? '@@' : line))
    .join('\n');
}

/**
 * The patch id of one commit's diff as git prints it with `--binary --full-index` (T5900): a hash of the diff with
 * each hunk header cut to `@@` and its `index` lines dropped, so a rebase over other lines keeps it. Unlike
 * `git patch-id`, whitespace counts (an indent is code in YAML or Python) and a binary change hashes its content, not
 * one fixed line. It takes the bytes git printed, so a caller cannot hand it text whose decoding lost some (T8325).
 */
export function patchIdOf(diff: Buffer): string {
  // latin1 gives each byte one character, and the hash turns each back into its byte.
  const kept = diff.toString('latin1').split('\n').filter((line) => !line.startsWith(INDEX_LINE));
  return createHash('sha256').update(cutHunkHeaders(kept.join('\n')), 'latin1').digest('hex');
}

/**
 * The leading run of `approved`'s work commits whose patch one of `main`'s work commits carries (T3343): a branch
 * stacked on a parent branch that rebase-merged first carries the parent's work under its old shas, which main holds
 * under new ones. Its approval covers only the commits after the run. Empty when no commit leads with a landed patch,
 * and when every one is landed, which leaves no work of the branch's own to approve. A landed commit after the
 * branch's own work stays its own, so a head that drops it differs from the approved one.
 */
export function landedRun(approved: readonly WorkCommit[], main: readonly WorkCommit[]): readonly WorkCommit[] {
  const onMain = new Set(main.filter((commit) => !commit.merge).map((commit) => commit.patch));
  const own = approved.findIndex((commit) => commit.merge || !onMain.has(commit.patch));
  return own === -1 ? [] : approved.slice(0, own);
}

/**
 * How `head`'s work commits differ from `approved`'s, each change named (changed, dropped, added, reordered); empty
 * when they are the same patches in the same order, all a rebase leaves that `git range-diff` marks `=` throughout.
 * A merge commit on either side always differs: its own changes have no patch to compare.
 */
export function workChanges(approved: readonly WorkCommit[], head: readonly WorkCommit[]): string[] {
  const merges = [...approved, ...head].filter((commit) => commit.merge).map((commit) => `merge commit ${named(commit)}: rebase it away`);
  const unmatched = head.filter((commit) => !commit.merge);
  const missing: WorkCommit[] = [];
  for (const commit of approved.filter((one) => !one.merge)) {
    const at = unmatched.findIndex((other) => other.patch === commit.patch);
    if (at === -1) missing.push(commit);
    else unmatched.splice(at, 1);
  }
  const changes = [...merges];
  for (const commit of missing) {
    const at = unmatched.findIndex((other) => other.subject === commit.subject);
    if (at === -1) {
      changes.push(`dropped ${named(commit)}`);
    } else {
      changes.push(`changed ${named(commit)}, now ${unmatched[at]?.sha.slice(0, 9) ?? ''}`);
      unmatched.splice(at, 1);
    }
  }
  changes.push(...unmatched.map((commit) => `added ${named(commit)}`));
  if (changes.length === 0 && approved.some((commit, i) => commit.patch !== head[i]?.patch)) {
    changes.push(`reordered, now ${head.map((commit) => commit.sha.slice(0, 9)).join(', ')}`);
  }
  return changes;
}
