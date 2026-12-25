import type { GitRead } from '../core/git-run.ts';
import type { CommitAdds, PatchAdds, TagMessage } from '../secret-guard/git-adds.ts';
import { rangeArgs, type PushRange } from '../secret-guard/push-range.ts';
import type { SecretsGit } from '../secret-guard/secrets-git.ts';

/** Git's own words outside a repository, as the real reads give them. */
const NO_REPOSITORY = 'git rev-parse: fatal: not a git repository (or any of the parent directories): .git';

/**
 * A repository for `teamrig secrets`, in memory, with its top folder at `top` (undefined: git fails to name one, for the
 * reason `rootFailure`, by default that there is no repository). Its index adds `index` (undefined: git
 * cannot read it); it holds the commits in `known`; the log of a range lists `logs` under its `git log` arguments joined
 * by spaces (none when not listed), unless `logFails`. Each range read is kept in `read`, as that key. The annotated
 * tags an id names are its entry in `tags` (none: a commit), unless `tagFails`. The hooks folder of a repository
 * folder is its entry in `hookDirs` (none: git reads no repository there). A blob is its entry in `blobs`, keyed
 * `<revision>:<path>` (`:<path>` for the index; none: git cannot read it).
 */
export class FakeSecretsGit implements SecretsGit {
  index: PatchAdds | undefined = { paths: [], lines: [] };
  rootFailure = NO_REPOSITORY;
  readonly known = new Set<string>();
  readonly logs = new Map<string, readonly CommitAdds[]>();
  readonly tags = new Map<string, readonly TagMessage[]>();
  readonly hookDirs = new Map<string, string>();
  readonly blobs = new Map<string, string>();
  readonly read: string[] = [];
  logFails = false;
  tagFails = false;
  private readonly top: string | undefined;

  constructor(top: string | undefined) {
    this.top = top;
  }

  root(): GitRead<string> {
    return this.top === undefined ? { ok: false, reason: this.rootFailure } : { ok: true, value: this.top };
  }

  staged(): GitRead<PatchAdds> {
    return this.index === undefined ? { ok: false, reason: 'git diff: fatal: index file corrupt' } : { ok: true, value: this.index };
  }

  isCommit(_dir: string, sha: string): boolean {
    return this.known.has(sha);
  }

  commits(_dir: string, range: PushRange): GitRead<CommitAdds[]> {
    const key = rangeArgs(range).join(' ');
    this.read.push(key);
    return this.logFails ? { ok: false, reason: 'git log: fatal: bad object' } : { ok: true, value: [...(this.logs.get(key) ?? [])] };
  }

  tagMessages(_dir: string, sha: string): GitRead<TagMessage[]> {
    return this.tagFails ? { ok: false, reason: 'git cat-file: fatal: bad file' } : { ok: true, value: [...(this.tags.get(sha) ?? [])] };
  }

  hooksDir(dir: string): string | undefined {
    return this.hookDirs.get(dir);
  }

  blob(_dir: string, revision: string, path: string): string | undefined {
    return this.blobs.get(`${revision}:${path}`);
  }
}
