import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { nodeFiles } from '../../src/core/files.ts';
import { realSleep, systemClock } from '../../src/core/lock.ts';
import { createGit, gitSyncIn } from '../lib/git.ts';
import type { ScrubRule } from '../scrub/rules.ts';
import { scrubRules } from '../scrub/run.ts';
import { type ClearMerge, type RebaseReads, approvalReads, approvedRebase, clearMergeFrom, originRepoChanges, teamrigShipWritesOf } from './approval.ts';
import { shippedHostGlobs } from './host-globs.ts';
import { type Gh, ghWithToken } from './github.ts';
import { type Credential, SHIP_TOKEN_TARGET, readCredential, windowsPowerShell } from './keychain.ts';
import { changedFiles, lackingSections, missingSections, pullBody } from './merge.ts';
import { reachGate } from './reach.ts';
import { type PullTaskRead, labelPull, pullFaceOf, pullTaskFrom } from './pull-task.ts';
import { postedTextRefusal, postedTextsOf } from './pull-scrub.ts';
import { findOpenPull, openPull } from './pulls.ts';
import { type RepoProfile, profileFor, readProfiles, slugOf } from './repos.ts';
import { APPROVED_SHA } from './ship-plan.ts';
import { pullCommitsOf, supersedeFrom } from './superseded.ts';
import { describeCredential } from './token-check.ts';

/**
 * `ship.ts pr`: opens the pull request of a head already pushed and approved, with the ship token, and prints its URL
 * (T4364). A branch pushed outside ship.ts (its push hook ran the local gate) gets no pull request from a session's own
 * gh login, since only the ship token may create one, so the owner opened it by hand. This runs no gate and merges
 * nothing: origin's head must be the approved sha, or that head only rebased (T8200), and clear on that approval as a
 * merge would (approval.ts), and the note must hold the template's sections (missingSections); an open pull request of
 * that head is found, not opened again.
 * Either way it is dressed from the branch's task as a merge dresses it (pull-task.ts, T4796).
 */

export interface OpenPullArgs {
  dir: string;
  head: string;
  /** The head sha the caller's approver approved; origin's head of `head` must be it, or a rebase of it (`approvedRebase`). */
  approved: string;
  /** The Markdown file opening the pull request's body; null for none. */
  noteFile: string | null;
}

const USAGE = 'usage: ship.ts pr <repo dir> --head <branch> --approved <sha> [--note-file <path>]';

export function parseOpenPullArgs(argv: readonly string[]): OpenPullArgs {
  const [dir, ...rest] = argv;
  if (dir === undefined || dir.startsWith('--')) throw new Error(USAGE);
  let head: string | null = null;
  let approved: string | null = null;
  let noteFile: string | null = null;
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (value === undefined) throw new Error(`${flag ?? ''} needs a value`);
    if (flag === '--head' && /^[\w./-]+$/.test(value)) head = value;
    else if (flag === '--approved' && APPROVED_SHA.test(value)) approved = value;
    else if (flag === '--note-file' && !value.startsWith('--')) noteFile = value;
    else throw new Error(`${USAGE} (got ${flag} ${value})`);
  }
  if (head === null || approved === null) throw new Error(`${USAGE} (--head and --approved are required)`);
  return { dir, head, approved, noteFile };
}

/** What the command reaches outside itself, so a test can stand in for each. */
export interface OpenPullDeps {
  /** Runs git in the repo dir and returns its trimmed stdout; throws when git fails. */
  git: (...args: string[]) => string;
  profiles: ReadonlyMap<string, RepoProfile>;
  credential: () => Credential;
  ghFor: (token: string) => Gh;
  /** Whether the caller may merge the branch at its head on the approval it names (approval.ts, T2788). */
  clearMerge: ClearMerge;
  /** The work commits a head carries over the profile's main, which tell a rebase of the approved head (T8200). */
  rebaseReads: (profile: RepoProfile) => RebaseReads;
  /** The register's task of a head branch, which dresses its pull request (pull-task.ts, T4796). */
  pullTask: PullTaskRead;
  /** A file's text, or null when there is none. */
  readText: (path: string) => string | null;
  /** The scrub's generic rules and the repo's private denylist, or why they cannot be loaded (scrub/run.ts, T3442). */
  scrubRules: () => Promise<readonly ScrubRule[] | string>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Why the pull request is not opened, said once as a REFUSED line; the exit code. */
function refuse(deps: OpenPullDeps, reason: string): number {
  deps.err(`REFUSED ${reason}`);
  return 1;
}

export async function runOpenPull(args: OpenPullArgs, deps: OpenPullDeps): Promise<number> {
  const { git } = deps;
  const repo = slugOf(git('remote', 'get-url', 'origin'));
  const profile = profileFor(deps.profiles, repo);
  const { head, approved } = args;
  if (head === profile.main) throw new Error(`${head} is the branch merged into: name a change branch`);
  git('fetch', '--quiet', 'origin', head, profile.main);
  // Origin's head, not a local branch: the branch may have been pushed from another worktree.
  const sha = git('rev-parse', `refs/remotes/origin/${head}`);
  // Main moving under an approved branch needs no new approval, here as at the merge (T8200).
  const rebase = sha.startsWith(approved) ? null : approvedRebase(gitArgs => git(...gitArgs), deps.rebaseReads(profile), approved, sha);
  if (rebase !== null && rebase.kind !== 'rebased') return refuse(deps, `${rebase.reason}. Push the approved head to ${head}, or ask for approval of ${sha.slice(0, 9)}`);
  const subjects = git('log', '--reverse', '--format=%s', `refs/remotes/origin/${profile.main}..${sha}`).split('\n').filter(line => line !== '');
  if (subjects.length === 0) throw new Error(`${head} has nothing that ${profile.main} lacks`);
  const note = args.noteFile === null ? null : deps.readText(args.noteFile);
  if (args.noteFile !== null && note === null) throw new Error(`--note-file ${args.noteFile}: no such file`);
  const unscrubbed = postedTextRefusal(postedTextsOf(subjects, args.noteFile, note), await deps.scrubRules());
  if (unscrubbed !== null) return refuse(deps, unscrubbed);

  const clearance = await deps.clearMerge(head, rebase === null ? sha : rebase.approved, approved);
  if (clearance.kind === 'refused') return refuse(deps, clearance.reason);
  if (rebase !== null) deps.out(`${head} ${sha.slice(0, 9)} carries the approved ${rebase.approved.slice(0, 9)}'s ${rebase.work} work commit(s), patch for patch`);
  const credential = deps.credential();
  if (credential.kind !== 'found') {
    deps.err(describeCredential(credential));
    return 1;
  }
  const gh = deps.ghFor(credential.secret);
  // The earlier pushes' pull requests of this change, which the one found or opened replaces (T4780).
  const supersede = supersedeFrom(gh, repo, profile.main, pullCommitsOf(git, profile.main, profile.regenerated), deps.out);
  const face = pullFaceOf(gh, { repo, head, subjects, note, task: await deps.pullTask(head) }, deps.out);
  const reachRefused = reachGate(note, profile.pullSections, () => changedFiles(git, profile.main, sha));
  const found = findOpenPull(gh, repo, head, profile.main);
  if (found !== null) {
    if (found.headSha !== sha) return refuse(deps, `pull request #${found.number} ${found.url} is at ${found.headSha.slice(0, 9)}, not ${sha.slice(0, 9)}`);
    deps.out(`found pull request #${found.number} ${found.url}`);
    if (face.unlinked !== null) deps.out(`warning: pull request #${found.number}: ${face.unlinked}`);
    if (reachRefused !== null) deps.out(`warning: pull request #${found.number}: ${reachRefused}`);
    labelPull(gh, repo, found.number, face.labels, deps.out);
    supersede(found);
    return 0;
  }
  const lacks = missingSections(note, profile.pullSections);
  if (lacks !== null) return refuse(deps, lackingSections(lacks));
  if (face.unlinked !== null) return refuse(deps, face.unlinked);
  if (reachRefused !== null) return refuse(deps, reachRefused);
  const pull = openPull(gh, repo, head, profile.main, face.title, pullBody(subjects, face.note));
  // A push between the read above and the call would open the pull request at a head nobody approved.
  if (pull.headSha !== sha) return refuse(deps, `pull request #${pull.number} ${pull.url} opened at ${pull.headSha.slice(0, 9)}, not the approved ${sha.slice(0, 9)}: ${head} moved, so close it`);
  deps.out(`opened pull request #${pull.number} ${pull.url}`);
  labelPull(gh, repo, pull.number, face.labels, deps.out);
  supersede(pull);
  return 0;
}

/** The real git, keychain, gh and approval reads for a repo dir. */
export function realOpenPullDeps(dir: string): OpenPullDeps {
  const runGit = gitSyncIn(dir);
  const kitReader = { env: process.env, userHome: homedir(), files: nodeFiles(realSleep), clock: systemClock };
  const profiles = readProfiles();
  return {
    git: (...gitArgs) => runGit(gitArgs).trim(),
    profiles,
    credential: () => readCredential(SHIP_TOKEN_TARGET, windowsPowerShell),
    ghFor: ghWithToken,
    clearMerge: clearMergeFrom(process.env, kitReader, originRepoChanges(runGit, profiles), shippedHostGlobs()),
    rebaseReads: profile => approvalReads(runGit, `refs/remotes/origin/${profile.main}`, () => teamrigShipWritesOf(profile.regenerated)),
    pullTask: pullTaskFrom(process.env, kitReader),
    readText: path => (existsSync(path) ? readFileSync(path, 'utf8') : null),
    scrubRules: () => scrubRules(undefined, { git: createGit(dir), readFile: path => readFile(path) }),
    out: line => console.log(line),
    err: line => console.error(line),
  };
}

/** `ship.ts pr ...`: the exit code; a usage or git error is one line, never a stack. */
export async function openPullCommand(argv: readonly string[], depsFor: (dir: string) => OpenPullDeps = realOpenPullDeps): Promise<number> {
  let err: (line: string) => void = line => console.error(line);
  try {
    const args = parseOpenPullArgs(argv);
    const deps = depsFor(args.dir);
    err = deps.err;
    return await runOpenPull(args, deps);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
