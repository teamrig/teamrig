import type { PushToProtected } from '../config/types.ts';
import type { GitRead } from '../core/git-run.ts';
import { BranchMoves, type BranchView } from './branch-moves.ts';
import { trustedScriptMatcher } from './interpreters.ts';
import { findGitInvocations, type FinderContext, type GitConfigReader, type GitInvocation, type GitInvocations, type ReadingSpan } from './invocations.ts';
import { bareMirror, type MirrorReading } from './mirror-remote.ts';
import { namedPushTarget, type MapChange, type NamedPushTarget } from './named-push.ts';
import { globs, type ShellDialect, type ShellWord } from './tokenizer.ts';

/** `allow` emits nothing, so Claude Code's normal permission flow decides. */
export type PushDecision = 'allow' | 'ask' | 'deny';

interface PushFlags {
  force: boolean;
  /** `--force-with-lease`: a forced push that first checks the remote branch is where the pusher last saw it. */
  leased: boolean;
  delete: boolean;
  dryRun: boolean;
  all: boolean;
  mirror: boolean;
  prune: boolean;
  help: boolean;
}

/**
 * What the options of a `git push` say it sends beside its refspecs, as the line gives them; every other push command
 * has {@link NO_SENDS}, but for `receivePack`. The guard's verdict reads none of it.
 */
export interface PushSends {
  /** `--tags`: every tag goes too. */
  readonly tags: boolean;
  /** `--follow-tags` or `--no-follow-tags`; undefined when neither is given, as only then `push.followTags` decides. */
  readonly followTags: boolean | undefined;
  /** The value of `--recurse-submodules=<value>`; `no` for `--no-recurse-submodules`. */
  readonly recurseSubmodules: ShellWord | undefined;
  /** Every `-o` or `--push-option` value, in order. */
  readonly pushOptions: readonly ShellWord[];
  /** The value of `--repo`. */
  readonly repo: ShellWord | undefined;
  /** True when `--receive-pack` or `--exec` names the program that takes the push; `send-pack` and `http-push` set it too. */
  readonly receivePack: boolean;
  /** True when a word only known when the line runs may change which words are options, so any field here may be off. */
  readonly unsettledOptions: boolean;
}

/** One push (`git push`, `git send-pack`, `git http-push`, `git subtree push`): where it runs, its flags, its remote and refspecs. */
export interface PushCommand extends Readonly<PushFlags> {
  /** Undefined when the folder is only known when the line runs. */
  readonly dir: string | undefined;
  readonly remote: ShellWord | undefined;
  /** True when a word only known when the line runs may change which word is the remote: see {@link remoteMoves}. */
  readonly remoteUnsettled: boolean;
  /** False for `send-pack` and `http-push`, which take an address as it stands: git's `insteadOf` rules leave it alone. */
  readonly rewrites: boolean;
  readonly refspecs: readonly ShellWord[];
  /** True when `-c`, `--config-env` or a `GIT_CONFIG*` variable may change where a bare push goes. */
  readonly configOverride: boolean;
  /** True for a `send-pack` or `http-push` with no refs, which pushes the matching branches. */
  readonly matching: boolean;
  /**
   * True for `git push`, which sends a branch named alone where its config maps it (see `namedPushTarget`);
   * `send-pack`, `http-push` and `subtree push` send it to its own name.
   */
  readonly mapsNamed: boolean;
  readonly sends: PushSends;
}

/** What the guard asks a repository; the hook asks git, tests pass a fake. */
export interface RepoState extends GitConfigReader {
  /**
   * The checked-out branch in `dir`, none on a detached HEAD or outside a repository; or which read git did not answer
   * (T3384), which says nothing of the branch.
   */
  branch(dir: string): GitRead<string | undefined>;
  /** The short id of the commit checked out in `dir`, or undefined when git cannot tell (no repository, no commit yet). */
  head(dir: string): string | undefined;
  /**
   * The remote branch a bare `git push` of `branch` (by default the checked-out one) in `dir` updates, such as
   * `origin/main`, if any; or which read git did not answer (T3384), never read as a branch with no upstream.
   */
  pushTarget(dir: string, branch?: string): GitRead<string | undefined>;
}

export interface GuardContext {
  readonly cwd: string;
  /** The user's home folder, for `cd ~`. */
  readonly home: string;
  readonly dialect: ShellDialect;
  readonly protectedBranches: readonly string[];
  /**
   * What a normal push to a protected branch gets: `ask`, else the verdict allows it and marks it `protectedPush`; under
   * `lead` the hook then decides whether the session may push (push-guard.ts).
   */
  readonly pushToProtected: PushToProtected;
  readonly repo: RepoState;
  /** Globs of the script files an interpreter runs whose text is not read (`pushGuard.trustedScripts`); absent trusts none. */
  readonly trustedScripts?: readonly string[];
}

/** A protected branch a push updates: the commits of `source` not yet on `base` are what it sends. */
export interface ProtectedUpdate {
  readonly dir: string;
  /** The branch's remote-tracking ref as last fetched, such as `origin/main`. */
  readonly base: string;
  /** The local ref the push sends, such as `HEAD` or `feature`. */
  readonly source: string;
}

/** A readable push to a protected branch: `normal`, or `leased` when it uses `--force-with-lease`. */
export type ProtectedPush = 'normal' | 'leased';

/** The decision on a whole command line, with the protected updates its pushes send. */
export interface PushVerdict {
  readonly decision: PushDecision;
  /**
   * What the line's readable pushes to a protected branch send; empty when it has none or is refused. `--all`, a
   * matching push and a push the guard cannot read add none, since what they send is not known.
   */
  readonly updates: readonly ProtectedUpdate[];
  /**
   * Set when the line pushes to a protected branch with neither a refusal nor a doubt: the decision is then `ask`,
   * or `allow` for a `normal` push under `pushToProtected: allow`, `lead` or `gated`. A `leased` push always asks.
   */
  readonly protectedPush?: ProtectedPush;
  /** Set only when the guard asks because it cannot read part of the line with confidence: why, as {@link doubtReason} words it. */
  readonly doubt?: string;
  /**
   * On a refusal or a doubt, the words or folders in the line it hinges on (a refspec, a flag, a word only known when it
   * runs, the folder git did not answer for), for the security reviewer's triage line; never set when there are none.
   */
  readonly reached?: readonly string[];
}

/** `git push` long options, so an abbreviation (`--dry`, `--mirr`) reads as git reads it. */
const PUSH_LONG_OPTIONS: readonly string[] = [
  'all', 'branches', 'mirror', 'delete', 'tags', 'dry-run', 'porcelain', 'force', 'force-with-lease', 'force-if-includes', 'repo',
  'set-upstream', 'thin', 'receive-pack', 'exec', 'progress', 'prune', 'no-verify', 'verify', 'follow-tags', 'signed', 'atomic',
  'push-option', 'ipv4', 'ipv6', 'recurse-submodules', 'quiet', 'verbose', 'help',
];
/** Long options whose value may be the next word. */
const PUSH_VALUED: ReadonlySet<string> = new Set(['repo', 'receive-pack', 'exec', 'push-option']);
/** `--force-with-lease` reads as `leased`, not `force`: a leased push to a protected branch asks rather than being refused. */
const LONG_FLAGS: ReadonlyMap<string, keyof PushFlags> = new Map<string, keyof PushFlags>([
  ['force', 'force'],
  ['force-with-lease', 'leased'],
  ['delete', 'delete'],
  ['dry-run', 'dryRun'],
  ['all', 'all'],
  ['branches', 'all'],
  ['mirror', 'mirror'],
  ['prune', 'prune'],
  ['help', 'help'],
]);
const SHORT_FLAGS: ReadonlyMap<string, keyof PushFlags> = new Map<string, keyof PushFlags>([
  ['f', 'force'],
  ['d', 'delete'],
  ['n', 'dryRun'],
  ['h', 'help'],
]);
const SEND_PACK_FLAGS: ReadonlyMap<string, keyof PushFlags> = new Map<string, keyof PushFlags>([
  ['--all', 'all'],
  ['--force', 'force'],
  ['--dry-run', 'dryRun'],
  ['--mirror', 'mirror'],
]);
/** `git subtree` options whose value may be the next word. */
const SUBTREE_VALUED: ReadonlySet<string> = new Set(['-P', '--prefix', '-m', '--message', '-b', '--branch', '--onto']);
/** The ways to name the checked-out branch inside `$( )` or backticks, which read as `HEAD`. */
const CURRENT_BRANCH_QUERY = String.raw`\s*git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+(?:-q\s+)?--short\s+(?:-q\s+)?HEAD)\s*`;
const CURRENT_BRANCH = new RegExp(String.raw`\$\(${CURRENT_BRANCH_QUERY}\)|` + '`' + CURRENT_BRANCH_QUERY + '`', 'g');

const NO_FLAGS: PushFlags = { force: false, leased: false, delete: false, dryRun: false, all: false, mirror: false, prune: false, help: false };
const NO_SENDS: PushSends = { tags: false, followTags: undefined, recurseSubmodules: undefined, pushOptions: [], repo: undefined, receivePack: false, unsettledOptions: false };
/** `send-pack`'s two names for the option that names the program taking the push, cut short as git allows. */
const SEND_PACK_RECEIVER = /^--(?:rec|e)/;
const NO_WORD: ShellWord = { text: '', dynamic: false };

/** True for a word bash may hand git as other text, or as more or fewer words: one only known when it runs, or a glob. */
function unsettled(word: ShellWord | undefined): boolean {
  return word !== undefined && (word.dynamic || globs(word));
}
/** True when the remote, or a word before it, is unsettled: it may be no word or several. With no remote, any word may become one. */
function remoteMoves(args: readonly ShellWord[], remote: ShellWord | undefined): boolean {
  return args.slice(0, remote === undefined ? undefined : args.indexOf(remote) + 1).some(unsettled);
}
/** The flags that make a push softer when on; every other flag makes it softer when a `--no-` turns it off. */
const SOFT_WHEN_ON: ReadonlySet<keyof PushFlags> = new Set<keyof PushFlags>(['dryRun', 'help']);

/** One flag an option word sets, in the order the line gives them. */
interface FlagSetting {
  readonly flag: keyof PushFlags;
  readonly on: boolean;
}

/**
 * The flags `settings` leave, the last setting of each winning. A setting that makes the push softer counts only when
 * every option word, values included, is written out; with one only known when it runs (`doubtful`), wherever it
 * stands, only harder settings count: the shell drops an empty value and splits an unquoted one, so such a word may
 * change which words git reads as options and their values.
 */
function settledFlags(settings: readonly FlagSetting[], doubtful: boolean): PushFlags {
  const flags: PushFlags = { ...NO_FLAGS };
  for (const { flag, on } of settings) {
    if (!doubtful || SOFT_WHEN_ON.has(flag) !== on) {
      flags[flag] = on;
    }
  }
  return flags;
}

/** The long option a word names, as git's option parser reads an unambiguous abbreviation; `negated` for `--no-x`. */
function longOption(name: string): { readonly option: string; readonly negated: boolean } | undefined {
  const match = (candidate: string): string | undefined => {
    if (PUSH_LONG_OPTIONS.includes(candidate)) {
      return candidate;
    }
    const found = PUSH_LONG_OPTIONS.filter((option) => option.startsWith(candidate));
    return found.length === 1 ? found[0] : undefined;
  };
  const direct = match(name);
  if (direct !== undefined) {
    return { option: direct, negated: false };
  }
  const negated = name.startsWith('no-') ? match(name.slice(3)) : undefined;
  return negated === undefined ? undefined : { option: negated, negated: true };
}

/** One option word as {@link longOption} names it, with the value the line gives it, if any. */
interface OptionSetting {
  readonly option: string;
  readonly negated: boolean;
  readonly value: ShellWord | undefined;
}

/** What `options` say the push sends: the last setting of each wins, and every push option since a `--no-push-option` counts. */
function sendsOf(options: readonly OptionSetting[], unsettledOptions: boolean): PushSends {
  let { tags, followTags, recurseSubmodules, repo, receivePack } = NO_SENDS;
  const pushOptions: ShellWord[] = [];
  for (const { option, negated, value } of options) {
    if (option === 'tags') {
      tags = !negated;
    } else if (option === 'follow-tags') {
      followTags = !negated;
    } else if (option === 'recurse-submodules') {
      recurseSubmodules = negated ? { text: 'no', dynamic: false } : value;
    } else if (option === 'repo') {
      repo = negated ? undefined : value;
    } else if (option === 'receive-pack' || option === 'exec') {
      receivePack = !negated;
    } else if (option === 'push-option' && negated) {
      pushOptions.length = 0;
    } else if (option === 'push-option' && value !== undefined) {
      pushOptions.push(value);
    }
  }
  return { tags, followTags, recurseSubmodules, pushOptions, repo, receivePack, unsettledOptions };
}

function readPushArgs(invocation: GitInvocation): PushCommand {
  const { args } = invocation;
  const settings: FlagSetting[] = [];
  const options: OptionSetting[] = [];
  const positionals: ShellWord[] = [];
  let endOfOptions = false;
  let doubtful = false;
  /** Takes the word after `index` as a value, noting whether it is only known when it runs. */
  const valueAfter = (index: number): number => {
    doubtful ||= unsettled(args[index + 1]);
    return index + 1;
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? NO_WORD;
    const text = arg.text;
    doubtful ||= !endOfOptions && unsettled(arg);
    if (endOfOptions || arg.dynamic || !text.startsWith('-') || text === '-') {
      positionals.push(arg);
    } else if (text === '--') {
      endOfOptions = true;
    } else if (text.startsWith('--')) {
      const equals = text.indexOf('=');
      const named = longOption(equals === -1 ? text.slice(2) : text.slice(2, equals));
      let value: ShellWord | undefined = equals === -1 ? undefined : { text: text.slice(equals + 1), dynamic: false };
      if (named !== undefined && !named.negated && PUSH_VALUED.has(named.option) && equals === -1) {
        index = valueAfter(index);
        value = args[index];
      }
      if (named !== undefined) {
        options.push({ ...named, value });
      }
      const flag = named === undefined ? undefined : LONG_FLAGS.get(named.option);
      if (named !== undefined && flag !== undefined) {
        settings.push({ flag, on: !named.negated });
      }
    } else {
      for (let at = 1; at < text.length; at += 1) {
        if (text.charAt(at) === 'o') {
          // -o takes a value: the rest of this word, else the next word.
          const inNext = at + 1 === text.length;
          index = inNext ? valueAfter(index) : index;
          options.push({ option: 'push-option', negated: false, value: inNext ? args[index] : { text: text.slice(at + 1), dynamic: false } });
          break;
        }
        const flag = SHORT_FLAGS.get(text.charAt(at));
        if (flag !== undefined) {
          settings.push({ flag, on: true });
        }
      }
    }
  }
  const flags = settledFlags(settings, doubtful);
  const [remote, ...refspecs] = positionals;
  return { dir: invocation.dir, ...flags, remote, remoteUnsettled: remoteMoves(args, remote), rewrites: true, refspecs, configOverride: invocation.configOverride, matching: false, mapsNamed: true, sends: sendsOf(options, doubtful) };
}

/**
 * `git send-pack` and `git http-push`: `--all`, `--force`, `--force-with-lease[=…]`, `--mirror`, `--stdin`; with no refs
 * they push the matching branches. A `--dry-run` counts only when no word is only known when it runs (see `settledFlags`).
 */
function readSendPack(invocation: GitInvocation): PushCommand {
  const settings: FlagSetting[] = [];
  const positionals: ShellWord[] = [];
  let stdin = false;
  for (const arg of invocation.args) {
    const flag = arg.dynamic ? undefined : SEND_PACK_FLAGS.get(arg.text);
    if (flag !== undefined) {
      settings.push({ flag, on: true });
    } else if (!arg.dynamic && (arg.text === '--force-with-lease' || arg.text.startsWith('--force-with-lease='))) {
      settings.push({ flag: 'leased', on: true });
    } else if (arg.text === '--stdin') {
      stdin = true;
    } else if (arg.dynamic || !arg.text.startsWith('-')) {
      positionals.push(arg);
    }
  }
  const flags = settledFlags(settings, invocation.args.some(unsettled));
  const receivePack = invocation.args.some((arg) => SEND_PACK_RECEIVER.test(arg.text));
  const [remote, ...refs] = positionals;
  const refspecs = stdin ? [...refs, { text: '<stdin>', dynamic: true }] : refs;
  return { dir: invocation.dir, ...flags, remote, remoteUnsettled: remoteMoves(invocation.args, remote), rewrites: false, refspecs, configOverride: invocation.configOverride, matching: refspecs.length === 0, mapsNamed: false, sends: { ...NO_SENDS, receivePack } };
}

/** `git subtree push --prefix=<dir> <remote> <branch>`, which pushes a split history to `<branch>`. */
function readSubtreePush(invocation: GitInvocation): PushCommand | undefined {
  const operands: ShellWord[] = [];
  const { args } = invocation;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? NO_WORD;
    if (!arg.dynamic && arg.text.startsWith('-')) {
      index += SUBTREE_VALUED.has(arg.text) ? 1 : 0;
    } else {
      operands.push(arg);
    }
  }
  const [command, remote, branch] = operands;
  if (command?.text !== 'push' || branch === undefined) {
    return undefined;
  }
  return { dir: invocation.dir, ...NO_FLAGS, remote, remoteUnsettled: remoteMoves(args, remote), rewrites: true, refspecs: [branch], configOverride: invocation.configOverride, matching: false, mapsNamed: false, sends: NO_SENDS };
}

/** Reads a git command as a push; undefined for any other command. */
export function parsePush(invocation: GitInvocation): PushCommand | undefined {
  switch (invocation.subcommand) {
    case 'push':
      return readPushArgs(invocation);
    case 'send-pack':
    case 'http-push':
      return readSendPack(invocation);
    case 'subtree':
      return readSubtreePush(invocation);
    default:
      return undefined;
  }
}

/** Strips `refs/heads/`, `heads/` and a remote-tracking prefix such as `refs/remotes/origin/`. */
function branchName(ref: string | undefined): string {
  return (ref ?? '').replace(/^(?:refs\/)?heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '');
}

interface Refspec {
  /** `+` forces this one update. */
  readonly plus: boolean;
  /** Empty for a deletion (`:branch`). */
  readonly source: string;
  readonly destination: string;
}

function readRefspec(refspec: string): Refspec {
  const plus = refspec.startsWith('+');
  const spec = plus ? refspec.slice(1) : refspec;
  const colon = spec.indexOf(':');
  return { plus, source: colon === -1 ? spec : spec.slice(0, colon), destination: colon === -1 ? spec : spec.slice(colon + 1) };
}

/** A refspec only known when it runs reads as `HEAD` when it only names the checked-out branch; else undefined. */
function currentBranchIdiom(text: string): string | undefined {
  const replaced = text.replace(CURRENT_BRANCH, 'HEAD');
  return replaced !== text && !/[$`]/.test(replaced) ? replaced : undefined;
}

/** True when a destination, which may be a glob such as `*`, covers a protected branch. */
function coversProtected(destination: string, protectedBranches: ReadonlySet<string>): boolean {
  if (!destination.includes('*')) {
    return protectedBranches.has(destination);
  }
  const escaped = destination.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`^${escaped.join('.*')}$`);
  return [...protectedBranches].some((branch) => pattern.test(branch));
}

/** The decision on one push. */
interface Judgement {
  readonly decision: PushDecision;
  readonly updates: readonly ProtectedUpdate[];
  readonly doubt?: string;
  /** What a refusal or a doubt hinges on, as {@link PushVerdict.reached} says. */
  readonly reached?: readonly string[];
}

/** A doubt about one push, with the words or folders it hinges on. */
interface Doubted {
  readonly reason: string;
  readonly reached: readonly string[];
}

const ALLOW: Judgement = { decision: 'allow', updates: [] };
const ASK_UNLISTED: Judgement = { decision: 'ask', updates: [] };
/** `reached` only when there is something to name, so a verdict with nothing to name reads as before. */
const reachedPart = (reached: readonly string[]): { readonly reached?: readonly string[] } => (reached.length === 0 ? {} : { reached });
const denyOn = (...reached: string[]): Judgement => ({ decision: 'deny', updates: [], ...reachedPart(reached) });
const doubted = (reason: string, ...reached: string[]): Doubted => ({ reason, reached });
const askInDoubt = ({ reason, reached }: Doubted): Judgement => ({ decision: 'ask', updates: [], doubt: reason, ...reachedPart(reached) });
/** The word a shell word stands for, as written: none for a word the line leaves out. */
const wordOf = (word: ShellWord | undefined): string[] => (word === undefined ? [] : [word.text]);
/** The folder a push runs in, which a doubt about a git read there hinges on: none when only known when it runs. */
const folderOf = (push: PushCommand): string[] => (push.dir === undefined ? [] : [push.dir]);
/** The flags that turn a push to a protected branch into a refusal, as git spells them in full. */
function refusingFlags(push: PushCommand): string[] {
  return [...(push.force ? ['--force'] : []), ...(push.delete ? ['--delete'] : []), ...(push.prune ? ['--prune'] : [])];
}
/** A variable in the remote's place may hold several words (`$ARGS` = `origin main`), refspecs and force flags included. */
const DYNAMIC_REMOTE = 'its remote is only known when it runs, and may carry refspecs or flags';
/** `-c remote.<name>.push=...` or a GIT_CONFIG file can map a bare push, or a refspec with no `:<dst>`, onto any remote branch. */
const CONFIG_OVERRIDE = 'a -c option or GIT_CONFIG variable can change where it pushes';
/** bash puts the file names a glob matches in its place, so `ma?n` may push `main`, and `fe*` a refspec such as `+HEAD:main`. */
const GLOB_REFSPEC = 'a refspec holds a glob the shell may turn into file names';

/** The checked-out branch as the line's view sees it; `unknown` when the line moved it beyond reading. */
type CurrentBranch =
  | { readonly kind: 'known'; readonly name: string | undefined }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'unanswered'; readonly reason: string };

/** The doubt of a push whose branch or push target failed to read (T3384): where it goes is not known. */
function unansweredDoubt(reason: string): string {
  return reason.startsWith('the working folder ') ? reason : `git did not answer a read of where it pushes (${reason})`;
}

/** The push target of a branch the line pushes to its own name: none. */
const NO_TARGET: GitRead<string | undefined> = { ok: true, value: undefined };

/** Judges one push: deny a force, mirror or delete of a protected branch, ask before any other push to one, and ask when in doubt. */
class PushJudge {
  private readonly repo: RepoState;
  private readonly protectedBranches: ReadonlySet<string>;

  constructor(repo: RepoState, protectedBranches: ReadonlySet<string>) {
    this.repo = repo;
    this.protectedBranches = protectedBranches;
  }

  /** `change`: what earlier commands in the line may have changed of where a branch named alone pushes. */
  judge(push: PushCommand, view: BranchView, change: MapChange): Judgement {
    if (push.help || push.dryRun) {
      return ALLOW;
    }
    if (push.mirror) {
      return denyOn('--mirror');
    }
    if (push.all || push.matching) {
      return this.everyBranch(push, view);
    }
    if (push.refspecs.length > 0) {
      return this.explicit(push, view, change);
    }
    return push.dir === undefined ? askInDoubt(doubted('the folder it runs in is only known when it runs')) : this.bare(push, push.dir, view);
  }

  private current(dir: string | undefined, view: BranchView): CurrentBranch {
    if (view.kind === 'branch') {
      return { kind: 'known', name: view.branch };
    }
    if (view.kind !== 'repo' || dir === undefined) {
      return { kind: 'unknown' };
    }
    const read = this.repo.branch(dir);
    return read.ok ? { kind: 'known', name: read.value } : { kind: 'unanswered', reason: read.reason };
  }

  /** The local ref a push sends as `HEAD`, for listing its commits; undefined when that ref only exists once the line runs. */
  private headSource(view: BranchView): string | undefined {
    if (view.kind === 'repo') {
      return 'HEAD';
    }
    return view.kind === 'branch' && view.target === 'read' ? view.branch : undefined;
  }

  /** A push with no refspec: it updates the branch's push target, else the branch of the same name. */
  private bare(push: PushCommand, dir: string, view: BranchView): Judgement {
    if (unsettled(push.remote)) {
      return askInDoubt(doubted(DYNAMIC_REMOTE, ...wordOf(push.remote)));
    }
    if (push.configOverride) {
      return askInDoubt(doubted(CONFIG_OVERRIDE));
    }
    // A remote's mirror setting wins over push.default: git then pushes every ref, forced, and deletes the rest.
    const mirror = this.mirrorOf(push, dir, view);
    if (mirror.kind === 'mirror') {
      return denyOn(...wordOf(push.remote));
    }
    const pushDefault = this.repo.config(dir, 'push.default');
    if (pushDefault.kind === 'set' && pushDefault.value.trim().toLowerCase() === 'matching') {
      return push.force || push.prune ? denyOn(...refusingFlags(push)) : ASK_UNLISTED;
    }
    if (view.kind === 'unknown' || (view.kind === 'branch' && view.target === 'unknown')) {
      return askInDoubt(doubted('an earlier command in the line changes the branch or its upstream'));
    }
    if (mirror.kind === 'doubt') {
      return askInDoubt(doubted(mirror.doubt, dir));
    }
    const targetRead = view.kind === 'branch' && view.target === 'same' ? NO_TARGET : this.repo.pushTarget(dir, view.kind === 'branch' ? view.branch : undefined);
    if (!targetRead.ok) {
      return askInDoubt(doubted(unansweredDoubt(targetRead.reason), dir));
    }
    const pushTarget = targetRead.value;
    const localRead: GitRead<string | undefined> = view.kind === 'branch' ? { ok: true, value: view.branch } : this.repo.branch(dir);
    if (!localRead.ok) {
      return askInDoubt(doubted(unansweredDoubt(localRead.reason), dir));
    }
    const target = branchName(pushTarget === undefined ? localRead.value : pushTarget.replace(/^[^/]+\//, ''));
    if (!this.protectedBranches.has(target)) {
      return ALLOW;
    }
    if (push.force) {
      return denyOn('--force', target);
    }
    const via = push.remote === undefined ? (pushTarget?.split('/')[0] ?? 'origin') : unsettled(push.remote) ? undefined : push.remote.text;
    const source = this.headSource(view);
    return { decision: 'ask', updates: via === undefined || source === undefined ? [] : [{ dir, base: `${via}/${target}`, source }] };
  }

  /**
   * `--all`, `--branches` or a send-pack with no refs: every branch goes, so a force or prune is refused. A `git push`
   * of every branch to a remote set to mirror runs as `--mirror --force` too, deleting each remote branch the repository
   * lacks. Every other such push asks, doubts included, so only a readable mirror setting changes the answer.
   */
  private everyBranch(push: PushCommand, view: BranchView): Judgement {
    if (push.force || push.prune) {
      return denyOn(...refusingFlags(push));
    }
    const dir = push.mapsNamed && !unsettled(push.remote) && !push.configOverride ? push.dir : undefined;
    return dir !== undefined && this.mirrorOf(push, dir, view).kind === 'mirror' ? denyOn(...wordOf(push.remote)) : ASK_UNLISTED;
  }

  /**
   * Whether a push with no refspec mirrors by its remote's config. Only `git push` reads `remote.<name>.mirror` (a
   * send-pack takes no remote name, a subtree push names its branch). With no remote named, the checked-out branch
   * picks one; when an earlier command moved the branch, or git did not answer which branch it is (T3384), that is a
   * doubt.
   */
  private mirrorOf(push: PushCommand, dir: string, view: BranchView): MirrorReading {
    if (push.remote !== undefined) {
      return bareMirror(this.repo, dir, push.remote.text, undefined);
    }
    if (view.kind === 'unknown') {
      return { kind: 'doubt', doubt: 'an earlier command in the line changes the branch that picks the remote' };
    }
    if (view.kind === 'branch') {
      return bareMirror(this.repo, dir, undefined, view.branch);
    }
    const read = this.repo.branch(dir);
    return read.ok ? bareMirror(this.repo, dir, undefined, read.value) : { kind: 'doubt', doubt: unansweredDoubt(read.reason) };
  }

  /** A push with refspecs: each destination that is (or, as a glob, covers) a protected branch asks, or denies when forced or deleted. */
  private explicit(push: PushCommand, view: BranchView, change: MapChange): Judgement {
    let asked = false;
    let doubt: Doubted | undefined = unsettled(push.remote) ? doubted(DYNAMIC_REMOTE, ...wordOf(push.remote)) : undefined;
    const updates: ProtectedUpdate[] = [];
    const remote = push.remote === undefined || unsettled(push.remote) ? undefined : push.remote.text;
    for (let index = 0; index < push.refspecs.length; index += 1) {
      const word = push.refspecs[index] ?? NO_WORD;
      if (!word.dynamic && word.text === 'tag') {
        index += 1;
        continue;
      }
      const text = word.dynamic ? currentBranchIdiom(word.text) : word.text;
      if (text === undefined) {
        doubt ??= doubted('a refspec is only known when it runs', word.text);
        continue;
      }
      if (globs(word)) {
        // Still read as written: with no file matching it, bash hands git the glob itself.
        doubt ??= doubted(GLOB_REFSPEC, word.text);
      }
      if (text === ':' || text === '+:') {
        // `:` pushes every branch the remote also has, protected ones included.
        if (push.force || push.prune || text.startsWith('+')) {
          return denyOn(word.text, ...refusingFlags(push));
        }
        asked = true;
        continue;
      }
      const { plus, source, destination } = readRefspec(text);
      const named = branchName(destination);
      const target = named === 'HEAD' || named === '@' ? this.current(push.dir, view) : { kind: 'known' as const, name: named };
      if (target.kind === 'unknown') {
        doubt ??= doubted(push.dir === undefined ? 'the folder it runs in is only known when it runs' : 'an earlier command in the line changes the branch HEAD names', word.text);
        continue;
      }
      if (target.kind === 'unanswered') {
        doubt ??= doubted(unansweredDoubt(target.reason), word.text, ...folderOf(push));
        continue;
      }
      const dest = branchName(target.name);
      // Git maps a branch named alone (no `:<dst>`, no `+`, not HEAD itself); the current-branch idiom names one when it runs.
      const alone = push.mapsNamed && !text.includes(':') && !plus && !push.delete && dest !== '' && !dest.includes('*') && (word.dynamic || dest === branchName(source));
      const mapped = alone ? this.namedTarget(push, dest, change) : { kind: 'to' as const, ref: dest };
      if (mapped.kind === 'doubt') {
        doubt ??= doubted(mapped.doubt, word.text, ...folderOf(push));
        continue;
      }
      const branch = branchName(mapped.ref);
      if (!coversProtected(branch, this.protectedBranches)) {
        // A `-c` setting is read only when the line runs; keep the doubt for any refspec without its `:<dst>`.
        if (push.configOverride && !text.includes(':')) {
          doubt ??= doubted(CONFIG_OVERRIDE, word.text);
        }
        continue;
      }
      if (plus || push.force || push.delete || source === '' || (push.prune && branch.includes('*'))) {
        return denyOn(word.text, ...refusingFlags(push));
      }
      asked = true;
      const sent = source === 'HEAD' || source === '@' ? this.headSource(view) : source;
      if (push.dir !== undefined && !branch.includes('*') && remote !== undefined && sent !== undefined) {
        updates.push({ dir: push.dir, base: `${remote}/${branch}`, source: sent });
      }
    }
    // A doubt stands beside a protected refspec: the unread one may force or delete it, so it never reads as a normal push.
    if (asked && doubt === undefined) {
      return { decision: 'ask', updates };
    }
    return doubt === undefined ? ALLOW : askInDoubt(doubt);
  }

  /** Where a branch named alone lands: a name that is protected already asks, so only another one is mapped. */
  private namedTarget(push: PushCommand, branch: string, change: MapChange): NamedPushTarget {
    if (coversProtected(branch, this.protectedBranches)) {
      return { kind: 'to', ref: branch };
    }
    if (push.configOverride) {
      return { kind: 'doubt', doubt: CONFIG_OVERRIDE };
    }
    if (push.remote === undefined || unsettled(push.remote)) {
      return { kind: 'doubt', doubt: DYNAMIC_REMOTE };
    }
    if (push.dir === undefined) {
      return { kind: 'doubt', doubt: 'the folder it runs in is only known when it runs' };
    }
    return namedPushTarget(this.repo, push.dir, push.remote.text, branch, change);
  }
}

/**
 * Judges a whole Bash or PowerShell command line: the strictest decision among the pushes it runs, and for an
 * `ask` what each asked push updates. The line is read as its shell would (see `findGitInvocations`): text in
 * quotes, comments and heredocs is never a command, `cd` and `git -C` move the folder, wrappers and nested
 * shells are seen through, and git aliases are expanded. A branch change earlier in the line (`git checkout
 * main && git push`) is followed (see `BranchMoves`). When part of the line cannot be read with confidence, the
 * guard asks: always for a push it cannot read, and for anything else it cannot read when the line says `push`.
 * With no protected branch there is nothing to guard, so every line is allowed, mirrors and doubts included.
 * Under `pushToProtected: allow`, `lead` or `gated` a normal push to a protected branch is allowed and marked; a refusal, a
 * leased push and a doubt are not changed by it.
 */
export function evaluatePushes(command: string, context: GuardContext): PushVerdict {
  if (context.protectedBranches.length === 0) {
    return { decision: 'allow', updates: [] };
  }
  return judgePushes(findGitInvocations(command, finderContextOf(context)), context);
}

/** How the guard's finder reads a line for `context`. */
export function finderContextOf(context: GuardContext): FinderContext {
  const trusted = context.trustedScripts ?? [];
  const base = { cwd: context.cwd, home: context.home, dialect: context.dialect, git: context.repo };
  return trusted.length === 0 ? base : { ...base, trustedScript: trustedScriptMatcher(trusted, context.cwd) };
}

/** {@link evaluatePushes} for the git commands already found in a line, so a caller that also reads them finds them once. */
export function judgePushes(found: GitInvocations, context: GuardContext): PushVerdict {
  const protectedBranches = new Set(context.protectedBranches);
  if (protectedBranches.size === 0) {
    return { decision: 'allow', updates: [] };
  }
  const moves = new BranchMoves(protectedBranches);
  const judge = new PushJudge(context.repo, protectedBranches);
  let protectedPush: ProtectedPush | undefined;
  let doubt: Doubted | undefined;
  const updates: ProtectedUpdate[] = [];
  for (const [index, invocation] of found.invocations.entries()) {
    if (afterMovingReading(found, index, moves)) {
      moves.forget();
    }
    const push = parsePush(invocation);
    if (push !== undefined) {
      const judgement = judge.judge(push, push.dir === undefined ? { kind: 'unknown' } : moves.view(push.dir), moves.mapChange());
      if (judgement.decision === 'deny') {
        return { decision: 'deny', updates: [], ...reachedPart(judgement.reached ?? []) };
      }
      if (judgement.decision === 'ask' && judgement.doubt === undefined) {
        protectedPush = push.leased || protectedPush === 'leased' ? 'leased' : 'normal';
        updates.push(...judgement.updates);
      }
      if (judgement.doubt !== undefined) {
        doubt ??= doubted(judgement.doubt, ...(judgement.reached ?? []));
      }
    }
    moves.observe(invocation);
  }
  if (protectedPush === 'leased' || (protectedPush === 'normal' && context.pushToProtected === 'ask')) {
    return { decision: 'ask', updates, protectedPush };
  }
  // An interpreter's text is its script, but what it writes may fill any doubt, so it names a push for every one.
  const lineDoubt = found.doubts.find((candidate) => !candidate.gated || found.mentionsPush || found.scriptMentionsPush)?.reason;
  doubt ??= lineDoubt === undefined ? undefined : doubted(lineDoubt);
  if (doubt !== undefined) {
    return { decision: 'ask', updates, doubt: doubt.reason, ...reachedPart(doubt.reached) };
  }
  return protectedPush === undefined ? { decision: 'allow', updates: [] } : { decision: 'allow', updates, protectedPush };
}

/**
 * True when `index` ends a reading of what a package runner starts (see `ReadingSpan`) and a reading up to it may
 * move a branch: only one reading runs, so where a branch stands from there on is not known.
 */
function afterMovingReading(found: GitInvocations, index: number, moves: BranchMoves): boolean {
  return found.readings.some(
    (span) => span.ends.includes(index) && readingsDiffer(found.invocations, span) && found.invocations.slice(span.start, index).some((invocation) => moves.moves(invocation)),
  );
}

/** True when the readings of `span` run different git commands; when they all run the same ones, any of them is the one that runs. */
function readingsDiffer(invocations: readonly GitInvocation[], { start, ends }: ReadingSpan): boolean {
  const runs: string[] = [];
  let from = start;
  for (const end of ends) {
    runs.push(invocations.slice(from, end).map(invocationKey).join('\n'));
    from = end;
  }
  return new Set(runs).size > 1;
}

/** What a git run is, for telling two readings apart. */
function invocationKey({ dir, subcommand, args, configOverride, hooksOverride }: GitInvocation): string {
  return JSON.stringify([dir ?? null, subcommand, args.map(({ text, dynamic }) => [text, dynamic]), configOverride, hooksOverride ?? null]);
}

/** Why the guard stopped a push, naming the team's protected branches. */
export function decisionReason(decision: Exclude<PushDecision, 'allow'>, protectedBranches: readonly string[]): string {
  const branches = protectedBranches.join(', ');
  return decision === 'deny'
    ? `Force-pushing, mirroring or deleting a protected branch (${branches}) is refused: it can overwrite other sessions' commits. Push your own branch, or use --force-with-lease if you truly mean it.`
    : `This push updates a protected branch (${branches}) while other sessions may be working. Push your own branch and rebase it onto the current one instead.`;
}

/** Why the guard asks about a `--force-with-lease` push to a protected branch, which no `pushToProtected` choice covers. */
export function leasedReason(protectedBranches: readonly string[]): string {
  return `This --force-with-lease push may rewrite the history of a protected branch (${protectedBranches.join(', ')}) while other sessions may be working. Push your own branch instead.`;
}

/** Why the guard asks about a command line it cannot read with confidence, naming the team's protected branches. */
export function doubtReason(doubt: string, protectedBranches: readonly string[]): string {
  return `The guard cannot tell whether this command pushes to a protected branch (${protectedBranches.join(', ')}): ${doubt}. Write the push out plainly, a branch named and no command built at run time.`;
}
