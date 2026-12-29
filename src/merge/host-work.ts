import { createHash } from 'node:crypto';
import type { HostCommit, HostCommitFile } from '../issues/host.ts';
import { shownLine } from '../outside-text/gateway.ts';
import { hunksHash, hunksLoseBytes } from '../outside-text/hash.ts';
import type { WorkCommit } from './work-commits.ts';

/**
 * One file's change as one record: what it is and how it changed, then the hash of its patch with every hunk header
 * cut, so a rebase over other lines keeps it; with no patch, its content's id, which moves with any change. A patch whose
 * lines lost a byte to U+FFFD carries both, as its text alone cannot show an edit of that byte: at worst a rebase asks
 * again. JSON, so no path holding a space or a newline can read as another file list (T5130 M1).
 */
function fileRecord(file: HostCommitFile): string {
  const patch = file.patch === null ? null : hunksHash(file.patch);
  const blob = file.patch === null || hunksLoseBytes(file.patch) ? file.blob : null;
  return JSON.stringify([file.status, file.previousPath, file.path, patch, blob]);
}

const byPath = (a: HostCommitFile, b: HostCommitFile): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * A code host's commits as work commits, oldest first (T5117), or the first commit no comparison may rest on: one the
 * host shows with no files and one parent. Locally git proves such a commit a no-op; from a host an empty list proves
 * nothing, so it is never dropped unread (T5130 M2).
 */
export type HostWork =
  | { readonly kind: 'work'; readonly commits: readonly WorkCommit[] }
  | { readonly kind: 'empty'; readonly commit: HostCommit };

/** `commits` as work commits: a merge commit as one, every other with a patch id hashed from its files in path order. */
export function hostWorkCommits(commits: readonly HostCommit[]): HostWork {
  const work: WorkCommit[] = [];
  for (const commit of commits) {
    if (commit.parents > 1) {
      work.push({ sha: commit.sha, subject: shownLine(commit.subject), merge: true, patch: '' });
      continue;
    }
    if (commit.files.length === 0) {
      return { kind: 'empty', commit };
    }
    const records = [...commit.files].sort(byPath).map(fileRecord);
    work.push({ sha: commit.sha, subject: shownLine(commit.subject), merge: false, patch: createHash('sha256').update(records.join('\n')).digest('hex') });
  }
  return { kind: 'work', commits: work };
}
