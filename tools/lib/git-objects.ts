import { spawn } from 'node:child_process';
import { GitError, type Git } from './git.ts';

/**
 * Reads commits, trees and blobs from git's objects, never from the disk or the index: what a push sends, whatever the
 * checkout holds. Every call is plumbing with its options fixed, so no git config of the person's (a rename or text
 * conversion setting, a replaced object, ignored submodules) changes what is read.
 */

/** Runs git with `input` as its stdin and returns its raw stdout. Rejects with `GitError` on a non-zero exit. */
export type GitFeed = (args: readonly string[], input: string) => Promise<Buffer>;

/** A path as a tree holds it. */
export interface TreeEntry {
  /** From the repo root, with `/`. */
  readonly path: string;
  /** The id of the blob, or of a submodule's commit. */
  readonly id: string;
  /** A submodule: this repo holds its path only, no content. */
  readonly submodule: boolean;
}

/** A path as a commit adds or changes it. */
export interface AddedEntry extends TreeEntry {
  readonly commit: string;
}

/** A replaced object (`refs/replace/`) reads as its replacement here, while a push sends the original. */
const ORIGINALS = '--no-replace-objects';

const SUBMODULE_MODE = '160000';
const OBJECT_ID = /^[0-9a-f]{40,64}$/;

/** How many objects one git reads: enough that a whole tree takes a few, few enough that they fit in memory. */
export const OBJECTS_AT_ONCE = 2000;

/** A git in `cwd` that takes its input on stdin, run with `env` when given (a spec's isolated config). */
export function createGitFeed(cwd: string, env?: Readonly<Record<string, string>>): GitFeed {
  return (args, input) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', [...args], { cwd, windowsHide: true, ...(env === undefined ? {} : { env }) });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.on('error', (error) => reject(new GitError(args, '', error)));
      child.on('close', (code, signal) => {
        if (code === 0) resolve(Buffer.concat(stdout));
        else reject(new GitError(args, Buffer.concat(stderr).toString('utf8'), new Error(`ended with ${signal ?? `exit code ${code}`}`)));
      });
      // A git that ends before it read everything closes the pipe: its exit code above says why, not this error.
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    });
}

/** The commit `revision` names, as its full id; rejects when it names none. */
export async function commitId(git: Git, revision: string): Promise<string> {
  return (await git.text([ORIGINALS, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`])).trim();
}

/** The commits of `tip` that no remote-tracking ref of `remote` holds, newest first. */
export async function commitsNotOn(git: Git, tip: string, remote: string): Promise<string[]> {
  const listed = await git.text([ORIGINALS, 'rev-list', tip, '--not', `--remotes=${remote}`, '--']);
  return listed.split('\n').filter((line) => line !== '');
}

/** Every path of the commit's tree. */
export async function treeEntries(git: Git, commit: string): Promise<TreeEntry[]> {
  const listed = await git.text([ORIGINALS, 'ls-tree', '-r', '-z', '--full-tree', commit]);
  return splitNul(listed).map((line) => {
    const match = /^(\d{6}) \S+ ([0-9a-f]{40,64})\t(.+)$/s.exec(line);
    const [, mode, id, path] = match ?? [];
    if (mode === undefined || id === undefined || path === undefined) throw new Error(`unexpected git ls-tree line: ${line}`);
    return { path, id, submodule: mode === SUBMODULE_MODE };
  });
}

/**
 * Every path the commits add or change, each compared with every parent it has, so text a merge wrote while resolving
 * a conflict is there too, and a first commit adds all it holds. A rename is its new path; a deletion adds nothing.
 */
export async function addedEntries(feed: GitFeed, commits: readonly string[]): Promise<AddedEntry[]> {
  if (commits.length === 0) return [];
  const args = [ORIGINALS, 'diff-tree', '--stdin', '-r', '-m', '--root', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--diff-filter=d'];
  const tokens = splitNul((await feed(args, lines(commits))).toString('utf8'))[Symbol.iterator]();
  const entries: AddedEntry[] = [];
  let commit: string | undefined;
  for (const token of tokens) {
    if (OBJECT_ID.test(token)) {
      commit = token;
      continue;
    }
    const [, mode, id] = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]{40,64}) [A-Z]\d*$/.exec(token) ?? [];
    const path = tokens.next().value;
    if (commit === undefined || mode === undefined || id === undefined || path === undefined) throw new Error(`unexpected git diff-tree output: ${token}`);
    entries.push({ path, id, submodule: mode === SUBMODULE_MODE, commit });
  }
  return entries;
}

/** The content of each object, in the order given, read by a few gits and not one each. A missing object throws. */
export async function* readObjects(feed: GitFeed, ids: readonly string[], atOnce: number = OBJECTS_AT_ONCE): AsyncGenerator<Buffer> {
  for (let start = 0; start < ids.length; start += atOnce) {
    const asked = ids.slice(start, start + atOnce);
    yield* parseBatch(await feed([ORIGINALS, 'cat-file', '--batch'], lines(asked)), asked);
  }
}

/** `git cat-file --batch` answers `<id> <type> <size>`, the content and a line end per object, or `<id> missing`. */
function* parseBatch(output: Buffer, asked: readonly string[]): Generator<Buffer> {
  let at = 0;
  for (const id of asked) {
    const end = output.indexOf('\n', at);
    const header = end === -1 ? '' : output.toString('utf8', at, end);
    const [named, , size] = header.split(' ');
    const from = end + 1;
    const to = from + Number(size);
    if (named !== id || size === undefined || !/^\d+$/.test(size) || to >= output.length) throw new Error(`git cat-file did not give object ${id}: ${header === '' ? 'its output ended early' : header}`);
    yield output.subarray(from, to);
    at = to + 1;
  }
}

function lines(ids: readonly string[]): string {
  return ids.map((id) => `${id}\n`).join('');
}

function splitNul(output: string): string[] {
  return output.split('\0').filter((token) => token !== '');
}
