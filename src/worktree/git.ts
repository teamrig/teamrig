import { outcome, queriesBy, QUERY_MAX_BYTES, queryBytes, retryUnanswered, runGit, type BytesQuery, type GitOutcome, type GitRunner } from '../core/git-run.ts';
import { WORK_LOG_OPTIONS, workCommitsOfLog } from '../merge/git.ts';

export type { GitOutcome };

/** Long enough for git to delete a large worktree. */
const REMOVE_TIMEOUT_MS = 120_000;
/** Long enough to fetch over a slow link, or for git to write out a large worktree. */
const ADD_TIMEOUT_MS = 120_000;

/** One worktree as `git worktree list --porcelain` lists it. */
export interface WorktreeEntry {
  /** Its folder, as git spells it (forward slashes on Windows too). */
  readonly path: string;
  /** The branch checked out there, such as `t4-parser`; undefined on a detached HEAD or a bare repository. */
  readonly branch: string | undefined;
  /** Why it is locked (empty when no reason was given); undefined when it is not locked. */
  readonly locked: string | undefined;
  /** The full id of the commit checked out there; undefined in a bare repository or before its first commit. */
  readonly head: string | undefined;
}

/** A local branch and the commit it points at. */
export interface LocalBranch {
  readonly name: string;
  readonly tip: string;
}

/** One commit as `git log` lists it. */
export interface LoggedCommit {
  readonly id: string;
  /** Its parents' ids: none for a root commit, two or more for a merge. */
  readonly parents: readonly string[];
  readonly subject: string;
}

/**
 * What `teamrig worktree add`, `worktree remove` and `branch prune` ask of git. Each query reads as undefined when git cannot answer it (no git
 * on PATH, no repository, an unknown ref), so the caller refuses instead of guessing.
 */
export interface WorktreeGit {
  /** The top folder of the worktree that holds `dir`. */
  topOf(dir: string): string | undefined;
  /** Every worktree of the repository `dir` belongs to, the main one first. */
  worktrees(dir: string): readonly WorktreeEntry[] | undefined;
  /** The paths with uncommitted changes or untracked files in the worktree at `top`, leaving out `excluded` (paths relative to `top`). */
  changes(top: string, excluded: readonly string[]): readonly string[] | undefined;
  /** The paths git tracks at or under each of `paths` (relative to `top`), relative to `top`. */
  tracked(top: string, paths: readonly string[]): readonly string[] | undefined;
  /** The branch `origin/HEAD` names, such as `origin/main`. */
  defaultBase(dir: string): string | undefined;
  /**
   * How many commits of `branch` have no equal change on `base`: 0 when `base` holds them all, by ancestry or as
   * the same patches under new ids, as a rebase merge leaves them.
   */
  commitsNotOn(dir: string, branch: string, base: string): number | undefined;
  /** How many commits of the HEAD checked out at `top` have no equal change on `base`, counted as `commitsNotOn` counts them. */
  headCommitsNotOn(top: string, base: string): number | undefined;
  /**
   * How many commits of `branch` (merges left out) have no equal change on `base` and a subject no commit of `base` has:
   * 0 when each one `commitsNotOn` counts landed under its own subject, as a rebase merge that changed its patch leaves
   * it (T5506). A subject proves less than a patch, so the caller keeps a copy of such a branch before deleting it.
   */
  subjectsNotOn(dir: string, branch: string, base: string): number | undefined;
  /** The full id of the commit `branch` points at. */
  tipOf(dir: string, branch: string): string | undefined;
  /** `git bundle create` of the commits of `branch` not on `base` into `file`, run in `mainDir`, so the branch can be fetched back from it. */
  bundle(mainDir: string, branch: string, base: string, file: string): GitOutcome;
  /** `git worktree remove` of the worktree at `top`, run in `mainDir`; never forced. */
  removeWorktree(mainDir: string, top: string): GitOutcome;
  /** Deletes `branch`, run in `mainDir`; the caller has checked that every commit of it is on its base. */
  deleteBranch(mainDir: string, branch: string): GitOutcome;
  /** Whether the repository `dir` belongs to has a local branch `branch`. */
  hasBranch(dir: string, branch: string): boolean | undefined;
  /** Every local branch of the repository `dir` belongs to. */
  localBranches(dir: string): readonly LocalBranch[] | undefined;
  /** Every commit some local branch holds and `base` does not, merges too: one read for all branches. */
  commitsOffBase(dir: string, base: string): readonly LoggedCommit[] | undefined;
  /** Every commit of `base`, merges too, newest first in topological order: each before the commits it is built on. */
  baseLog(dir: string, base: string): readonly LoggedCommit[] | undefined;
  /**
   * The patch id (merge/work-commits.ts `patchIdOf`) of each of the commits `ids` that changes anything, by id: a merge
   * commit, or one whose diff is empty, is not in the map. Ids as git printed them, never a ref.
   */
  patchIds(dir: string, ids: readonly string[]): ReadonlyMap<string, string> | undefined;
  /** `git fetch` of `branch` from `remote`, run in `dir`, so `<remote>/<branch>` is the remote's newest. */
  fetch(dir: string, remote: string, branch: string): GitOutcome;
  /** `git fetch --prune` of every branch of `remote`, run in `dir`, so its remote-tracking branches are the remote's own, one deleted there gone here too. */
  fetchRemote(dir: string, remote: string): GitOutcome;
  /** Every branch of `remote` as its remote-tracking refs hold them, by its name there; the remote's symbolic HEAD left out. */
  remoteBranches(dir: string, remote: string): readonly LocalBranch[] | undefined;
  /** Every commit some remote-tracking branch of `remote` holds and `base` does not, merges too: one read for all its branches. */
  remoteCommitsOffBase(dir: string, remote: string, base: string): readonly LoggedCommit[] | undefined;
  /** `git bundle create` of the commits of `remote`'s branch `branch`, as its remote-tracking ref holds it, not on `base` into `file`, run in `mainDir`. */
  bundleRemote(mainDir: string, remote: string, branch: string, base: string, file: string): GitOutcome;
  /**
   * Deletes `branch` on `remote` with git's own credentials, run in `mainDir`, only while it still points at `tip`: a
   * branch someone added a commit to since it was read is kept, as git refuses the lease.
   */
  deleteRemoteBranch(mainDir: string, remote: string, branch: string, tip: string): GitOutcome;
  /** `git worktree add` of the new branch `branch` at `path`, from `base` and with no upstream, run in `mainDir`. */
  addWorktree(mainDir: string, path: string, branch: string, base: string): GitOutcome;
  /** The URL of the remote `origin` in the repository `dir` belongs to. */
  originUrl(dir: string): string | undefined;
  /** Sets `key` in the repository's own config (`--local`) to exactly `values`, in order, replacing any it held. */
  setLocalConfig(dir: string, key: string, values: readonly [string, ...string[]]): GitOutcome;
  /**
   * Every key and value in the repository's own config (`--local`) whose key matches the regular expression `keyPattern`,
   * in the config's order, a key set many times once per value: none when no key matches.
   */
  localConfigMatching(dir: string, keyPattern: string): readonly LocalConfigEntry[] | undefined;
}

/** One value of a key in a repository's config. */
export interface LocalConfigEntry {
  /** The key as git prints it: section and name lowercased, a subsection as written, such as `credential.https://forge.test.helper`. */
  readonly key: string;
  readonly value: string;
}

/**
 * The output of `git config -z --get-regexp`: each entry is the key, a line break, the value, then NUL; a key with no
 * value at all (`[section] key`) has no line break, and reads as an empty value.
 */
export function parseConfigEntries(text: string): LocalConfigEntry[] {
  return fields(text).map((entry) => {
    const end = entry.indexOf('\n');
    return end === -1 ? { key: entry, value: '' } : { key: entry.slice(0, end), value: entry.slice(end + 1) };
  });
}

const BRANCH_REF = 'refs/heads/';

/** Long enough for git to list the history of a large repository. */
const LOG_TIMEOUT_MS = 60_000;
/** The separator between the fields of one line of {@link LOG_FORMAT} or {@link BRANCH_FORMAT}: no id, ref name or subject holds it. */
const UNIT = '\x1f';
/** One commit per line: its id, its parents' ids (space-separated), its subject. */
const LOG_FORMAT = '--format=%H%x1f%P%x1f%s';
/** How many commit ids one `patchIds` read names, so its command line stays far below the 32K characters Windows allows. */
const PATCH_BATCH = 200;
/** One branch per line: its tip, then its full ref name. */
const BRANCH_FORMAT = '--format=%(objectname)%1f%(refname)';

/** Non-empty lines, whatever the line ends. */
function lines(text: string): string[] {
  return text.replaceAll('\r\n', '\n').split('\n').filter((line) => line !== '');
}

/** The output of `git log` in {@link LOG_FORMAT}; undefined when a line is not one it prints. */
export function parseLog(text: string): LoggedCommit[] | undefined {
  const commits: LoggedCommit[] = [];
  for (const line of lines(text)) {
    const [id, parents, ...subject] = line.split(UNIT);
    if (id === undefined || id === '' || parents === undefined) {
      return undefined;
    }
    commits.push({ id, parents: parents.split(' ').filter((parent) => parent !== ''), subject: subject.join(UNIT) });
  }
  return commits;
}

/** The output of `git for-each-ref` in {@link BRANCH_FORMAT} over `refs/heads`; undefined when a line is not one it prints. */
export function parseBranches(text: string): LocalBranch[] | undefined {
  const branches: LocalBranch[] = [];
  for (const line of lines(text)) {
    const [tip, ref] = line.split(UNIT);
    if (tip === undefined || tip === '' || ref?.startsWith(BRANCH_REF) !== true) {
      return undefined;
    }
    branches.push({ name: ref.slice(BRANCH_REF.length), tip });
  }
  return branches;
}

/** One remote-tracking ref per line: its tip, its full ref name, and the ref it points to when it is symbolic. */
const REMOTE_FORMAT = '--format=%(objectname)%1f%(refname)%1f%(symref)';

/**
 * The output of `git for-each-ref` in {@link REMOTE_FORMAT} over `refs/remotes/<remote>/`, each branch by its name on
 * the remote; a symbolic ref (the remote's HEAD) is left out. Undefined when a line is not one it prints.
 */
export function parseRemoteBranches(text: string, remote: string): LocalBranch[] | undefined {
  const prefix = `refs/remotes/${remote}/`;
  const branches: LocalBranch[] = [];
  for (const line of lines(text)) {
    const [tip, ref, symref = ''] = line.split(UNIT);
    if (tip === undefined || tip === '' || ref?.startsWith(prefix) !== true) {
      return undefined;
    }
    if (symref === '') {
      branches.push({ name: ref.slice(prefix.length), tip });
    }
  }
  return branches;
}

/** NUL-separated fields, without the empty one after the last NUL. */
function fields(text: string): string[] {
  return text.split('\0').filter((field) => field !== '');
}

/** A path git reads as written: no glob, no magic of its own. */
function literal(path: string): string {
  return `:(literal)${path}`;
}

/** The output of `git worktree list --porcelain`: one block per worktree, a blank line between blocks. */
export function parseWorktreeList(text: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const block of text.replaceAll('\r\n', '\n').split('\n\n')) {
    const lines = block.split('\n');
    const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
    if (path === undefined) {
      continue;
    }
    const branchRef = lines.find((line) => line.startsWith('branch '))?.slice('branch '.length);
    const lockLine = lines.find((line) => line === 'locked' || line.startsWith('locked '));
    const head = lines.find((line) => line.startsWith('HEAD '))?.slice('HEAD '.length);
    entries.push({
      path,
      branch: branchRef?.startsWith(BRANCH_REF) === true ? branchRef.slice(BRANCH_REF.length) : undefined,
      locked: lockLine === undefined ? undefined : lockLine.slice('locked'.length).trim(),
      head: head === undefined || /^0+$/u.test(head) ? undefined : head,
    });
  }
  return entries;
}

/**
 * The paths of `git status --porcelain=v1 -z`: each entry is `XY path`, and a rename or copy adds its source as
 * the next field, which names the same change and is skipped.
 */
export function parseStatus(text: string): string[] {
  const paths: string[] = [];
  const parts = fields(text);
  for (let index = 0; index < parts.length; index += 1) {
    const entry = parts[index] ?? '';
    paths.push(entry.slice(3));
    if (/^[RC]|^.[RC]/.test(entry)) {
      index += 1;
    }
  }
  return paths;
}

/**
 * The worktree port over `run`: its queries through {@link queriesBy}, each asked again once when git stalled, its
 * changing steps run once. `bytesOf` runs the one query whose answer is hashed, so it is kept as bytes.
 */
export function worktreeGit(run: GitRunner, bytesOf: BytesQuery = queryBytes): WorktreeGit {
  const ask = retryUnanswered(run);
  const { query, queryLine } = queriesBy(run);
  /** A query over a repository's whole history, given the time that takes; its stdout when git exits 0, else undefined. */
  const logQuery = (dir: string, args: readonly string[]): string | undefined => query(dir, args, LOG_TIMEOUT_MS);

  /** How many commits of `ref` (a full ref name, or `HEAD`) have no equal change on `base`; undefined when git cannot tell. */
  const refCommitsNotOn = (dir: string, ref: string, base: string): number | undefined => {
    // Both must name a commit; the caller refuses a base that starts with `-`, which git would read as an option.
    if (queryLine(dir, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) === undefined || queryLine(dir, ['rev-parse', '--verify', '-q', `${base}^{commit}`]) === undefined) {
      return undefined;
    }
    // Exit 0: base holds the tip; 1: it does not; anything else: git could not tell.
    const ancestor = ask(dir, ['merge-base', '--is-ancestor', ref, base]).status;
    if (ancestor === 0) {
      return 0;
    }
    if (ancestor !== 1) {
      return undefined;
    }
    // `git cherry` marks each commit of the ref `-` when base has an equal change (same patch id), else `+`.
    const cherry = query(dir, ['cherry', base, ref]);
    return cherry === undefined ? undefined : cherry.split('\n').filter((line) => line.startsWith('+')).length;
  };

  /** The subjects `git log` prints for `range`, merges left out, one per commit; undefined when git cannot tell. */
  const subjects = (dir: string, range: readonly string[]): string[] | undefined => {
    const text = query(dir, ['log', '--no-merges', '--format=%s', ...range]);
    return text?.replaceAll('\r\n', '\n').split('\n').filter((line) => line !== '');
  };

  return {
    topOf: (dir) => queryLine(dir, ['rev-parse', '--show-toplevel']),
    worktrees(dir) {
      const text = query(dir, ['worktree', 'list', '--porcelain']);
      return text === undefined ? undefined : parseWorktreeList(text);
    },
    changes(top, excluded) {
      const pathspecs = ['.', ...excluded.map((path) => `:(exclude,literal)${path}`)];
      const text = query(top, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--', ...pathspecs]);
      return text === undefined ? undefined : parseStatus(text);
    },
    tracked(top, paths) {
      if (paths.length === 0) {
        return [];
      }
      const text = query(top, ['ls-files', '-z', '--', ...paths.map(literal)]);
      return text === undefined ? undefined : fields(text);
    },
    defaultBase: (dir) => queryLine(dir, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']),
    commitsNotOn: (dir, branch, base) => refCommitsNotOn(dir, `${BRANCH_REF}${branch}`, base),
    // Run in the worktree's own folder, `HEAD` is that worktree's, not the main checkout's.
    headCommitsNotOn: (top, base) => refCommitsNotOn(top, 'HEAD', base),
    subjectsNotOn(dir, branch, base) {
      const ref = `${BRANCH_REF}${branch}`;
      if (refCommitsNotOn(dir, ref, base) === undefined) {
        return undefined;
      }
      // `--cherry-pick --right-only` keeps the branch's commits with no equal patch on base, as `git cherry` marks `+`;
      // a rebased copy of one sits on base past where the two parted, so only `ref..base` is searched for its subject.
      const own = subjects(dir, ['--cherry-pick', '--right-only', `${base}...${ref}`]);
      const landed = subjects(dir, [`${ref}..${base}`]);
      if (own === undefined || landed === undefined) {
        return undefined;
      }
      const onBase = new Set(landed);
      return own.filter((subject) => !onBase.has(subject)).length;
    },
    tipOf: (dir, branch) => queryLine(dir, ['rev-parse', '--verify', '-q', `${BRANCH_REF}${branch}^{commit}`]),
    // The file is an absolute path and the caller refuses a base that starts with `-`, so neither reads as an option.
    bundle: (mainDir, branch, base, file) => outcome(run(mainDir, ['bundle', 'create', '--quiet', file, `${BRANCH_REF}${branch}`, `^${base}`], ADD_TIMEOUT_MS), 'git bundle create'),
    removeWorktree: (mainDir, top) => outcome(run(mainDir, ['worktree', 'remove', top], REMOVE_TIMEOUT_MS), 'git worktree remove'),
    // A branch name never starts with `-` (git refuses one), so it cannot read as an option.
    deleteBranch: (mainDir, branch) => outcome(run(mainDir, ['branch', '-D', branch]), 'git branch -D'),
    hasBranch(dir, branch) {
      // Exit 0: the ref exists; 1: it does not; anything else: git could not tell.
      const status = ask(dir, ['show-ref', '--verify', '--quiet', `${BRANCH_REF}${branch}`]).status;
      return status === 0 ? true : status === 1 ? false : undefined;
    },
    localBranches(dir) {
      const text = query(dir, ['for-each-ref', BRANCH_FORMAT, BRANCH_REF]);
      return text === undefined ? undefined : parseBranches(text);
    },
    // The caller refuses a base that starts with `-`, which git would read as an option.
    commitsOffBase(dir, base) {
      const text = logQuery(dir, ['log', LOG_FORMAT, '--branches', '--not', base]);
      return text === undefined ? undefined : parseLog(text);
    },
    baseLog(dir, base) {
      const text = logQuery(dir, ['log', '--topo-order', LOG_FORMAT, base]);
      return text === undefined ? undefined : parseLog(text);
    },
    patchIds(dir, ids) {
      const patches = new Map<string, string>();
      for (let at = 0; at < ids.length; at += PATCH_BATCH) {
        // --no-walk: each named commit alone, not its history. A user's diff.relative would cut the diff, as in merge/git.ts.
        const log = bytesOf(dir, ['-c', 'diff.relative=false', 'log', '--no-walk=unsorted', ...WORK_LOG_OPTIONS, '--end-of-options', ...ids.slice(at, at + PATCH_BATCH)], '', QUERY_MAX_BYTES, LOG_TIMEOUT_MS);
        if (log === undefined) {
          return undefined;
        }
        for (const commit of workCommitsOfLog(log)) {
          if (!commit.merge) {
            patches.set(commit.sha, commit.patch);
          }
        }
      }
      return patches;
    },
    // The remote and branch come from origin/HEAD, never from the caller's words, so neither starts with `-`.
    fetch: (dir, remote, branch) => outcome(run(dir, ['fetch', '--quiet', remote, branch], ADD_TIMEOUT_MS), 'git fetch'),
    // The remote is the fixed name the caller reads branches of (origin), so it never starts with `-`.
    fetchRemote: (dir, remote) => outcome(run(dir, ['fetch', '--quiet', '--prune', remote], ADD_TIMEOUT_MS), 'git fetch'),
    remoteBranches(dir, remote) {
      const text = query(dir, ['for-each-ref', REMOTE_FORMAT, `refs/remotes/${remote}/`]);
      return text === undefined ? undefined : parseRemoteBranches(text, remote);
    },
    // The caller refuses a base that starts with `-`, which git would read as an option.
    remoteCommitsOffBase(dir, remote, base) {
      const text = logQuery(dir, ['log', LOG_FORMAT, `--remotes=${remote}`, '--not', base]);
      return text === undefined ? undefined : parseLog(text);
    },
    bundleRemote: (mainDir, remote, branch, base, file) =>
      outcome(run(mainDir, ['bundle', 'create', '--quiet', file, `refs/remotes/${remote}/${branch}`, `^${base}`], ADD_TIMEOUT_MS), 'git bundle create'),
    // Full ref names, so no branch name reads as an option or as another ref; the lease makes git refuse a branch moved since its read.
    deleteRemoteBranch: (mainDir, remote, branch, tip) =>
      outcome(run(mainDir, ['push', '--quiet', `--force-with-lease=${BRANCH_REF}${branch}:${tip}`, remote, '--delete', `${BRANCH_REF}${branch}`], ADD_TIMEOUT_MS), 'git push --delete'),
    // The caller gives an absolute path and a branch name it checked starts with a letter or digit, so neither reads as an option.
    addWorktree: (mainDir, path, branch, base) => outcome(run(mainDir, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, path, base], ADD_TIMEOUT_MS), 'git worktree add'),
    originUrl: (dir) => queryLine(dir, ['remote', 'get-url', 'origin']),
    setLocalConfig(dir, key, values) {
      // git config takes no `--` (it would store it as the value), so a word starting with `-` is refused, never run.
      const option = [key, ...values].find((word) => word.startsWith('-'));
      if (option !== undefined) {
        return { ok: false, reason: `git config would read ${option} as an option` };
      }
      const [first, ...more] = values;
      let set = outcome(run(dir, ['config', '--local', '--replace-all', key, first]), 'git config');
      for (const value of more) {
        if (!set.ok) {
          return set;
        }
        set = outcome(run(dir, ['config', '--local', '--add', key, value]), 'git config');
      }
      return set;
    },
    localConfigMatching(dir, keyPattern) {
      if (keyPattern.startsWith('-')) {
        return undefined;
      }
      // -z: each entry ends in NUL, so a value holding a line break stays one. Exit 1: no key matches.
      const read = ask(dir, ['config', '--local', '-z', '--get-regexp', keyPattern]);
      if (read.status === 1 && read.unanswered === undefined) {
        return [];
      }
      return read.status === 0 ? parseConfigEntries(read.stdout) : undefined;
    },
  };
}

/** The git CLI. */
export const GIT_WORKTREES: WorktreeGit = worktreeGit(runGit);
