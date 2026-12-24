import { basename, dirname, resolve } from 'node:path';
import type { EntryKind, MoveProbe, ProgramsRead, TreeEntry, WorktreeFiles } from '../worktree/files.ts';
import type { GitOutcome, LocalBranch, LocalConfigEntry, LoggedCommit, WorktreeEntry, WorktreeGit } from '../worktree/git.ts';
import type { WorktreePorts } from '../worktree/remove.ts';

/** One thing in a fake tree: a folder, a file, or a link (a symlink or a junction) to `target`. */
export type FakeNode = { readonly kind: 'folder' } | { readonly kind: 'file' } | { readonly kind: 'link'; readonly target: string };

/**
 * An in-memory tree for `WorktreeFiles`, keyed by resolved paths, so `/w/t/a`, a `join` of it and the absolute path
 * the CLI resolves name one node on every platform. A node's parent folders exist without being listed; the
 * canonical spelling of a path is its resolved one.
 */
export class FakeWorktreeFiles implements WorktreeFiles {
  private readonly nodes = new Map<string, FakeNode>();
  /** Each path unlinkLink was called with, in order. */
  readonly unlinked: string[] = [];
  /** Each link makeLink made, as `path -> target`, in order. */
  readonly linked: string[] = [];
  /** Links whose unlink leaves them in place, as a system that did not remove them would. */
  readonly stuck = new Set<string>();
  /** Each folder removeEmptyFolder removed, in order. */
  readonly removedFolders: string[] = [];
  /** Folders a program keeps, whose removal fails with EBUSY as Windows fails one a program has as its working folder. */
  readonly busy = new Set<string>();
  /** Each folder makeFolder made, in order. */
  readonly madeFolders: string[] = [];
  /** Folders makeFolder fails on, as one the user may not write fails with EACCES. */
  readonly unmakeable = new Set<string>();
  /** The other programs and the folders they run in; none by default. */
  programs: ProgramsRead = { kind: 'read', programs: [] };
  /** What the Windows move probe finds; by default it is not needed, as on Linux and macOS. */
  probe: MoveProbe = { kind: 'not-needed' };
  /** Each folder the move probe was asked about. */
  readonly probed: string[] = [];

  constructor(nodes: Readonly<Record<string, FakeNode>> = {}) {
    for (const [path, node] of Object.entries(nodes)) {
      this.put(path, node);
    }
  }

  put(path: string, node: FakeNode): void {
    const key = resolve(path);
    this.nodes.set(key, node);
    for (const parent of ancestry(key).slice(1)) {
      if (!this.nodes.has(parent)) {
        this.nodes.set(parent, { kind: 'folder' });
      }
    }
  }

  /** Deletes the node at `path` and everything under it, as git removing a worktree folder would. */
  delete(path: string): void {
    const key = resolve(path);
    for (const name of [...this.nodes.keys()]) {
      if (ancestry(name).includes(key)) {
        this.nodes.delete(name);
      }
    }
  }

  private children(dir: string): string[] {
    return [...this.nodes.keys()].filter((name) => name !== dir && dirname(name) === dir);
  }

  async entries(dir: string): Promise<readonly TreeEntry[]> {
    const key = resolve(dir);
    return this.children(key).map((name) => ({ name: basename(name), kind: kindOf(this.nodes.get(name)) }));
  }

  async kindOf(path: string): Promise<EntryKind | 'missing'> {
    const node = this.nodes.get(resolve(path));
    return node === undefined ? 'missing' : kindOf(node);
  }

  async linkTarget(path: string): Promise<string> {
    const node = this.nodes.get(resolve(path));
    if (node?.kind !== 'link') {
      throw new Error(`EINVAL: not a link: ${path}`);
    }
    return resolve(node.target);
  }

  async entryCount(path: string): Promise<number | undefined> {
    const key = resolve(path);
    const node = this.nodes.get(key);
    if (node?.kind === 'link') {
      return this.entryCount(node.target);
    }
    return node?.kind === 'folder' ? this.children(key).length : undefined;
  }

  async unlinkLink(path: string): Promise<void> {
    const key = resolve(path);
    if (this.nodes.get(key)?.kind !== 'link') {
      throw new Error(`EPERM: not a link: ${path}`);
    }
    this.unlinked.push(key);
    if (!this.stuck.has(key)) {
      this.nodes.delete(key);
    }
  }

  async makeLink(path: string, target: string): Promise<void> {
    const key = resolve(path);
    if (this.nodes.has(key)) {
      throw new Error(`EEXIST: file already exists: ${path}`);
    }
    if (this.nodes.get(dirname(key))?.kind !== 'folder') {
      throw new Error(`ENOENT: no such folder: ${dirname(path)}`);
    }
    this.nodes.set(key, { kind: 'link', target });
    this.linked.push(`${key} -> ${resolve(target)}`);
  }

  async removeEmptyFolder(path: string): Promise<void> {
    const key = resolve(path);
    if (this.nodes.get(key)?.kind !== 'folder') {
      throw systemError('ENOTDIR', `not a folder: ${path}`);
    }
    if (this.children(key).length > 0) {
      throw systemError('ENOTEMPTY', `directory not empty, rmdir '${path}'`);
    }
    if (this.busy.has(key)) {
      throw systemError('EBUSY', `resource busy or locked, rmdir '${path}'`);
    }
    this.nodes.delete(key);
    this.removedFolders.push(key);
  }

  async makeFolder(path: string): Promise<void> {
    const key = resolve(path);
    if (this.unmakeable.has(key)) {
      throw systemError('EACCES', `permission denied, mkdir '${path}'`);
    }
    const node = this.nodes.get(key);
    if (node !== undefined && node.kind !== 'folder') {
      throw systemError('EEXIST', `file already exists, mkdir '${path}'`);
    }
    this.put(key, { kind: 'folder' });
    this.madeFolders.push(key);
  }

  async canonical(path: string): Promise<string | undefined> {
    const key = resolve(path);
    return this.nodes.has(key) ? key : undefined;
  }

  async workingFolders(): Promise<ProgramsRead> {
    return this.programs;
  }

  async moveProbe(folder: string): Promise<MoveProbe> {
    this.probed.push(resolve(folder));
    return this.probe;
  }
}

/** A path and each folder above it, up to its root. */
function ancestry(path: string): string[] {
  const chain = [path];
  for (let parent = dirname(path); parent !== chain.at(-1); parent = dirname(parent)) {
    chain.push(parent);
  }
  return chain;
}

/** An error with a Node system error's `code` and message, as fs/promises throws one. */
function systemError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function kindOf(node: FakeNode | undefined): EntryKind {
  return node?.kind === 'link' ? 'link' : node?.kind === 'folder' ? 'folder' : 'other';
}

/** What a fake git answers of one worktree. */
export interface FakeWorktreeAnswers {
  readonly top?: string | undefined;
  /** Every changed path; `changes` leaves out those at or under an excluded path. */
  readonly changes?: readonly string[] | undefined;
  readonly commitsNotOn?: number | undefined;
  readonly headCommitsNotOn?: number | undefined;
}

/**
 * What a fake git answers; an answer left out or undefined reads as unknown, as a git that cannot tell, so a test
 * spreads `{ top: undefined }` over a world's answers to take one away. A removal, a branch delete, a fetch or a
 * worktree add left out succeeds.
 */
export interface FakeGitAnswers extends FakeWorktreeAnswers {
  /**
   * Worktrees that answer for themselves, by top folder: each one's top is its folder, and what it leaves out reads as
   * for every other worktree.
   */
  readonly at?: Readonly<Record<string, FakeWorktreeAnswers>>;
  readonly worktrees?: readonly WorktreeEntry[] | undefined;
  /** Every tracked path; `tracked` returns those at or under an asked path. */
  readonly tracked?: readonly string[] | undefined;
  readonly defaultBase?: string | undefined;
  readonly subjectsNotOn?: number | undefined;
  /** The commit every branch points at. */
  readonly tip?: string | undefined;
  readonly bundling?: GitOutcome;
  readonly removal?: GitOutcome;
  readonly deletion?: GitOutcome;
  /** Every local branch; `hasBranch` answers whether it lists the asked one. */
  readonly branches?: readonly string[] | undefined;
  /** Every local branch with its tip, as `localBranches` lists them. */
  readonly localBranches?: readonly LocalBranch[] | undefined;
  /** The commits local branches hold and the base does not. */
  readonly offBase?: readonly LoggedCommit[] | undefined;
  /** The base's commits, newest first. */
  readonly baseLog?: readonly LoggedCommit[] | undefined;
  /** The patch id of each commit that changes anything, by id; `patchIds` answers from it, undefined as git that cannot tell. */
  readonly patches?: Readonly<Record<string, string>> | undefined;
  readonly fetching?: GitOutcome;
  /** Every branch of the remote with its tip, as its remote-tracking refs hold them. */
  readonly remoteBranches?: readonly LocalBranch[] | undefined;
  /** The commits the remote's branches hold and the base does not. */
  readonly remoteOffBase?: readonly LoggedCommit[] | undefined;
  /** How each remote branch's delete ends, by name; one left out is deleted. */
  readonly remoteDeletion?: Readonly<Record<string, GitOutcome>>;
  readonly adding?: GitOutcome;
  /** The URL of the remote `origin`. */
  readonly origin?: string | undefined;
  /** The config key whose `setLocalConfig` fails; every other one is set. */
  readonly configFailsOn?: string | undefined;
  /** The repository's own config, in order. Left out: git cannot read it. */
  readonly localConfig?: readonly LocalConfigEntry[] | undefined;
}

/** A `WorktreeGit` with set answers, which records each step that would change something. */
export class FakeWorktreeGit implements WorktreeGit {
  /** The changing steps asked for, such as `worktree remove /w/t in /w/main`. */
  readonly steps: string[] = [];
  /** The paths each `changes` call left out. */
  readonly excluded: (readonly string[])[] = [];
  /** The base each `commitsNotOn` call compared with. */
  readonly bases: string[] = [];
  /** The base each `headCommitsNotOn` call compared with. */
  readonly headBases: string[] = [];
  /** The ids each `patchIds` call asked for. */
  readonly patchReads: (readonly string[])[] = [];

  private readonly answers: FakeGitAnswers;
  /** Runs after a removal that succeeds, given the worktree's top, such as deleting it from a fake tree. */
  private readonly onRemove: (top: string) => void;

  constructor(answers: FakeGitAnswers = {}, onRemove: (top: string) => void = () => undefined) {
    this.answers = answers;
    this.onRemove = onRemove;
  }

  /** The answers for the worktree at `dir`: its own in `at` over the shared ones. */
  private answersAt(dir: string): FakeWorktreeAnswers {
    const own = Object.entries(this.answers.at ?? {}).find(([folder]) => resolve(folder) === resolve(dir));
    return own === undefined ? this.answers : { ...this.answers, top: own[0], ...own[1] };
  }

  topOf(path: string): string | undefined {
    return this.answersAt(path).top;
  }

  worktrees(): readonly WorktreeEntry[] | undefined {
    return this.answers.worktrees;
  }

  changes(top: string, excluded: readonly string[]): readonly string[] | undefined {
    this.excluded.push(excluded);
    return this.answersAt(top).changes?.filter((path) => !excluded.some((name) => underOrAt(path, name)));
  }

  tracked(_top: string, paths: readonly string[]): readonly string[] | undefined {
    return this.answers.tracked?.filter((file) => paths.some((name) => underOrAt(file, name)));
  }

  defaultBase(): string | undefined {
    return this.answers.defaultBase;
  }

  commitsNotOn(dir: string, _branch: string, base: string): number | undefined {
    this.bases.push(base);
    return this.answersAt(dir).commitsNotOn;
  }

  headCommitsNotOn(top: string, base: string): number | undefined {
    this.headBases.push(base);
    return this.answersAt(top).headCommitsNotOn;
  }

  subjectsNotOn(): number | undefined {
    return this.answers.subjectsNotOn;
  }

  tipOf(): string | undefined {
    return this.answers.tip;
  }

  bundle(mainDir: string, branch: string, base: string, file: string): GitOutcome {
    this.steps.push(`bundle create ${file} ${branch} ^${base} in ${mainDir}`);
    return this.answers.bundling ?? { ok: true };
  }

  removeWorktree(mainDir: string, top: string): GitOutcome {
    this.steps.push(`worktree remove ${top} in ${mainDir}`);
    const outcome = this.answers.removal ?? { ok: true };
    if (outcome.ok) {
      this.onRemove(top);
    }
    return outcome;
  }

  deleteBranch(mainDir: string, branch: string): GitOutcome {
    this.steps.push(`branch -D ${branch} in ${mainDir}`);
    return this.answers.deletion ?? { ok: true };
  }

  hasBranch(_dir: string, branch: string): boolean | undefined {
    return this.answers.branches?.includes(branch);
  }

  localBranches(): readonly LocalBranch[] | undefined {
    return this.answers.localBranches;
  }

  commitsOffBase(): readonly LoggedCommit[] | undefined {
    return this.answers.offBase;
  }

  baseLog(): readonly LoggedCommit[] | undefined {
    return this.answers.baseLog;
  }

  patchIds(_dir: string, ids: readonly string[]): ReadonlyMap<string, string> | undefined {
    this.patchReads.push(ids);
    const patches = this.answers.patches;
    if (patches === undefined) {
      return undefined;
    }
    return new Map(ids.flatMap((id) => (Object.hasOwn(patches, id) ? [[id, patches[id] ?? '']] : [])));
  }

  fetch(dir: string, remote: string, branch: string): GitOutcome {
    this.steps.push(`fetch ${remote} ${branch} in ${dir}`);
    return this.answers.fetching ?? { ok: true };
  }

  fetchRemote(dir: string, remote: string): GitOutcome {
    this.steps.push(`fetch --prune ${remote} in ${dir}`);
    return this.answers.fetching ?? { ok: true };
  }

  remoteBranches(): readonly LocalBranch[] | undefined {
    return this.answers.remoteBranches;
  }

  remoteCommitsOffBase(): readonly LoggedCommit[] | undefined {
    return this.answers.remoteOffBase;
  }

  bundleRemote(mainDir: string, remote: string, branch: string, base: string, file: string): GitOutcome {
    this.steps.push(`bundle create ${file} ${remote}/${branch} ^${base} in ${mainDir}`);
    return this.answers.bundling ?? { ok: true };
  }

  deleteRemoteBranch(mainDir: string, remote: string, branch: string, tip: string): GitOutcome {
    this.steps.push(`push ${remote} --delete ${branch} (lease ${tip}) in ${mainDir}`);
    const deletions = this.answers.remoteDeletion ?? {};
    return (Object.hasOwn(deletions, branch) ? deletions[branch] : undefined) ?? { ok: true };
  }

  addWorktree(mainDir: string, path: string, branch: string, base: string): GitOutcome {
    this.steps.push(`worktree add -b ${branch} ${path} ${base} in ${mainDir}`);
    return this.answers.adding ?? { ok: true };
  }

  originUrl(): string | undefined {
    return this.answers.origin;
  }

  setLocalConfig(dir: string, key: string, values: readonly [string, ...string[]]): GitOutcome {
    this.steps.push(`config --local ${key} = ${values.map((value) => JSON.stringify(value)).join(', ')} in ${dir}`);
    return this.answers.configFailsOn === key ? { ok: false, reason: 'could not lock config file' } : { ok: true };
  }

  localConfigMatching(_dir: string, keyPattern: string): readonly LocalConfigEntry[] | undefined {
    const pattern = new RegExp(keyPattern, 'u');
    return this.answers.localConfig?.filter((entry) => pattern.test(entry.key));
  }
}

function underOrAt(path: string, name: string): boolean {
  return path === name || path.startsWith(`${name}/`);
}

/** Worktree ports that see no worktree: no folder anywhere and a git that cannot answer. */
export function noWorktrees(): WorktreePorts {
  return { git: new FakeWorktreeGit(), files: new FakeWorktreeFiles() };
}
