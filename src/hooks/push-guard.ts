import { DEFAULT_COMMIT_GUARD, DEFAULT_COMMITS, DEFAULT_PUSH_GUARD } from '../config/defaults.ts';
import type { ConfigLoad } from '../config/load.ts';
import type { CommitsConfig, PushToProtected, SkipHooks } from '../config/types.ts';
import type { HookEvent, HookReply } from '../ports/host/index.ts';
import { describeLargeCommits, largeCommits, type CommitLog, type CommitStat, type LargeCommit } from '../push-guard/commit-size.ts';
import { credentialExposures, reachesRemote, type CredentialExposure } from '../push-guard/credential-exposures.ts';
import { helperChainProblems, type HelperChain, type HelperProblem } from '../push-guard/helper-chain.ts';
import { hookSkips, type HookSkip } from '../push-guard/hook-skips.ts';
import { findGitInvocations, type GitInvocation } from '../push-guard/invocations.ts';
import {
  decisionReason,
  doubtReason,
  finderContextOf,
  judgePushes,
  leasedReason,
  type GuardContext,
  type ProtectedUpdate,
  type PushDecision,
  type PushVerdict,
  type RepoState,
} from '../push-guard/push.ts';
import { heldBack, type HoldBack } from './permission.ts';

export interface PushGuardEnv {
  /** The folder to judge from when the payload names none. */
  readonly cwd: string;
  readonly home: string;
  /** `CDPATH` in the hook's environment, which the call's shell inherits too; undefined when it has none. */
  readonly cdPath: string | undefined;
  readonly repo: RepoState;
  readonly protectedBranches: readonly string[];
  /** What a normal push to a protected branch gets: a question, or a note while it goes through. */
  readonly pushToProtected: PushToProtected;
  /** The small-commits rule; its gate decides whether an asked or allowed push lists or refuses large commits. */
  readonly commits: CommitsConfig;
  readonly commitLog: CommitLog;
  /** The credential helpers git in a folder would run, read before a command that reaches a remote (T5110). */
  readonly helpers: HelperChain;
  /** What a git command run without the repository's hooks gets. */
  readonly skipHooks: SkipHooks;
  /** Whether a push the guard would ask about raises the prompt or is refused with what to do instead. */
  /** Under `pushToProtected: lead` or `gated`, what lets this session's normal push to a protected branch through; read only for such a push. */
  readonly clearance: () => Promise<PushClearance>;
}

/** The choices under which a normal push to a protected branch goes through only when cleared (`PushClearance`). */
export type ClearedChoice = Extract<PushToProtected, 'lead' | 'gated'>;

/**
 * What lets a normal push to a protected branch through under `pushToProtected: lead` or `gated` (T684): the lead's own
 * push on a root team, since the owner gave the lead the push approvals, or a waiting task of the session's that a leader
 * above it (`by`: the lead or a sub-lead, T781; for a child team's lead, the parent team's lead as `<team>/<id>`, T1140)
 * approved on the register (`teamrig approve`). `none` says why neither holds and whose approval to ask: the session's
 * direct leader.
 */
export type PushClearance =
  | { readonly kind: 'lead'; readonly lead: string }
  | { readonly kind: 'approved'; readonly by: string; readonly task: string }
  | { readonly kind: 'none'; readonly approver: string; readonly why: string };

/**
 * The branches to guard. A missing or unreadable config keeps the defaults, so a broken
 * config never switches the guard off; a loaded one has already replaced each bad field
 * with its default.
 */
export function protectedBranchesOf(load: ConfigLoad | undefined): readonly string[] {
  return load?.status === 'loaded' ? load.config.pushGuard.protectedBranches : DEFAULT_PUSH_GUARD.protectedBranches;
}

/** What a normal push to a protected branch gets, with the same fallback as the protected branches: a broken config asks. */
export function pushToProtectedOf(load: ConfigLoad | undefined): PushToProtected {
  return load?.status === 'loaded' ? load.config.pushGuard.pushToProtected : DEFAULT_PUSH_GUARD.pushToProtected;
}

/** The small-commits rule, with the same fallback as the protected branches. */
export function commitsOf(load: ConfigLoad | undefined): CommitsConfig {
  return load?.status === 'loaded' ? load.config.commits : DEFAULT_COMMITS;
}

/** What a git command run without the repository's hooks gets, with the same fallback: a broken config refuses it. */
export function skipHooksOf(load: ConfigLoad | undefined): SkipHooks {
  return load?.status === 'loaded' ? load.config.commitGuard.skipHooks : DEFAULT_COMMIT_GUARD.skipHooks;
}

/** Each skip among `skips` as `git <command> (<what>)`, once. */
function namedSkips(skips: readonly HookSkip[]): string {
  return [...new Set(skips.map((skip) => `git ${skip.subcommand} (${skip.by})`))].join(', ');
}

/**
 * Why the guard stops a line that runs git without the repository's hooks, naming each skip as written, then each
 * word only known when it runs that may turn them off, with how to write the line so the guard can read it.
 */
export function skipHooksReason(skips: readonly HookSkip[]): string {
  const written = skips.filter((skip) => !skip.doubt);
  const doubts = skips.filter((skip) => skip.doubt);
  const said = written.length === 0 ? [] : [`this runs git without the repository's hooks: ${namedSkips(written)}.`];
  const doubted =
    doubts.length === 0
      ? []
      : [
          // The guard's prefix ends in a colon: the first sentence after it starts in lower case.
          `${said.length === 0 ? 'a' : 'A'} word only known when it runs may turn the repository's hooks off: ` +
            `${namedSkips(doubts)}. Write that word out, give an option's value in double quotes in bash ` +
            '(-m "$msg"), or put a path or a branch after --.',
        ];
  return (
    `teamrig commit guard: ${[...said, ...doubted].join(' ')} The hooks are the repository's own checks: let them run ` +
    'and fix what they report; if a hook itself is broken, tell the lead. [commitGuard.skipHooks]'
  );
}

/**
 * How the guard holds back a line with hook skips: as `skipHooks` says when one is written out; a line whose only
 * skips are doubts is held back as a question, as the push guard holds a push it cannot read.
 */
export function skipHooksHold(skipHooks: Exclude<SkipHooks, 'allow'>, skips: readonly HookSkip[]): HoldBack {
  return skips.some((skip) => !skip.doubt) ? skipHooks : 'ask';
}

/**
 * Why the guard refuses a line that changes how git connects or whom it hands credentials (T5110), naming each
 * setting as written. It has no switch: these settings stay as the user's own git config sets them.
 */
export function credentialExposureReason(exposures: readonly CredentialExposure[]): string {
  const named = [...new Set(exposures.map((exposure) => `git ${exposure.subcommand} (${exposure.by})`))].join(', ');
  return (
    `teamrig push guard: this changes how git connects to a remote or which helpers get its credentials: ${named}. ` +
    "TLS checks, proxies, trusted certificates, wire tracing and credential helpers stay as the user's own git config " +
    'sets them; run the command without that setting. If a remote truly needs a change there, the human makes it ' +
    'outside the session.'
  );
}

/**
 * Why the guard refuses a git command that reaches a remote from a repository whose config leaves a credential helper
 * beside teamrig's own for the same URL (T5110), before or after it, with the step that clears it: git hands every
 * helper of its list the key teamrig's helper chose. `teamrig worktree add` wires teamrig's helper again after the section is gone.
 */
export function helperChainReason(dir: string, problems: readonly HelperProblem[]): string {
  const named = [...new Set(problems.map((problem) => problem.by))].join(', ');
  const urls = [...new Set(problems.map((problem) => problem.url))];
  const removals = urls.map((url) => `\`git -C ${dir} config --local --remove-section credential.${url}\``).join(', ');
  return (
    `teamrig push guard: git in ${dir} lists a credential helper beside teamrig's own for the same remote: ${named}. ` +
    `git would hand that helper the key teamrig's helper gives. Remove that helper from the config that sets it, ` +
    `or start over with ${removals} and wire teamrig's helper again with \`teamrig worktree add\`.`
  );
}

/** Why the guard asks before a git command that reaches a remote from a folder whose helper list git did not give. */
export function helperChainDoubt(dir: string, why: string): string {
  return `teamrig push guard: cannot read which credential helpers git in ${dir} would run (${why}), so it cannot tell whether one beside teamrig's own would get its key.`;
}

/**
 * What the guard makes of a line before it is worded as a reply: a stop, which `heldBack` words with what it hinges on
 * for the security reviewer's triage line (T7454), or a note for the human.
 */
type GuardOutcome =
  | { readonly kind: 'stop'; readonly decision: HoldBack; readonly reason: string; readonly reached?: readonly string[] }
  | { readonly kind: 'note'; readonly notice: string };

type GuardStop = Extract<GuardOutcome, { readonly kind: 'stop' }>;

function stop(decision: HoldBack, reason: string, reached?: readonly string[]): GuardStop {
  return reached === undefined ? { kind: 'stop', decision, reason } : { kind: 'stop', decision, reason, reached };
}

function replyOf(outcome: GuardOutcome | undefined): HookReply | undefined {
  if (outcome === undefined) {
    return undefined;
  }
  return outcome.kind === 'stop' ? heldBack(outcome.decision, outcome.reason, outcome.reached) : { notice: outcome.notice };
}

/** Why the guard asks before a git command that reaches a remote from a folder only known when the line runs (T5110). */
export const UNKNOWN_FOLDER_DOUBT =
  'teamrig push guard: a git command here reaches a remote from a folder only known when the line runs, so the guard cannot read which credential ' +
  "helpers git would run there, nor whether one beside teamrig's own would get its key. Name the folder in the line, or run the command from it.";

/**
 * The guard's stop for the credential helpers the line's remote commands would run (T5110): a refusal when a folder's
 * config leaves one beside teamrig's own for the same URL (`helperChainProblems`), a question when git did not list
 * them or the folder is only known when the line runs (a config planted there would go unread), none otherwise. A
 * clone runs in a new repository, whose helpers its own config does not list yet; each folder is read once, and a
 * refusal for one folder wins over a question about another.
 */
function helperChainStop(invocations: readonly GitInvocation[], helpers: HelperChain): GuardStop | undefined {
  const dirs = new Set<string>();
  let doubt: GuardStop | undefined;
  for (const invocation of invocations) {
    if (invocation.subcommand === 'clone' || !reachesRemote(invocation.subcommand)) {
      continue;
    }
    if (invocation.dir === undefined) {
      doubt ??= stop('ask', UNKNOWN_FOLDER_DOUBT);
    } else {
      dirs.add(invocation.dir);
    }
  }
  for (const dir of dirs) {
    const read = helpers.entries(dir);
    if (!read.ok) {
      doubt ??= stop('ask', helperChainDoubt(dir, read.reason));
      continue;
    }
    const problems = helperChainProblems(read.value);
    if (problems.length > 0) {
      return stop('deny', helperChainReason(dir, problems));
    }
  }
  return doubt;
}

/** The large commits the updates would send, each once. A range git cannot list or gave no answer for adds none, so a broken or slow log never blocks a push. */
function largeCommitsIn(updates: readonly ProtectedUpdate[], env: PushGuardEnv): LargeCommit[] {
  if (env.commits.gate === 'off') {
    return [];
  }
  const commits = new Map<string, CommitStat>();
  for (const update of updates) {
    const read = env.commitLog.between(update.dir, update.base, update.source);
    for (const commit of read.kind === 'listed' ? read.commits : []) {
      commits.set(commit.sha, commit);
    }
  }
  return largeCommits([...commits.values()], env.commits);
}

/** The note shown when `pushToProtected: allow` lets a normal push to a protected branch through. */
export function allowedPushNote(protectedBranches: readonly string[]): string {
  return `teamrig did not ask about this push to a protected branch (${protectedBranches.join(', ')}): pushGuard.pushToProtected is allow.`;
}

/** The note shown when `pushToProtected: lead` or `gated` lets a normal push to a protected branch through. */
export function clearedPushNote(clearance: Exclude<PushClearance, { readonly kind: 'none' }>, protectedBranches: readonly string[], choice: ClearedChoice): string {
  const why =
    clearance.kind === 'lead'
      ? `the lead (${clearance.lead}) pushes unasked`
      : `${clearance.by} approved ${clearance.task}; set its next status once pushed, as the approval covers this push only`;
  return `teamrig let this push to a protected branch (${protectedBranches.join(', ')}) through: ${why} [pushGuard.pushToProtected: ${choice}].`;
}

/**
 * Why `pushToProtected: lead` or `gated` refuses a normal push to a protected branch, never asking the human: under
 * `lead`, how to ask the lead for it; under `gated`, that `teamrig merge` merges the branch instead (T858).
 */
export function unclearedPushReason(clearance: Extract<PushClearance, { readonly kind: 'none' }>, protectedBranches: readonly string[], choice: ClearedChoice): string {
  const refused = `This push to a protected branch (${protectedBranches.join(', ')}) needs a lead's approval, not the human's: ${clearance.why}. `;
  return choice === 'gated'
    ? `${refused}Merge the branch with \`teamrig merge\` instead: a change that holds the self-merge gates merges with no approval, ` +
        "and one that misses a gate is held for a leader's, saying how to ask. [pushGuard.pushToProtected: gated]"
    : `${refused}Ask on the register: \`teamrig set <task> --status waiting --waits approval:${clearance.approver} --note "<branch, what it lands, its tests>"\`, ` +
        `take your next task, and push once ${clearance.approver} approves it (\`teamrig approve\`). [pushGuard.pushToProtected]`;
}

/**
 * What a held-back push hinges on, for the security reviewer's triage line: the words or folder the verdict names,
 * else each remote branch its protected pushes update (`origin/main`), once.
 */
function reachedOf(verdict: PushVerdict): readonly string[] {
  return verdict.reached ?? [...new Set(verdict.updates.map((update) => update.base))];
}

/** Under `pushToProtected: lead` or `gated`: the note when the push is cleared, else a refusal, whatever `hookAsks` says. */
function clearedPushOutcome(clearance: PushClearance, listing: string, env: PushGuardEnv, choice: ClearedChoice, reached: readonly string[]): GuardOutcome {
  return clearance.kind === 'none'
    ? stop('deny', `${unclearedPushReason(clearance, env.protectedBranches, choice)}${listing}`, reached)
    : { kind: 'note', notice: `${clearedPushNote(clearance, env.protectedBranches, choice)}${listing}` };
}

/**
 * Why the guard stops the line. Only the question about a normal push names the switch: a leased push and a line the
 * guard cannot read still ask under every choice, since either may rewrite or delete the branch.
 */
function stopReason(verdict: PushVerdict, decision: Exclude<PushDecision, 'allow'>, protectedBranches: readonly string[]): string {
  if (verdict.doubt !== undefined) {
    return doubtReason(verdict.doubt, protectedBranches);
  }
  return verdict.protectedPush === 'leased' ? leasedReason(protectedBranches) : decisionReason(decision, protectedBranches);
}

/**
 * How strict a verdict is, in the order `judgePushes` weighs one line: a refusal, then a leased push's question, then
 * any other question, then a push to a protected branch let through (under `lead` and `gated`, only once cleared).
 */
function strictness(verdict: PushVerdict): number {
  switch (verdict.decision) {
    case 'deny':
      return 4;
    case 'ask':
      return verdict.protectedPush === 'leased' ? 3 : 2;
    case 'allow':
      return verdict.protectedPush === undefined ? 0 : 1;
  }
}

/**
 * The strictest of the readings' verdicts (a shell call with a command has at least one), the command as written on a tie.
 * Each reading is judged alone, never their git commands joined: the judge follows each line's checkouts in order, so
 * another reading's checkout would move the branch a push is read against.
 */
function strictestVerdict(verdicts: readonly PushVerdict[]): PushVerdict {
  return verdicts.reduce((kept, verdict) => (strictness(verdict) > strictness(kept) ? verdict : kept));
}

/**
 * The guard's reply to one shell call about to run: a refusal when the
 * command pushes to a protected branch, else none, so the normal permission flow decides.
 * Under `pushToProtected: allow` a normal push to a protected branch gets a note for the human
 * instead of a question, and the normal permission flow still decides; under `lead` and `gated` it gets that note only
 * when cleared (`PushClearance`), else a refusal saying what to do instead. Under the commits gate, an
 * asked or allowed push also lists the large commits it sends (`warn`) or is refused for them
 * (`refuse`). A command the guard cannot read with confidence is asked about, with a reason that
 * says what it could not read. A line that changes how git connects or whom it hands credentials (see
 * `credentialExposures`) is refused before anything else, then one whose folder lists a credential helper after
 * teamrig's (`helperChainStop`); a folder whose helpers git did not list, or one only known when the line runs, is
 * asked about unless the line is refused anyway, joining a question about its push (`withHelperDoubt`). A line that runs git without the repository's hooks (see `hookSkips`) is refused or
 * asked about first, as `skipHooks` says; a refused push stays refused under `ask`. Under `hookAsks: refuse`
 * every such question is a refusal instead, its reason saying what to do (see `heldBack`). A line is judged in
 * each reading its shell may run (the call's `readings`), keeping the strictest verdict and every hook skip.
 */
export async function pushGuardReply(event: HookEvent, env: PushGuardEnv): Promise<HookReply | undefined> {
  const { call } = event;
  if (call?.kind !== 'shell' || call.command === undefined) {
    return undefined;
  }
  const context: GuardContext = {
    cwd: event.cwd ?? env.cwd,
    home: env.home,
    dialect: call.dialect,
    protectedBranches: env.protectedBranches,
    pushToProtected: env.pushToProtected,
    repo: env.repo,
    cdPath: env.cdPath,
  };
  const readings = call.readings.map((text) => {
    const found = findGitInvocations(text, finderContextOf(context));
    return { found, verdict: judgePushes(found, context) };
  });
  const verdict = strictestVerdict(readings.map((reading) => reading.verdict));
  const invocations = readings.flatMap(({ found }) => found.invocations);
  const exposures = credentialExposures(invocations);
  if (exposures.length > 0) {
    return heldBack('deny', credentialExposureReason(exposures));
  }
  const chain = helperChainStop(invocations, env.helpers);
  if (chain?.decision === 'deny') {
    return replyOf(chain);
  }
  return replyOf(withHelperDoubt(chain, await pushOutcome(verdict, invocations, env)));
}

/**
 * The line's outcome once a question about its credential helpers (T5110) meets what its pushes earn: a refusal the
 * line earns anyway keeps its own reason (a push to a protected branch from a folder a clone on the same line makes,
 * which git cannot read yet); a question about the push is asked as one with the doubt, the push's reason first, so
 * neither is lost (a push from a folder only known when the line runs earns both); a note gives way to the doubt.
 */
function withHelperDoubt(doubt: GuardStop | undefined, outcome: GuardOutcome | undefined): GuardOutcome | undefined {
  if (doubt === undefined) {
    return outcome;
  }
  if (outcome?.kind !== 'stop') {
    return doubt;
  }
  return outcome.decision === 'deny' ? outcome : stop('ask', `${outcome.reason} ${doubt.reason}`, outcome.reached);
}

/**
 * What the guard makes of the line's pushes and hook skips: a hook skip's stop first (a refused push stays refused
 * under `ask`), then none for a line that touches no protected branch, a refusal for the large commits under the
 * commits gate's `refuse`, the note or refusal `pushToProtected` gives a normal push, else the verdict's own stop.
 */
async function pushOutcome(verdict: PushVerdict, invocations: readonly GitInvocation[], env: PushGuardEnv): Promise<GuardOutcome | undefined> {
  if (env.skipHooks !== 'allow') {
    // A push the guard already holds back names its own doubt about the line, which says more than a hooks doubt.
    const skips = hookSkips(invocations).filter((skip) => !skip.doubt || verdict.decision === 'allow');
    if (skips.length > 0 && (env.skipHooks === 'deny' || verdict.decision !== 'deny')) {
      return stop(skipHooksHold(env.skipHooks, skips), skipHooksReason(skips), [...new Set(skips.map((skip) => skip.by))]);
    }
  }
  if (verdict.decision === 'allow' && verdict.protectedPush === undefined) {
    return undefined;
  }
  const large = verdict.decision === 'deny' ? [] : largeCommitsIn(verdict.updates, env);
  const listing = large.length === 0 ? '' : ` ${describeLargeCommits(large, env.commits)}`;
  if (large.length > 0 && env.commits.gate === 'refuse') {
    return stop('deny', `This push to a protected branch (${env.protectedBranches.join(', ')}) is refused: ${describeLargeCommits(large, env.commits)}`, reachedOf(verdict));
  }
  if (verdict.decision === 'allow') {
    const choice = env.pushToProtected;
    return choice === 'lead' || choice === 'gated'
      ? clearedPushOutcome(await env.clearance(), listing, env, choice, reachedOf(verdict))
      : { kind: 'note', notice: `${allowedPushNote(env.protectedBranches)}${listing}` };
  }
  return stop(verdict.decision, `${stopReason(verdict, verdict.decision, env.protectedBranches)}${listing}`, reachedOf(verdict));
}
