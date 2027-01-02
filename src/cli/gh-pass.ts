import { NoAccessError, type RepoAccess } from '../adapters/connectors/github/tokens.ts';
import type { OutputReading } from '../composition/outside-reader.ts';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import type { PathSearchDeps } from '../core/path-search.ts';
import type { ProgramResult, ProgramRunner } from '../core/program-runner.ts';
import { ghGitRunOf } from '../hooks/gh-git-runs.ts';
import { ghOutputFormOf } from '../hooks/gh-output-form.ts';
import { ghReachOf, repoHostRefusal, repoTarget, type GhReach } from '../hooks/gh-reach.ts';
import { ghRouteOf } from '../hooks/gh-routes.ts';
import { ghWatchOf, READ_AGAIN } from '../hooks/gh-watches.ts';
import type { GithubRepos } from '../hooks/gh-write-refusals.ts';
import { ghCallOf, remoteReposOf, repoValueOf, unreadCommandOf } from '../hooks/gh-writes.ts';
import type { Flag, OutputForm } from '../outside-text/flags.ts';
import { flagLine, matchesText } from '../outside-text/gateway.ts';
import { outsideText, type OutsideText } from '../outside-text/outside-text.ts';
import { CONNECTOR_RUN_TIMEOUT_MS } from '../plugin-api/connector.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { configDirRefusal, programOutsideCheckout } from './gh-child.ts';
import type { Output } from './runtime.ts';

/**
 * `teamrig gh -- <gh args>` (T4897 S1, S4): runs gh with the key saved for the one repository it reaches, else for
 * that repository's owner, never the machine's own gh login, which may be another project's key. The target comes from
 * the call's words (`-R`, a `gh api` path, a `gh repo` command's repository), else `GH_REPO`, else the folder's git
 * remotes; a run that reaches several repositories of one owner, none with a key of its own, or an owner's `orgs/` or
 * `users/` path, takes the owner's key; a run that reaches more than one owner, a host other than github.com, or none
 * teamrig can tell, is refused, as is a group that changes gh itself (auth, config, alias, extension) or runs code that
 * is not gh's (an alias or an extension would hold the key), and a command that starts git on a checkout or a clone
 * (hooks/gh-git-runs.ts, T7103) or waits for checks to end (hooks/gh-watches.ts, T8225). A write on one of the team's repositories
 * (`github.repos`) stays with teamrig's own commands, which check who may write. What the words reach is read in
 * hooks/gh-reach.ts, which the exec guard shares. gh and git run by an absolute path found outside the checkout, in an
 * environment built for them (cli/gh-child.ts, T4961). What gh prints holds words of people outside the team, so it is
 * printed as the outside text gateway reads it, with what the screen found in it on stderr (T7901). A run stopped
 * before its end is told on stderr and never counts as done, as part of an answer reads like the whole one (T8225).
 */

/**
 * The saved keys: one repository's own, else its owner's; an owner's for a call that reaches the owner itself; and an
 * owner's for several of its repositories only when none has a key of its own.
 */
export interface GhKeys {
  accessFor(repo: string): Promise<RepoAccess | NoAccessError>;
  accessForOwner(owner: string): Promise<RepoAccess | NoAccessError>;
  accessForRepos(owner: string, repos: readonly string[]): Promise<RepoAccess | NoAccessError>;
}

/** What a run reads besides gh's words. */
export interface GhPassPorts {
  /** Runs gh, and git to read the folder's remotes. */
  readonly run: ProgramRunner;
  /** The saved key, added to the environment gh runs with: `childEnv` with `GH_TOKEN` set. */
  readonly keys: GhKeys;
  /** The environment git runs with to read the remotes, built as gh's is (`ghChildEnvOf`), with no key. */
  readonly childEnv: Env;
  /** Where gh and git are found: the caller's PATH. */
  readonly search: PathSearchDeps;
  /** gh's config folder, checked before each run (`configDirRefusal`). */
  readonly configDir: string;
  readonly files: Pick<Files, 'read' | 'makeFolder'>;
  /** The caller's environment, for `GH_REPO` and `GH_HOST`. */
  readonly env: Env;
  /** The folder gh runs in. */
  readonly cwd: string;
  readonly github: GithubRepos;
  /** How gh's output is read before it is printed. */
  readonly read: OutputReading;
  readonly out: Output;
}

/** How a run ended: refused before gh ran, or gh's own end. */
export type GhPassOutcome = { readonly kind: 'refused'; readonly why: string } | { readonly kind: 'ran'; readonly ok: boolean };

/** The errors gh prints when the key it used lacks a right or is no longer good. */
const KEY_FAILURE = /HTTP 40[13]\b|Bad credentials|Resource not accessible|requires authentication/iu;

function refused(why: string): { readonly kind: 'refused'; readonly why: string } {
  return { kind: 'refused', why };
}

/**
 * The repositories gh picks one from when the words name none: `GH_REPO`, else the folder's remotes; undefined when
 * teamrig cannot tell, or `GH_REPO` names a host the keys are not for.
 */
type FolderRepos = () => Promise<readonly string[] | undefined>;

function folderReposOf(ports: GhPassPorts, git: string): FolderRepos {
  let read: Promise<readonly string[] | undefined> | undefined;
  return () => {
    read ??= (async () => {
      const ghRepo = ports.env['GH_REPO'];
      if (ghRepo !== undefined && ghRepo !== '') {
        const value = repoValueOf(ghRepo);
        return value === undefined || repoHostRefusal(value.host, 'GH_REPO') !== undefined ? undefined : [value.repo];
      }
      const listing = await ports.run({ program: git, args: ['-C', ports.cwd, 'remote', '-v'], env: ports.childEnv }).catch(() => undefined);
      return listing === undefined || listing.end.kind !== 'exited' || listing.end.code !== 0 ? [] : remoteReposOf(listing.stdout);
    })();
    return read;
  };
}

/** The owner whose key the run uses, and the repositories of it the run reaches (none for a call on the owner itself). */
interface Picked {
  readonly kind: 'target';
  readonly owner: string;
  readonly repos: readonly string[];
}

/** The owner whose key the run uses and the repositories it reaches, or why there is none: every target must be of one owner. */
async function targetFor(named: GhReach, folder: FolderRepos): Promise<Picked | { readonly kind: 'refused'; readonly why: string }> {
  if (named.kind === 'refused' || named.kind === 'unread') {
    return refused(named.why);
  }
  let targets = named.kind === 'targets' ? named.targets : [];
  if (named.kind === 'folder') {
    const repos = await folder();
    if (repos === undefined) {
      return refused('it reaches the repository of the folder (or `GH_REPO`), which teamrig cannot read: a remote reaches GitHub in a form it cannot read (an SSH alias, a port, a `*.ghe.com` host), or `GH_REPO` names none on github.com; name the repository with `-R <owner>/<name>`');
    }
    if (repos.length === 0) {
      return refused('it names no repository and the folder has no GitHub remote, so no owner to pick a key for; name the repository with `-R <owner>/<name>`');
    }
    targets = repos.map(repoTarget);
  }
  const unique = [...new Set(targets.map((target) => target.owner))];
  const [owner] = unique;
  if (owner === undefined) {
    return refused('it names no repository owner');
  }
  if (unique.length > 1) {
    return refused(`it reaches ${unique.join(', ')}: one run uses one owner's key; name one repository with \`-R <owner>/<name>\``);
  }
  const repos = [...new Set(targets.flatMap((target) => (target.repo === undefined ? [] : [target.repo])))];
  return { kind: 'target', owner, repos };
}

/** The key for the picked target: the one repository's own (else its owner's), the owner's, or the owner's for several repositories none of which has its own. */
function accessOf(picked: Picked, keys: GhKeys): Promise<RepoAccess | NoAccessError> {
  const [repo] = picked.repos;
  if (repo === undefined) {
    return keys.accessForOwner(picked.owner);
  }
  return picked.repos.length === 1 ? keys.accessFor(repo) : keys.accessForRepos(picked.owner, picked.repos);
}

/** Why a write is left to teamrig's own commands: it may land on one of the team's repositories. */
async function writeRefusal(words: readonly ShellWord[], github: GithubRepos, folder: FolderRepos): Promise<string | undefined> {
  const call = ghCallOf(words);
  if (call.kind === 'read' || github.kind === 'none') {
    return undefined;
  }
  const instead = `teamrig's own command checks who may write there: ${ghRouteOf(words)}`;
  if (github.kind === 'unknown') {
    return `\`${call.what}\` writes on GitHub, and ${github.why}, so teamrig cannot tell whether it reaches one of the team's repositories; fix the config. ${instead}`;
  }
  if (call.kind === 'unplaced') {
    return `\`${call.what}\` writes on GitHub, and ${call.why}, so teamrig cannot tell whether it reaches one of the team's repositories. ${instead}`;
  }
  const fromFolder = call.target.folder ? await folder() : [];
  const hit = [...new Set([...call.target.repos, ...(fromFolder ?? [])])].filter((repo) => github.repos.has(repo));
  return hit.length === 0 ? undefined : `\`${call.what}\` writes on ${hit.join(', ')}, a repository of the team. ${instead}`;
}

/** The first flag of each kind, so a kind found on both streams is told once. */
function oncePerKind(flags: readonly Flag[]): readonly Flag[] {
  return flags.filter((flag, index) => flags.findIndex(({ kind }) => kind === flag.kind) === index);
}

/**
 * Prints what gh printed, each stream on its own, then on stderr one line per kind of finding: stdout stays gh's alone,
 * for a script that reads it.
 */
function printRead(stdout: OutsideText, stderr: OutsideText, form: OutputForm, { read, out }: Pick<GhPassPorts, 'read' | 'out'>): void {
  const printed = read(stdout, form);
  const told = read(stderr, 'text');
  printed.lines.forEach((line) => out.stdout(line));
  told.lines.forEach((line) => out.stderr(line));
  oncePerKind([...printed.flags, ...told.flags]).forEach((flag) => out.stderr(`teamrig gh: ${flagLine('output', flag)}`));
}

/** What stopped gh before its end, the time limit or a signal, or undefined for a run that ended by itself. */
function stopOf({ cut, end }: ProgramResult): string | undefined {
  // Asked first: a run the limit ended may still say it exited 0, when a program it left behind held its output open.
  if (cut === true) {
    return `at its limit of ${CONNECTOR_RUN_TIMEOUT_MS / 1000} s`;
  }
  return end.kind === 'signal' ? `by ${end.signal}` : undefined;
}

/** Runs one gh call with its repository's or owner's saved key; a call teamrig will not run is refused before any key is read. */
export async function ghPass(args: readonly string[], ports: GhPassPorts): Promise<GhPassOutcome> {
  const host = ports.env['GH_HOST'];
  if (host !== undefined && host !== '' && host.toLowerCase() !== 'github.com') {
    return refused(`GH_HOST names ${host}, and the saved keys are for github.com`);
  }
  const words: readonly ShellWord[] = args.map((text) => ({ text, dynamic: false }));
  const reach = ghReachOf(words);
  if (reach.kind === 'refused' || reach.kind === 'unread') {
    return refused(reach.why);
  }
  // Whatever the team's repositories: a command left untold may be one that starts git (T7103).
  const unread = unreadCommandOf(words);
  if (unread !== undefined) {
    return refused(unread);
  }
  // Found once, before git reads the remotes, so neither program is ever started by a bare name.
  const [gh, git] = await Promise.all([programOutsideCheckout('gh', ports.cwd, ports.search), programOutsideCheckout('git', ports.cwd, ports.search)]);
  if (gh.kind === 'refused') {
    return gh;
  }
  if (git.kind === 'refused') {
    return git;
  }
  const config = await configDirRefusal(ports.configDir, ports.files, ports.search.platform);
  if (config !== undefined) {
    return refused(config);
  }
  const folder = folderReposOf(ports, git.path);
  const picked = await targetFor(reach, folder);
  if (picked.kind === 'refused') {
    return picked;
  }
  const write = await writeRefusal(words, ports.github, folder);
  if (write !== undefined) {
    return refused(write);
  }
  const gitRun = ghGitRunOf(words);
  if (gitRun !== undefined) {
    return refused(`\`${gitRun.what}\` starts git, which takes its key from \`teamrig git-credential\`, not from teamrig gh. Run in its place: ${gitRun.instead}`);
  }
  const watch = ghWatchOf(words);
  if (watch !== undefined) {
    return refused(`\`${watch.what}\` waits for an end that may come after the ${CONNECTOR_RUN_TIMEOUT_MS / 1000} s a run gets here. Run in its place: ${watch.instead}. ${READ_AGAIN}`);
  }
  const access = await accessOf(picked, ports.keys);
  if (access instanceof NoAccessError) {
    return refused(access.message);
  }
  let result: ProgramResult;
  try {
    result = await ports.run({ program: gh.path, args, env: access.env });
  } catch (error) {
    ports.out.stderr(`teamrig gh: gh did not run: ${errorMessage(error)}`);
    return { kind: 'ran', ok: false };
  }
  const stderr = outsideText(result.stderr);
  printRead(outsideText(result.stdout), stderr, ghOutputFormOf(args), ports);
  const stop = stopOf(result);
  if (stop !== undefined) {
    ports.out.stderr(`teamrig gh: gh was stopped ${stop}: what it printed may not be all of it, so read no answer from it`);
  }
  const ok = stop === undefined && result.end.kind === 'exited' && result.end.code === 0;
  if (!ok && matchesText(stderr, KEY_FAILURE)) {
    ports.out.stderr(`teamrig gh: gh ran with ${access.credential}, the key saved for ${access.scope}; it may lack the right or be expired: save a new one with: ${access.save}`);
  }
  return { kind: 'ran', ok };
}
