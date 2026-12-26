import { onLocalDrive } from '../core/local-drive.ts';
import { GIT_PLACING_VARIABLES, placementInDoubt, type PlacingRule } from '../hooks/gh-write-refusals.ts';
import { runsCutBefore, type LineRuns, type ProgramRun, type ProgramsContext } from '../package-guard/programs.ts';
import { subcommandOf } from '../package-guard/runners.ts';
import { GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import { gitBoolean, pushRemoteOf } from '../push-guard/mirror-remote.ts';
import type { PushCommand, RepoState } from '../push-guard/push.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { onlyShowsConfig } from './config-reads.ts';

/**
 * Where a push goes, for the public-text check (#3599 slice 2a): every address git would send it to, as a place the
 * check can weigh. It names places and asks no host whether one is public (visibility.ts does). What it cannot place
 * counts as public, and says why without an address: an address may hold a key, so none is given to a git command, and
 * neither one nor git's own error text is ever part of a reason.
 */

/** One address a push goes to. */
export type PushPlace =
  /** A repository on the code host itself, `owner/name` in lower case. */
  | { readonly kind: 'repo'; readonly repo: string }
  /** A repository on another host, reached by a plain https or ssh address; `owner` holds every folder above the name. */
  | { readonly kind: 'other-host'; readonly host: string; readonly port: string | undefined; readonly owner: string; readonly name: string }
  /** A folder on this host. */
  | { readonly kind: 'local' }
  /** An address the check cannot place, and why; it counts as public. */
  | { readonly kind: 'unplaced'; readonly why: string };

export interface PushDestination {
  /** Every place the push goes, at least one. */
  readonly places: readonly PushPlace[];
  /** True when what the line does before the push may make commits or move refs, so what the push sends cannot be read yet. */
  readonly textUnread: boolean;
}

/** What the line does before one of its pushes that bears on where that push goes, or on what it sends. */
export interface BeforePush {
  /** True when it may change where git pushes from the folder: its remotes, its config, or what git reads them by. */
  readonly placing: boolean;
  /** True when it may change the checked-out branch or its remote, which picks the remote of a push that names none. */
  readonly branch: boolean;
  /** True when a program that makes commits of its own runs, or a git command that may make an object or move a ref. */
  readonly commits: boolean;
}

/** What git answered one query: its exit code, null when it gave none, and what it printed. */
export interface GitAnswer {
  readonly status: number | null;
  readonly stdout: string;
}

/** What the check reads besides the line. */
export interface PushReads {
  /** Runs one git query in a folder, in the environment the push will have, as that may hold git config of its own. */
  readonly git: (dir: string, args: readonly string[]) => GitAnswer | Promise<GitAnswer>;
  readonly repo: Pick<RepoState, 'branch' | 'config'>;
  /** The full name, in lower case, of the code host whose repositories the visibility lookup knows. */
  readonly codeHost: string;
  readonly platform?: typeof process.platform;
}

const LOCAL: PushPlace = { kind: 'local' };
const unplaced = (why: string): PushPlace => ({ kind: 'unplaced', why });
const SUBMODULES = unplaced('the push also sends submodules, each to a remote of its own');

/** True when every place is a folder on this host or a repository `isPrivate` knows as private: one other makes the push public. */
export function staysPrivate(places: readonly PushPlace[], isPrivate: (repo: string) => boolean): boolean {
  return places.length > 0 && places.every((place) => place.kind === 'local' || (place.kind === 'repo' && isPrivate(place.repo)));
}

/** What leaves a push's place in doubt; `HOME` and the like move the user's config, which may rewrite an address. */
const PUSH_PLACING: PlacingRule = {
  variables: [...GIT_PLACING_VARIABLES, 'GIT_COMMON_DIR', 'GIT_CONFIG_NOSYSTEM', 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME'],
  gitWords: 'subcommand',
};

const PUSH_COMMANDS: ReadonlySet<string> = new Set(['push', 'send-pack', 'http-push']);
/** Git commands that check out another branch. */
const BRANCH_MOVES: ReadonlySet<string> = new Set(['checkout', 'switch', 'rebase', 'bisect', 'symbolic-ref']);
/**
 * Git commands that change the current branch's remote, or its name, only by an option: its letter, alone or among
 * others in one word, and its long names. `-o` of a push takes the rest of its word. `-u` of a fetch is another option.
 */
const BRANCH_SETTERS: ReadonlyMap<string, { readonly short?: RegExp; readonly long: readonly string[] }> = new Map([
  ['branch', { short: /^-[^-]*[umM]/, long: ['set-upstream-to', 'unset-upstream', 'move'] }],
  ['push', { short: /^-[^-o]*u/, long: ['set-upstream'] }],
  ['pull', { long: ['set-upstream'] }],
  ['fetch', { long: ['set-upstream'] }],
]);

/** The gh commands that check out a pull request's branch. */
const GH_CHECKOUTS: readonly string[] = ['gh pr checkout', 'gh co'];
/** Commands of other programs that make commits, or bring them in. */
const COMMIT_MAKERS: readonly string[] = [
  ...['npm version', 'pnpm version', 'yarn version', 'bun pm version', 'lerna version', 'lerna publish', 'cargo release', 'cz bump'],
  ...['release-it', 'standard-version', 'semantic-release', 'bump2version', 'bumpversion', 'bump-my-version bump', 'gh repo sync', ...GH_CHECKOUTS],
];

/** True when `run` is `command`: its words stand together, after nothing but options and their values. */
function runsCommand({ name, args }: ProgramRun, command: string): boolean {
  const [program, ...words] = command.split(' ');
  if (name !== program || words.length === 0) {
    return name === program;
  }
  const isOption = (word: ShellWord | undefined): boolean => word?.text.startsWith('-') === true;
  const start = args.findIndex((_, at) => words.every((word, index) => args[at + index]?.text === word));
  return start !== -1 && args.slice(0, start).every((word, index) => isOption(word) || isOption(args[index - 1]));
}

function gitCommandOf(run: ProgramRun): string | undefined {
  return run.name === 'git' ? subcommandOf(run.args, GIT_VALUED_OPTIONS).name : undefined;
}

function isPush(run: ProgramRun): boolean {
  const command = gitCommandOf(run);
  return command !== undefined && (PUSH_COMMANDS.has(command) || (command === 'subtree' && run.args.some((word) => word.text === 'push')));
}

/** `--delete-branch` of `gh pr merge`, or its letter, alone or among others up to one that takes a value, not set to false. */
const DELETE_BRANCH = /^(?:--delete-branch|-[^-=AFRbt]*d)(?!=(?:0|f|F|false|FALSE|False)$)/;

/** True for a `gh pr merge` that deletes the merged branch: it checks out the base branch and pulls it. */
function deletesBranch(run: ProgramRun): boolean {
  return runsCommand(run, 'gh pr merge') && run.args.some((word) => DELETE_BRANCH.test(word.text));
}

function changesBranch(run: ProgramRun): boolean {
  if (run.name !== 'git') {
    return GH_CHECKOUTS.some((checkout) => runsCommand(run, checkout)) || deletesBranch(run);
  }
  const { name, rest } = subcommandOf(run.args, GIT_VALUED_OPTIONS);
  if (name === undefined) {
    return false;
  }
  const setter = BRANCH_SETTERS.get(name);
  const sets = ({ text }: ShellWord): boolean => {
    // git takes any beginning of a long option that fits no other, and stops at one that fits several.
    const [, given] = /^--([a-z][a-z-]*)/.exec(text) ?? [];
    return setter?.short?.test(text) === true || (given !== undefined && setter?.long.some((option) => option.startsWith(given)) === true);
  };
  return BRANCH_MOVES.has(name) || runsCommand(run, 'git stash branch') || rest.some(sets);
}

/** Git commands that may make an object or move a ref, whatever their words. */
const REF_MOVES: ReadonlySet<string> = new Set([
  ...['commit', 'merge', 'am', 'cherry-pick', 'revert', 'reset', 'pull', 'fetch', 'update-ref', 'subtree', 'filter-branch', 'replace'],
  ...BRANCH_MOVES,
]);
/** The options with which `git branch` and `git tag` list, whatever names follow. */
const LIST_OPTION = /^(?:-l|--(?:list|show-current|(?:no-)?(?:contains|merged)|points-at))(?:=|$)/;
/** The options that go with a listing, or list by themselves when no name follows. */
const LISTING_OPTION = /^(?:-[arv]+|-n\d*|--(?:all|remotes|verbose|(?:no-)?(?:column|color)|format|sort|ignore-case)(?:=.*)?)$/;

/** True when `run` is a git command that may make an object or move a ref, not a form of one that only shows them. */
function changesRefs(run: ProgramRun): boolean {
  const { name, rest } = subcommandOf(run.args, GIT_VALUED_OPTIONS);
  if (run.name !== 'git' || name === undefined) {
    return false;
  }
  if (name === 'stash' || name === 'notes') {
    const [action] = rest;
    return action === undefined ? name === 'stash' : !['list', 'show', 'get-ref'].includes(action.text);
  }
  if (name === 'branch' || name === 'tag') {
    const lists = rest.some((word) => LIST_OPTION.test(word.text));
    return !rest.every((word) => !word.dynamic && (word.text.startsWith('-') ? LIST_OPTION.test(word.text) || LISTING_OPTION.test(word.text) : lists));
  }
  return REF_MOVES.has(name);
}

/** `before` with what `runs` add to it. */
function and(before: BeforePush, runs: LineRuns): BeforePush {
  return {
    placing: before.placing || placementInDoubt({ ...runs, programs: runs.programs.filter((run) => !onlyShowsConfig(run)) }, PUSH_PLACING),
    branch: before.branch || runs.programs.some(changesBranch),
    commits: before.commits || runs.programs.some((run) => changesRefs(run) || deletesBranch(run) || COMMIT_MAKERS.some((maker) => runsCommand(run, maker))),
  };
}

/**
 * What the line does before each of its pushes, in their order; `pushes` is how many the push reader found in the same
 * text ({@link PushCommand}). Only what comes before a push bears on it, but all the line does counts for one in a loop,
 * a function's body, a `trap` handler or a list in the background, which may run after what stands behind it. When the
 * two readers do not count the same pushes, as with one behind an alias, it cannot tell which comes when, so all the
 * line does counts for each.
 */
export function beforePushes(command: string, context: ProgramsContext, pushes: number): readonly BeforePush[] {
  const parts = runsCutBefore(command, context, isPush);
  const each: BeforePush[] = [];
  let before: BeforePush = { placing: false, branch: false, commits: false };
  for (const part of parts) {
    before = and(before, part);
    each.push(before);
  }
  return Array.from({ length: pushes }, (_, index) => {
    // The part a push opens has it as its first program.
    const inTurn = parts.length === pushes + 1 && parts[index + 1]?.programs[0]?.late !== true;
    return (inTurn ? each[index] : undefined) ?? before;
  });
}

/** Every place `push` goes, with `before` what the line does ahead of it. */
export async function pushDestination(push: PushCommand, before: BeforePush, reads: PushReads): Promise<PushDestination> {
  const places = await placesOf(push, before, reads);
  const { recurseSubmodules } = push.sends;
  const alone = recurseSubmodules === undefined || (!recurseSubmodules.dynamic && ['no', 'check'].includes(recurseSubmodules.text));
  return { places: alone ? places : [...places, SUBMODULES], textUnread: before.commits };
}

/**
 * True when a value of `push.recurseSubmodules` or `submodule.recurse` may have submodules sent; undefined is a key that
 * stands with no `=`, which is true to git. An empty value is false to it.
 */
export function sendsSubmodules(value: string | undefined): boolean {
  return value !== 'check' && value !== '' && (value === undefined || gitBoolean(value) !== false);
}

async function placesOf(push: PushCommand, before: BeforePush, reads: PushReads): Promise<readonly PushPlace[]> {
  if (before.placing) {
    return [unplaced('an earlier command on the line may change where git pushes')];
  }
  if (push.configOverride) {
    return [unplaced('the line sets git config for the push')];
  }
  if (push.dir === undefined) {
    return [unplaced('the folder it runs in is only known when the line runs')];
  }
  if (!onLocalDrive(push.dir, reads.platform ?? process.platform)) {
    return [unplaced("the folder it runs in is off this host's drives, so git was not asked")];
  }
  const remote = remoteOf(push, push.dir, before, reads.repo);
  if (remote.kind === 'unplaced') {
    return [remote];
  }
  const [config, address] = await Promise.all([
    reads.git(push.dir, ['config', '-z', '--get-regexp', PLACE_KEYS]),
    isAddress(remote.name) ? undefined : reads.git(push.dir, ['remote', 'get-url', '--push', '--all', '--end-of-options', remote.name]),
  ]);
  // git exits 1 when no key matches.
  const entries = config.status === 0 || config.status === 1 ? entriesOf(config.stdout) : undefined;
  const places = address === undefined ? [typedPlace(remote.name, push.rewrites, entries, reads)] : namedPlaces(remote.name, address, entries, reads);
  // The last of both keys wins. The commands that apply no address rules (send-pack, http-push) read neither key.
  const recurse = entries?.findLast(({ key }) => key === 'push.recursesubmodules' || key === 'submodule.recurse');
  const more = push.rewrites && push.sends.recurseSubmodules === undefined && recurse !== undefined && sendsSubmodules(recurse.value);
  return more ? [...places, SUBMODULES] : places;
}

/** The remote a push goes to, a name or an address: the line's, else its `--repo` value, else the one git picks for the branch. */
export function remoteOf(push: PushCommand, dir: string, before: BeforePush, repo: PushReads['repo']): { readonly kind: 'remote'; readonly name: string } | Extract<PushPlace, { kind: 'unplaced' }> {
  const cannot = (why: string): Extract<PushPlace, { kind: 'unplaced' }> => ({ kind: 'unplaced', why });
  if (push.remoteUnsettled) {
    return cannot('the remote is only known when the line runs');
  }
  const named = push.remote ?? push.sends.repo;
  if (named !== undefined) {
    return named.text === '' ? cannot('the line names an empty remote') : { kind: 'remote', name: named.text };
  }
  if (before.branch) {
    return cannot('an earlier command on the line may change the branch, which picks the remote');
  }
  const branch = repo.branch(dir);
  const picked = branch.ok ? pushRemoteOf(repo, dir, branch.value) : undefined;
  return picked?.kind === 'name' ? { kind: 'remote', name: picked.name } : cannot('git could not tell which remote the push goes to');
}

/** True for an address or a path rather than a remote's name: git takes `.` and any word with a separator so. */
const isAddress = (word: string): boolean => /[/\\:]/.test(word) || word === '.' || word === '..';

/**
 * What the config says of where a push goes, in one read: the rewrites of push addresses (`url.<base>.insteadOf`), the
 * names of the remotes, with an address or a program of their own (`remote.<name>.vcs`), and whether submodules go too.
 */
const PLACE_KEYS = String.raw`^(url\..*\.(insteadof|pushinsteadof)|remote\..*\.(url|pushurl|vcs)|push\.recursesubmodules|submodule\.recurse)$`;

/** One key of the config with its value, undefined for a key that stands with no `=`. */
interface ConfigEntry {
  readonly key: string;
  readonly value: string | undefined;
}

function entriesOf(stdout: string): readonly ConfigEntry[] {
  const texts = stdout.split('\0').filter((text) => text !== '');
  return texts.map((text) => {
    const end = text.indexOf('\n');
    return end === -1 ? { key: text, value: undefined } : { key: text.slice(0, end), value: text.slice(end + 1) };
  });
}

/** The places a named remote's push addresses name, as git resolves them, address rewrites included; `entries` is undefined when git could not read its config. */
function namedPlaces(name: string, { status, stdout }: GitAnswer, entries: readonly ConfigEntry[] | undefined, reads: PushReads): readonly PushPlace[] {
  if (status !== 0) {
    return [unplaced('git could not tell the address of the remote')];
  }
  if (entries === undefined) {
    return [unplaced('git could not tell whether the remote names a program of its own')];
  }
  if (entries.some(({ key }) => key === `remote.${name}.vcs`)) {
    return [unplaced('a program of its own does the push to the remote')];
  }
  const urls = stdout.replace(/\r?\n$/, '').split(/\r?\n/);
  return urls.map((url) => placeOf(url, reads));
}

/** Each `<base>` a config rewrites addresses to, with the prefixes it replaces, in the order git reads them. */
type Rewrites = Map<string, readonly string[]>;

/** The place an address typed on the line names once git has rewritten it; `entries` is undefined when git could not read its config. */
function typedPlace(address: string, rewrites: boolean, entries: readonly ConfigEntry[] | undefined, reads: PushReads): PushPlace {
  if (entries === undefined) {
    return unplaced('git could not tell whether its config rewrites the address');
  }
  const insteadOf: Rewrites = new Map();
  const pushInsteadOf: Rewrites = new Map();
  for (const { key, value } of entries) {
    const [, section, middle, field] = /^(url|remote)\.(.*)\.([a-z]+)$/.exec(key) ?? [];
    if (middle === undefined) {
      continue;
    }
    if (value === undefined) {
      return unplaced('the git config holds an address rule with no value');
    }
    if (section === 'remote') {
      if (middle === address) {
        return unplaced('a remote of the repository has the address as its name');
      }
      continue;
    }
    const rules = field === 'pushinsteadof' ? pushInsteadOf : insteadOf;
    rules.set(middle, [...(rules.get(middle) ?? []), value]);
  }
  const target = rewritten(address, pushInsteadOf) ?? rewritten(address, insteadOf);
  return target !== undefined && !rewrites ? unplaced('the config rewrites the address, but not for this push command') : placeOf(target ?? address, reads);
}

/** `address` with its longest prefix that `rules` hold replaced, the first of equals; undefined when they hold none. */
function rewritten(address: string, rules: Rewrites): string | undefined {
  let best: { readonly base: string; readonly length: number } | undefined;
  for (const [base, prefixes] of rules) {
    for (const prefix of prefixes) {
      if (address.startsWith(prefix) && (best === undefined || prefix.length > best.length)) {
        best = { base, length: prefix.length };
      }
    }
  }
  return best === undefined ? undefined : best.base + address.slice(best.length);
}

/** An address's login, host and port, with the path after it. */
interface HostAddress {
  readonly scheme: 'https' | 'ssh' | 'scp';
  readonly login: string | undefined;
  readonly host: string;
  readonly port: string | undefined;
  readonly path: string;
}

/** The place one resolved push address names. */
function placeOf(url: string, { codeHost, platform = process.platform }: PushReads): PushPlace {
  if (/^[A-Za-z0-9+.-]+::/.test(url)) {
    return unplaced('the address names a remote helper');
  }
  const [, scheme, rest] = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^]*)$/.exec(url) ?? [];
  if (scheme === 'file') {
    const path = platform === 'win32' ? rest?.replace(/^\/(?=[A-Za-z]:)/, '') : rest;
    return path !== undefined && onLocalDrive(path, platform) ? LOCAL : unplaced('the file address names another host');
  }
  if (scheme === 'https' || scheme === 'ssh') {
    const [, login, host, port, path] = /^(?:([^@/]*)@)?([^:/@]+)(?::(\d+))?\/([^]*)$/.exec(rest ?? '') ?? [];
    return host === undefined || path === undefined ? unplaced(UNREADABLE) : hostPlace({ scheme, login, host: host.toLowerCase(), port, path }, codeHost);
  }
  if (scheme !== undefined) {
    return unplaced('the address is no https, ssh or file address');
  }
  // As git reads it: a colon before any slash makes it host:path, but for a drive letter on Windows.
  if (/^[^/]*:/.test(url) && !(platform === 'win32' && /^[A-Za-z]:/.test(url))) {
    const [, login, host, path] = /^(?:([^@:/]*)@)?([^:/@]+):([^]*)$/.exec(url) ?? [];
    return host === undefined || path === undefined ? unplaced(UNREADABLE) : hostPlace({ scheme: 'scp', login, host: host.toLowerCase(), port: undefined, path }, codeHost);
  }
  const absolute = /^[\\/]|^[A-Za-z]:/.test(url);
  return url !== '' && (!absolute || onLocalDrive(url, platform)) ? LOCAL : unplaced("the path is off this host's drives");
}

const UNREADABLE = 'the address has a form the check cannot read';
/** The characters a login may hold with one reading only: a `#`, `?` or `\` may end the host for one program and not for another. */
const PLAIN_LOGIN = /^[\w.~%:+=!$&'()*,;-]*$/;
/** A host's full name or IPv4 address. A bare word, or an ending no public name has, is an alias of the ssh config, which names any host. */
const FULL_HOST = /^(?:[a-z0-9][a-z0-9-]*\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const PLAIN_HOST = /^[a-z0-9][a-z0-9.-]*$/;
const PATH_PART = /^[\w.-]+$/;

/** The place an address on a host names. */
function hostPlace({ scheme, login, host, port, path }: HostAddress, codeHost: string): PushPlace {
  if (login !== undefined && (!PLAIN_LOGIN.test(login) || login.toLowerCase().includes(codeHost))) {
    return unplaced('the login of the address looks like a host');
  }
  if (!(scheme === 'https' ? PLAIN_HOST : FULL_HOST).test(host)) {
    return unplaced(scheme === 'https' ? UNREADABLE : 'the host may be an alias of the ssh config');
  }
  const onCodeHost = host === codeHost;
  const parts = (onCodeHost ? path : path.replace(/^\//, '')).replace(/\/$/, '').split('/');
  const name = parts.at(-1)?.replace(/\.git$/, '') ?? '';
  const owners = parts.slice(0, -1);
  if (owners.length === 0 || ![...owners, name].every((part) => PATH_PART.test(part) && part !== '.' && part !== '..')) {
    return unplaced('the address names no plain owner and repository');
  }
  const owner = owners.join('/');
  if (!onCodeHost) {
    return { kind: 'other-host', host, port, owner, name };
  }
  const plain = owners.length === 1 && port === undefined && (scheme === 'https' || login === 'git');
  return plain ? { kind: 'repo', repo: `${owner}/${name}`.toLowerCase() } : unplaced('the address reaches the code host in a form the check does not read');
}
