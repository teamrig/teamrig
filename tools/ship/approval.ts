import { createHash } from 'node:crypto';
import type { KitReader } from '../../src/cli/kit.ts';
import { RefusedError } from '../../src/cli/runtime.ts';
import { answererClearance, overlapsOf, refusedClearance as refused, sensitivePathsOf, type MergeClearance, type OpenBranch } from '../../src/cli/approval-clearance.ts';
import { mergeStandingOf, tabCallerOf, type MergeStanding } from '../../src/cli/ship-approval.ts';
import { ENV, type Env } from '../../src/core/home.ts';
import { answerNamesHead, approvedTaskOf, isCommitSha } from '../../src/register/approval.ts';
import { landedRun, type WorkCommit, workChanges } from '../../src/merge/work-commits.ts';
import { branchTaskOf } from '../../src/worktree/branch-task.ts';
import { profileFor, slugOf, type RepoProfile } from './repos.ts';
import { shipsInVersions, shipVersionFileOf, TEAMRIG_RELEASE_STAMPS, versionIn, type ReleaseStamp, type Version, type VersionFile } from './version-bump.ts';

/**
 * The variable Claude Code names a tab's session by. The ship tool is this repo's own and runs only from a Claude
 * Code tab, so it holds the name itself; the plugin's code asks its host adapter and names no host's variable.
 */
const TAB_VARIABLE = 'CLAUDE_CODE_SESSION_ID';

/**
 * The task a branch is cut for, read as the plugin reads it (`branchTaskOf`), so a branch `teamrig worktree add --task`
 * names by delivery.branches (`fix/t3164-rate-fit`) merges too (T3193); null for a branch named for no task.
 */
export function taskOfBranch(branch: string): string | null {
  return branchTaskOf(branch) ?? null;
}

/**
 * Whether `standing.caller` may merge `head`, the branch tip of task `taskId`, on the approval it names (`--approved`).
 * In order:
 * - the task must exist and be the caller's own: only the session that made a change merges it (rule 2), the lead too;
 * - a caller nobody approves (a root team's lead) clears itself;
 * - else `approved` must be a sha `head` starts with, the task must hold one of its approvers' approval
 *   (`approvedTaskOf`, as the push guard reads it), and that answer's note must name a sha `head` starts with, so an
 *   approval of an earlier head never clears a later one;
 * - failing that, the answerer's merge reads the paths its head changes (`reads`, only then) and is cleared by
 *   `answererClearance` (owner order, T3448).
 */
export function mergeClearance(standing: MergeStanding, taskId: string, head: string, approved: string | null, reads: ChangeReads): MergeClearance {
  const { caller, task, approvers } = standing;
  if (task === undefined) {
    return refused(`the register holds no task ${taskId}, the branch's task`);
  }
  if (task.owner !== caller) {
    return refused(`${taskId} is ${task.owner}'s: only its owner merges it, not ${caller}`);
  }
  if (approvers.length === 0) {
    return { kind: 'self' };
  }
  if (approved === null) {
    return refused(`name the approved head with --approved <sha>: ${caller}'s merge needs the approval of ${approvers.join(' or ')}`);
  }
  if (!isCommitSha(approved) || !head.startsWith(approved)) {
    return refused(`--approved ${approved} is not the branch head ${head}`);
  }
  const answered = approvedTaskOf([task], caller, approvers);
  if (answered !== undefined && answerNamesHead(task, head)) {
    return { kind: 'approved', by: answered.by };
  }
  const unapproved =
    answered === undefined
      ? `${taskId} (${task.status}) holds no approval of ${approvers.join(' or ')}: set it waiting approval:${approvers[0]} and ask for it naming ${head}`
      : `${answered.by}'s approval of ${taskId} names no sha of the head ${head}: ask ${answered.by} to approve naming it`;
  if (caller !== standing.answerer) {
    return refused(unapproved);
  }
  const paths = reads.changedPaths(head);
  return answererClearance(standing, task, head, unapproved, {
    paths: paths.length,
    sensitive: sensitivePathsOf(paths, standing),
    overlaps: overlapsOf(paths, openBranchesOf(reads, standing, taskId)),
  });
}

/**
 * The open branches of other sessions' tasks (T3448): each branch of the repo, local or origin's, named for a task the
 * register holds unshipped (`standing.open`) that is neither the merging task nor the caller's, with the paths it
 * changes, read only for those.
 */
export function openBranchesOf(reads: ChangeReads, standing: Pick<MergeStanding, 'caller' | 'open'>, taskId: string): readonly OpenBranch[] {
  return reads.taskBranches().flatMap(({ task, ref }) => {
    const owner = standing.open.get(task);
    return owner === undefined || owner === standing.caller || task === taskId ? [] : [{ task, owner, paths: reads.changedPaths(ref) }];
  });
}

/** A branch of the repo named for a task (`taskOfBranch`), by its full ref. */
export interface TaskBranch {
  readonly task: string;
  readonly ref: string;
}

/** The repo's local and origin's branches named for a task, read by `git for-each-ref`. */
export function taskBranchesOf(git: GitText): readonly TaskBranch[] {
  return git(['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/remotes/origin/'])
    .split('\n')
    .flatMap((ref) => {
      const task = taskOfBranch(ref.trim());
      return task === null ? [] : [{ task, ref: ref.trim() }];
    });
}

/**
 * The repo reads of a merge's clearance: `changedPathsOf` a rev over origin's `main`, less the folders the repo's build
 * regenerates (`regenerated`, its repos.json profile), as the approval hash reads the same head (`changePatch`); and
 * its task branches (`taskBranchesOf`).
 */
export function repoChanges(git: GitText, main: string, regenerated: readonly string[]): ChangeReads {
  return {
    changedPaths: (rev) => changedPathsOf(git, rev, `refs/remotes/origin/${main}`, teamrigShipWritesOf(regenerated).generated),
    taskBranches: () => taskBranchesOf(git),
  };
}

/**
 * `repoChanges` for the repo `origin` names, its `main` and `regenerated` read from that repo's `profiles` entry at the
 * first read and kept: only the answerer's clearance reads the repo, so another caller's merge never reads the
 * remote or needs a profile for it.
 */
export function originRepoChanges(git: GitText, profiles: ReadonlyMap<string, RepoProfile>): ChangeReads {
  let reads: ChangeReads | null = null;
  const repo = (): ChangeReads => {
    if (reads === null) {
      const { main, regenerated } = profileFor(profiles, slugOf(git(['remote', 'get-url', 'origin'])));
      reads = repoChanges(git, main, regenerated);
    }
    return reads;
  };
  return { changedPaths: (rev) => repo().changedPaths(rev), taskBranches: () => repo().taskBranches() };
}

/**
 * The repo paths `rev` changes over its merge base with `mainRef` (T3448), listed as the review gate lists a change
 * (`--name-only --no-renames`, so a rename names its old and its new path and a deletion its path), less the folders
 * the build regenerates, which every approval hash leaves out too (`changePatch`). `-z` keeps a path with an odd
 * character whole and unquoted, so the matchers read it as git stores it.
 */
export function changedPathsOf(git: GitText, rev: string, mainRef: string, generated: readonly string[]): readonly string[] {
  const from = git(['merge-base', rev, mainRef]).trim();
  return git(['diff', '--name-only', '-z', '--no-renames', from, rev, '--', '.', ...excludedOf(generated)])
    .split('\0')
    .filter((path) => path !== '');
}

/** The caller and team a merge runs for, from `$TEAMRIG_SESSION` and `$TEAMRIG_TEAM`, and its tab, from `$CLAUDE_CODE_SESSION_ID`. */
export interface MergeCaller {
  readonly session: string | undefined;
  readonly team: string | undefined;
  readonly hostSession: string | undefined;
}

/** Reads a merge's standing from the register (`mergeStandingOf`); rejects with `RefusedError` when it cannot. */
export type StandingOf = (team: string, caller: string, taskId: string) => Promise<MergeStanding>;

/** The session the merging tab is bound to, which must be the one the caller names (`tabCallerOf`); rejects with `RefusedError` otherwise. */
export type TabCallerOf = (team: string, hostSession: string, caller: string) => Promise<string>;

/** What the answerer's clearance reads of the repo (T3448): the paths a rev changes over main, and the branches named for a task. */
export interface ChangeReads {
  readonly changedPaths: (rev: string) => readonly string[];
  readonly taskBranches: () => readonly TaskBranch[];
}

/** The repository paths through which the shipped hosts change what a session does (`repoGlobsOf`), read once the merge needs them. */
export type HostGlobs = () => Promise<readonly string[]>;

/** What a merge's clearance reads: the tab's session, then that session's standing, then, for the answerer, the repo. */
export interface MergeReads {
  readonly tabCallerOf: TabCallerOf;
  readonly standingOf: StandingOf;
  readonly changes: ChangeReads;
}

/**
 * The clearance of a merge of `branch` at `head`: refused when the branch names no task, the caller, team or tab is
 * not set, the tab is not bound to the caller alone (T2984, security condition C4), or the register cannot be read for
 * them (a `RefusedError`, its message kept); else `mergeClearance`.
 */
export async function clearMerge(caller: MergeCaller, reads: MergeReads, branch: string, head: string, approved: string | null): Promise<MergeClearance> {
  const taskId = taskOfBranch(branch);
  if (taskId === null) {
    return refused(`branch ${branch} names no task: a merged branch is t<id>-<name>, after any type folder (fix/t<id>-<name>)`);
  }
  return clearTaskMerge(caller, reads, taskId, head, approved);
}

/**
 * The clearance of a merge at `head` on the approval of task `taskId`, named by the caller rather than read from a
 * branch: the release pull request's branch, which its release tool names, names no task (T4645). Refused when the
 * caller, team or tab is not set, the tab is not bound to the caller alone, or the register cannot be read; else
 * `mergeClearance`.
 */
export async function clearTaskMerge(caller: MergeCaller, reads: MergeReads, taskId: string, head: string, approved: string | null): Promise<MergeClearance> {
  if (caller.session === undefined || caller.session === '' || caller.team === undefined || caller.team === '') {
    return refused('TEAMRIG_SESSION and TEAMRIG_TEAM must name the merging session and its team');
  }
  if (caller.hostSession === undefined || caller.hostSession === '') {
    return refused(`${TAB_VARIABLE} must name the merging Claude Code tab: a merge runs from the merging session's own tab`);
  }
  let standing: MergeStanding;
  try {
    const session = await reads.tabCallerOf(caller.team, caller.hostSession, caller.session);
    standing = await reads.standingOf(caller.team, session, taskId);
  } catch (error) {
    if (error instanceof RefusedError) {
      return refused(error.message);
    }
    throw error;
  }
  return mergeClearance(standing, taskId, head, approved, reads.changes);
}

/** The clearance of a merge of `branch` at `head`, on the approved sha the caller names (`--approved`) or null. */
export type ClearMerge = (branch: string, head: string, approved: string | null) => Promise<MergeClearance>;

/**
 * `clearMerge` for the session, team and tab `env` names (`$TEAMRIG_SESSION`, `$TEAMRIG_TEAM`,
 * `$CLAUDE_CODE_SESSION_ID`), reading the inbox marks and the register through `reader`. The session must be the one
 * the tab is bound to, so a typed name merges no other session's task; the marks are files of the shared account
 * (stopgap T791), so the guards stay the trust boundary. `changes` reads the repo for the answerer's clearance,
 * and `hostGlobs` the hosts' paths that clearance counts sensitive.
 */
export function clearMergeFrom(env: Env, reader: KitReader, changes: ChangeReads, hostGlobs: HostGlobs): ClearMerge {
  const { caller, reads } = mergeContextOf(env, reader, changes, hostGlobs);
  return (branch, head, approved) => clearMerge(caller, reads, branch, head, approved);
}

/** The clearance of a merge at `head` on the approval of the task the caller names, on the approved sha it names or null. */
export type ClearTaskMerge = (taskId: string, head: string, approved: string | null) => Promise<MergeClearance>;

/** `clearTaskMerge` for the session, team and tab `env` names, read as `clearMergeFrom` reads them. */
export function clearTaskMergeFrom(env: Env, reader: KitReader, changes: ChangeReads, hostGlobs: HostGlobs): ClearTaskMerge {
  const { caller, reads } = mergeContextOf(env, reader, changes, hostGlobs);
  return (taskId, head, approved) => clearTaskMerge(caller, reads, taskId, head, approved);
}

function mergeContextOf(env: Env, reader: KitReader, changes: ChangeReads, hostGlobs: HostGlobs): { readonly caller: MergeCaller; readonly reads: MergeReads } {
  return {
    caller: { session: env[ENV.session]?.trim(), team: env[ENV.team]?.trim(), hostSession: env[TAB_VARIABLE]?.trim() },
    reads: {
      tabCallerOf: (team, hostSession, session) => tabCallerOf(reader, team, hostSession, session),
      standingOf: async (team, session, taskId) => mergeStandingOf(reader, team, session, taskId, await hostGlobs()),
      changes,
    },
  };
}

/** Runs git in the repo, `input` on its stdin when given, and returns its stdout; throws when git fails. */
export type GitText = (args: readonly string[], input?: string) => string;

/** Runs git as `GitText` does and returns its stdout byte for byte. */
export type GitBytes = (args: readonly string[], input?: string) => Buffer;

/**
 * The git a patch hash is read by: `bytes` for each diff that is hashed, since text drops which byte outside UTF-8 stood
 * in it and two contents would share a hash (T8325); `text` for the shas, subjects and versions beside it.
 */
export interface HashGit {
  readonly text: GitText;
  readonly bytes: GitBytes;
}

/**
 * The paths a ship writes again on every run, split by how an approval hashes them (security verdict T2914, F1):
 * - `generated`: folders the build empties and rebuilds (each ends in `/`), left out of every hash, since no
 *   committed edit in them survives to the push;
 * - `versionFiles`: files of which the ship rewrites only the version token, hashed with that token masked, so a
 *   version raise drops out while any other edit (code in version.ts, a hooks key in plugin.json) counts as work;
 * - `releaseStamps`: files in which a line the change adds may carry the version it ships in, such as a new config
 *   migration's `firstRelease` or a docs line's `since <version>` (#1411), hashed with that token masked on the added lines only, and only where it is the
 *   version the change ships in (T3419), so the stamp set again with a raise on a newer main keeps the approval, while
 *   a stamp of any other version, or an edit to an existing stamp, counts as work.
 */
export interface ShipWrites {
  readonly generated: readonly string[];
  readonly versionFiles: readonly VersionFile[];
  readonly releaseStamps: readonly ReleaseStamp[];
}

/**
 * teamrig's `ShipWrites` for a repo profile's regenerated paths: every version file a ship or catch-up sets again,
 * the release manifest too, with teamrig's release stamps. The ship and `ship.ts merge` both read work through it,
 * so a path repos.json adds is known to each (a merge given the shorter list refused every approved head, T4298).
 * Another repo's plugin manifest is known by its shape (`shipVersionFileOf`): teamrig-pane's release merges through
 * the same tool (T4821), which threw on its plugin.json before. A release stamp is kept only when the profile names
 * the version file it ships in: a repo without teamrig's src/core/version.ts (teamrig-pane) has none, where every
 * Markdown diff read that file and threw (T5320).
 */
export function teamrigShipWritesOf(regenerated: readonly string[]): ShipWrites {
  const known = regenerated.flatMap((path) => shipVersionFileOf(path) ?? []);
  const stamps = TEAMRIG_RELEASE_STAMPS.filter((stamp) => known.some((file) => file.path === stamp.shipsIn.path));
  return shipWritesOf(regenerated, known, stamps);
}

/**
 * Splits a repo profile's regenerated paths (repos.json) into `ShipWrites`, a file by the version files the ship
 * knows (`known`), beside the release stamps a change may carry (`stamps`). Throws on a file that is neither a folder
 * nor a known version file: leaving it out of the hash would let any edit to it ship on an earlier approval.
 */
export function shipWritesOf(regenerated: readonly string[], known: readonly VersionFile[], stamps: readonly ReleaseStamp[]): ShipWrites {
  const generated: string[] = [];
  const versionFiles: VersionFile[] = [];
  for (const path of regenerated) {
    const file = known.find((one) => one.path === path);
    if (file !== undefined) versionFiles.push(file);
    else if (path.endsWith('/')) generated.push(path);
    else throw new Error(`regenerated path ${path} is no folder the build rebuilds and no version file the ship rewrites: an approval cannot skip it`);
  }
  return { generated, versionFiles, releaseStamps: stamps };
}

/**
 * The options every hashed diff runs with: no rename pairing, colour or external diff, and every path diffed as text
 * with no textconv (security verdict T2914, F2), so a binary path, or one a .gitattributes line marks -diff, is hashed
 * by its content, never by a "Binary files differ" line that any swap keeps.
 */
const DIFF_OPTIONS = ['--no-renames', '--no-color', '--no-ext-diff', '--text', '--no-textconv'] as const;

/**
 * The fingerprint of what `rev` changes over `mainRef`, read as `writes` says: the sha256 of its zero-context diff
 * from their merge base, with blob ids, hunk positions and version tokens dropped, so a rebase over other lines keeps
 * it and any change to the branch's own lines moves it. A merge checks the branch it pushes against the fingerprint
 * of the head its approver named.
 */
export function changePatch(git: HashGit, rev: string, mainRef: string, writes: ShipWrites): string {
  return changePatchFrom(git, git.text(['merge-base', rev, mainRef]).trim(), rev, writes);
}

/**
 * The same fingerprint of what `rev` changes over `from`, an ancestor: for a branch stacked on a parent that merged
 * first, the parent's last commit inside it, so the parent's work, which main holds under new shas, is no part of it
 * (T3343).
 */
export function changePatchFrom(git: HashGit, from: string, rev: string, writes: ShipWrites): string {
  return diffHash(git.bytes(['diff', '--unified=0', ...DIFF_OPTIONS, from, rev, '--', '.', ...excludedOf(writes.generated)]), writes, shipsInAt(git.text, from, rev));
}

const excludedOf = (generated: readonly string[]): string[] => generated.map((path) => `:(exclude)${path}`);

/** The versions a change may ship in, by a release stamp's version file: what a stamp the change adds is masked as. */
type ShipsIn = (stamp: ReleaseStamp) => readonly string[];

/**
 * The versions a change from `from` to `rev` ships in (`shipsInVersions`), each stamp's version file read at both only
 * once a diff touches a stamp file, and once per file.
 */
function shipsInAt(git: GitText, from: string, rev: string): ShipsIn {
  const read = new Map<string, readonly string[]>();
  return (stamp) => {
    const known = read.get(stamp.shipsIn.path);
    if (known !== undefined) return known;
    const at = (ref: string): Version => versionIn(git(['cat-file', 'blob', `${ref}:${stamp.shipsIn.path}`]), stamp.shipsIn);
    const versions = shipsInVersions(at(from), at(rev));
    read.set(stamp.shipsIn.path, versions);
    return versions;
  };
}

/**
 * A diff's sections, each version file's masked (`maskedSection`) and each release stamp file's added stamps
 * (`stampedSection`); a version-only change leaves no line. The lines are latin1, one character per byte, so they hold
 * every byte of the diff; the paths and versions they are searched for are ASCII, which reads the same in it.
 */
function normalizedOf(diff: Buffer, writes: ShipWrites, shipsIn: ShipsIn): string[] {
  return sectionsOf(linesOf(diff.toString('latin1'))).flatMap((section) => {
    const path = sectionPath(section);
    const file = writes.versionFiles.find((one) => one.path === path);
    if (file !== undefined) return maskedSection(section, file);
    const stamp = path === undefined ? undefined : writes.releaseStamps.find((one) => (typeof one.path === 'string' ? one.path === path : one.path.test(path)));
    return stamp === undefined ? section : stampedSection(section, stamp, shipsIn(stamp));
  });
}

/**
 * The sha256 of a diff with its blob ids and hunk positions dropped, so moving the lines it changes keeps it, and
 * each version file's version token masked.
 */
function diffHash(diff: Buffer, writes: ShipWrites, shipsIn: ShipsIn): string {
  const normalized = normalizedOf(diff, writes, shipsIn)
    .filter((line) => !line.startsWith('index '))
    .map((line) => (line.startsWith('@@') ? '@@' : line))
    .join('\n');
  return createHash('sha256').update(normalized, 'latin1').digest('hex');
}

/**
 * The path a diff section is of, from its `diff --git a/<path> b/<path>` line, both sides the same path with renames
 * off; undefined for a section of no such line.
 */
function sectionPath(section: readonly string[]): string | undefined {
  const header = section[0] ?? '';
  const prefix = 'diff --git a/';
  const length = (header.length - prefix.length - ' b/'.length) / 2;
  if (!header.startsWith(prefix) || !Number.isInteger(length) || length <= 0) return undefined;
  const path = header.slice(prefix.length, prefix.length + length);
  return header === `${prefix}${path} b/${path}` ? path : undefined;
}

/**
 * A diff's lines, less the empty one its closing newline leaves: kept, it would ride in the last file's section, so a
 * version raise sorting last would drop it with that section and move the hash of an unchanged change (T4216).
 */
function linesOf(diff: string): string[] {
  return diff === '' ? [] : diff.replace(/\n$/, '').split('\n');
}

/** A diff's lines cut into one list per file, each starting at its `diff --git` line. */
function sectionsOf(lines: readonly string[]): string[][] {
  const sections: string[][] = [];
  for (const line of lines) {
    const last = sections.at(-1);
    if (line.startsWith('diff --git ') || last === undefined) sections.push([line]);
    else last.push(line);
  }
  return sections;
}

/**
 * A version file's diff section with its version token masked on every line, less each hunk that changes nothing but
 * that token (its removed and added lines equal once masked); no line at all when no hunk is left, as for a commit
 * that only raises the version.
 */
function maskedSection(section: readonly string[], file: VersionFile): string[] {
  const masked = section.map((line) => maskedLine(line, file));
  const first = masked.findIndex((line) => line.startsWith('@@'));
  if (first === -1) return masked;
  const hunks: string[][] = [];
  for (const line of masked.slice(first)) {
    const last = hunks.at(-1);
    if (line.startsWith('@@') || last === undefined) hunks.push([line]);
    else last.push(line);
  }
  const kept = hunks.filter((hunk) => !changesNothing(hunk));
  return kept.length === 0 ? [] : [...masked.slice(0, first), ...kept.flat()];
}

/** A line with each version token of `file` in it masked, or only each one of `versions` when it names them. */
function maskedLine(line: string, file: Pick<VersionFile, 'pattern'>, versions?: readonly string[]): string {
  const token = new RegExp(file.pattern.source, `${file.pattern.flags.replace('g', '')}g`);
  return line.replace(token, (match: string, before: string, version: string, after: string) => (versions === undefined || versions.includes(version) ? `${before}<version>${after}` : match));
}

/**
 * A release stamp file's diff section with the stamp masked on each line the change adds, and on no other, and only
 * where it is a version the change ships in (`versions`): a stamp set to any other version is hashed as it is, so it
 * counts as work (T3419).
 */
function stampedSection(section: readonly string[], file: ReleaseStamp, versions: readonly string[]): string[] {
  return section.map((line) => (line.startsWith('+') && !line.startsWith('+++') ? maskedLine(line, file, versions) : line));
}

/** Whether a hunk's removed lines are its added lines, in order. */
function changesNothing(hunk: readonly string[]): boolean {
  const side = (mark: string): string[] => hunk.slice(1).filter((line) => line.startsWith(mark)).map((line) => line.slice(1));
  const removed = side('-');
  const added = side('+');
  return removed.length === added.length && removed.every((line, i) => line === added[i]);
}

/**
 * The work commits `rev` carries over `mainRef`, oldest first: every commit not on main whose diff, read as `writes`
 * says, changes anything, with its patch id, and every merge commit. A commit that only rebuilds a generated folder or
 * raises the version is no work commit: a ship sets those again each run. Each patch id hashes the diff with 3 lines
 * of context, blob ids and hunk positions dropped; whitespace counts, unlike in git's, so a whitespace edit moves it.
 */
export function workCommitsOf(git: HashGit, rev: string, mainRef: string, writes: ShipWrites): WorkCommit[] {
  const commits = commitRowsOf(git.text(['rev-list', '--reverse', '--parents', '--format=subject %s', rev, `^${mainRef}`]));
  const shipsIn = shipsInAt(git.text, git.text(['merge-base', rev, mainRef]).trim(), rev);
  const diffs = commitDiffsOf(git.bytes, commits.filter((commit) => !commit.merge).map((commit) => commit.sha), writes.generated);
  return commits.flatMap(({ sha, subject, merge }): WorkCommit[] => {
    if (merge) return [{ sha, subject, merge, patch: '' }];
    const diff = diffs.get(sha);
    if (diff === undefined) throw new Error(`git diff-tree printed nothing for the commit ${sha}: its work cannot be told`);
    const changes = normalizedOf(diff, writes, shipsIn).some((line) => line.trim() !== '');
    return changes ? [{ sha, subject, merge, patch: diffHash(diff, writes, shipsIn) }] : [];
  });
}

/** The commits of a `rev-list --parents --format=subject %s`: a `commit <sha> <parents>` line each, then its subject's. */
function commitRowsOf(listed: string): Omit<WorkCommit, 'patch'>[] {
  const lines = listed.split('\n');
  return lines.flatMap((line, i) => {
    if (!line.startsWith('commit ')) return [];
    const [sha = '', ...parents] = line.slice('commit '.length).trim().split(' ');
    return [{ sha, subject: (lines[i + 1] ?? '').replace(/^subject /, '').trim(), merge: parents.length > 1 }];
  });
}

/** How many commits one git reads the diffs of, so a branch far behind main keeps each answer well inside git.ts's buffer. */
const DIFFS_PER_GIT = 200;

/**
 * Each commit's diff over its parent, less the `generated` folders, by sha. One git reads DIFFS_PER_GIT of them from its
 * stdin: a git a commit took a merge minutes on a loaded host for a main some hundred commits on (T8187). `--always`
 * heads each commit by its sha even when it has no diff, so one git never read is missing here, not empty. A sha alone
 * on a line is always such a head: every line of a diff starts with a mark or a word of its header.
 */
function commitDiffsOf(git: GitBytes, shas: readonly string[], generated: readonly string[]): ReadonlyMap<string, Buffer> {
  const diffs = new Map<string, Buffer>();
  for (let from = 0; from < shas.length; from += DIFFS_PER_GIT) {
    const batch = shas.slice(from, from + DIFFS_PER_GIT);
    const heads = new Set(batch);
    const printed = git(['diff-tree', '--stdin', '--always', '-p', '-r', '--root', '--unified=3', ...DIFF_OPTIONS, '--', '.', ...excludedOf(generated)], `${batch.join('\n')}\n`);
    let sha: string | null = null;
    let lines: string[] = [];
    const close = (): void => {
      if (sha !== null) diffs.set(sha, Buffer.from(lines.join('\n'), 'latin1'));
    };
    for (const line of linesOf(printed.toString('latin1'))) {
      if (heads.has(line)) {
        close();
        sha = line;
        lines = [];
      } else {
        lines.push(line);
      }
    }
    close();
  }
  return diffs;
}

/** What `approvedRebase` reads of a head against main. */
export interface RebaseReads {
  /** The work commits `rev` carries over main, with their patch ids (`workCommitsOf`). */
  readonly workOf: (rev: string) => readonly WorkCommit[];
  /** `rev`'s leading work commits whose patch main carries under another sha: a parent that merged first (`landedRun`). */
  readonly landedOf: (rev: string) => readonly WorkCommit[];
}

/** What a --merge run reads of a head against main to hold it to its approval (ship-commits.ts). */
export interface ApprovalReads extends RebaseReads {
  /** The fingerprint of what `rev` changes, regenerated paths apart: over main (`changePatch`), or over `from`, one of its commits (`changePatchFrom`). */
  readonly patchOf: (rev: string, from: string | null) => string;
}

/**
 * The approval reads of a repo against `mainRef`. `writesOf` is called at each read, never here: a profile whose
 * regenerated paths no approval can skip (`shipWritesOf` throws) then refuses only a --merge, not every ship.
 */
export function approvalReads(git: HashGit, mainRef: string, writesOf: () => ShipWrites): ApprovalReads {
  return {
    patchOf: (rev, from) => (from === null ? changePatch(git, rev, mainRef, writesOf()) : changePatchFrom(git, from, rev, writesOf())),
    workOf: (rev) => workCommitsOf(git, rev, mainRef, writesOf()),
    landedOf: (rev) => landedRun(workCommitsOf(git, rev, mainRef, writesOf()), workCommitsOf(git, mainRef, rev, writesOf())),
  };
}

/**
 * Whether a head is a rebase of the approved one (`approvedRebase`): `rebased`, with the approved head's full sha, its
 * count of work commits of its own and its leading ones main holds already (`landed`, a parent that merged first);
 * `unknown`, when the approved sha names no commit here; `differs`, naming each change.
 */
export type ApprovedRebase =
  | { readonly kind: 'rebased'; readonly approved: string; readonly work: number; readonly landed: readonly WorkCommit[] }
  | { readonly kind: 'unknown'; readonly reason: string }
  | { readonly kind: 'differs'; readonly reason: string };

/**
 * Whether `head` is a rebase of the head `approved` names: the same work commits, patch for patch, in the same order
 * (T2913), read by `reads`. Main moving under an approved branch then needs no new approval, as the ship sets the
 * version files and the dist again; a changed, dropped, added or reordered work commit differs. The approved head's
 * leading commits main holds under other shas, a parent that merged first, are no part of the compare (T3343): a ship
 * or catch-up replays only the branch's own commits onto main.
 */
export function approvedRebase(git: GitText, reads: RebaseReads, approved: string, head: string): ApprovedRebase {
  let full: string;
  try {
    full = git(['rev-parse', '--verify', '--quiet', `${approved}^{commit}`]).trim();
  } catch {
    return { kind: 'unknown', reason: `--approved ${approved} is not the branch head ${head.slice(0, 9)}, nor a commit here to compare its work with` };
  }
  const landed = reads.landedOf(full);
  const work = reads.workOf(full).filter((commit) => !landed.some((one) => one.sha === commit.sha));
  const changes = workChanges(work, reads.workOf(head));
  if (changes.length > 0) {
    return { kind: 'differs', reason: `the head ${head.slice(0, 9)} is not the approved ${full.slice(0, 9)} rebased: ${changes.join('; ')}` };
  }
  return { kind: 'rebased', approved: full, work: work.length, landed };
}
