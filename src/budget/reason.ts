import type { ProgramRun } from '../package-guard/programs.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import type { ToolUse } from './line.ts';
import { shellRunsOf } from './run-work.ts';
import { HANDOVER_PATH, isCoordinationTool, teamrigWordsOf, touchesHandover } from './use-class.ts';

/**
 * Why a call was made, as T4411's design (section 3a) names the reasons: the Usage tab's "where usage goes, and why".
 * Each is read from what a call runs, never from text it only quotes. A call with no signal of its own takes the
 * reason of the call before it in its turn, so a diff read between two approvals stays a review. What only the
 * register, the GitHub sync or the queue ledger knows comes through a `ReasonContext`; without one those reasons
 * are never found, and their calls count under the reason their own signals give.
 */

/** The reasons, strongest first: a call with several signals takes the first one here. */
export const REASONS = [
  'review:lead-approval',
  'review:security',
  'review:outside-pr',
  'review:own-pr',
  'review:ci',
  'review:external-tool',
  'review:re-review',
  'rerun',
  'wait',
  'wake',
  'refresh',
  'coordination',
  'work',
] as const;
export type Reason = (typeof REASONS)[number];

/** Who opened a pull request, as the GitHub sync records it. */
export type PrAuthor = 'team' | 'outside' | 'bot';

/** A `teamrig queue` or `teamrig merge` step, as the queue ledger names it. */
export interface StepRun {
  readonly what: string | undefined;
  readonly task: string | undefined;
}

/** What the reasons need from outside the transcript. */
export interface ReasonContext {
  /** Who opened pull request `pr`; undefined when unknown. */
  prAuthor(pr: number): PrAuthor | undefined;
  /** Whether `task`'s history has an approval dropped for a new head since its last approval. */
  approvalDropped(task: string): boolean;
  /** Whether the ledger holds this step ended refused, stopped, killed or failed in the last 24 hours. */
  failedBefore(step: StepRun): boolean;
  /** Whether `task` is waiting. */
  waiting(task: string): boolean;
}

/** No register, sync or ledger: the reasons that need one are never found. */
export const NO_REASON_CONTEXT: ReasonContext = {
  prAuthor: () => undefined,
  approvalDropped: () => false,
  failedBefore: () => false,
  waiting: () => false,
};

/** What started a turn: a prompt, the team's own push (`turn-origin.ts`), a compaction's summary, or nothing before a transcript's first prompt. */
export type TurnOpening = 'prompt' | 'pushed' | 'continuation' | 'none';

export type ReasonTool = Pick<ToolUse, 'name' | 'command' | 'path' | 'skill'>;

/** One turn as the reasons read it: each call's tools in order, and the tasks the turn names. */
export interface ReasonTurn {
  readonly opening: TurnOpening;
  readonly calls: readonly (readonly ReasonTool[])[];
  readonly tasks: readonly string[];
}

const REVIEWS: ReadonlySet<Reason> = new Set(REASONS.filter((reason) => reason.startsWith('review:')));
/** A reason the calls after it keep, whatever they run, until another signal. */
const HELD: ReadonlySet<Reason> = new Set([...REVIEWS, 'rerun']);
/** A turn's opening reason, which lasts up to its first call that does work. */
const OPENING: ReadonlySet<Reason> = new Set(['wake', 'refresh']);

const SECURITY_SKILL = /^(?:security-|teamrig:security$)/;
const OUTSIDE_PR_SKILLS: ReadonlySet<string> = new Set(['dev-github-intake', 'teamrig:intake']);
const HANDOVER_TOOLS: ReadonlySet<string> = new Set(['Read', 'Edit', 'Write']);
/** The `teamrig exec` verbs of the security reviewer's verdict. */
const SECURITY_VERDICTS: ReadonlySet<string> = new Set(['approve', 'refuse', 'escalate']);
const PR_REVIEW_VERBS: ReadonlySet<string> = new Set(['view', 'diff', 'review', 'checkout']);
const RUN_REVIEW_VERBS: ReadonlySet<string> = new Set(['view', 'rerun', 'watch']);
const PR_URL = /\/pull\/(\d+)(?:\D|$)/;
const PR_NUMBER = /^#?(\d+)$/;
/** The teamrig commands that only read status. */
const STATUS_SUBCOMMANDS: ReadonlySet<string> = new Set(['list', 'show', 'inbox', 'verify']);
/** `teamrig queue` and its old name, whose steps the ledger records. */
const QUEUE_SUBCOMMANDS: ReadonlySet<string> = new Set(['queue', 'heavy']);
const STATUS_GIT: ReadonlySet<string> = new Set(['log', 'status']);
const STATUS_PROGRAMS: ReadonlySet<string> = new Set(['tail', 'echo', 'date']);

function textsOf(words: readonly ShellWord[]): readonly string[] {
  return words.map((word) => word.text);
}

/** The number of the pull request a `gh pr <verb>` names, as a number or a link; undefined for the branch's own. */
function prNumberOf(words: readonly string[]): number | undefined {
  for (const word of words) {
    const found = PR_URL.exec(word) ?? PR_NUMBER.exec(word);
    if (found?.[1] !== undefined) {
      return Number(found[1]);
    }
  }
  return undefined;
}

/**
 * A pull request's review by its author. One whose author is unknown, or the branch's own (`gh pr view` with no
 * number), is the team's: sessions read their own pull requests through the ship flow, and take outside ones in
 * through the intake skills, which mark them.
 */
function prReviewOf(pr: number | undefined, context: ReasonContext): Reason {
  const author = pr === undefined ? undefined : context.prAuthor(pr);
  return author === 'outside' ? 'review:outside-pr' : author === 'bot' ? 'review:external-tool' : 'review:own-pr';
}

/** What a `gh` command line reviews: its words after `gh`, a guarded `teamrig gh --` one's too. */
function ghReasonOf(words: readonly string[], context: ReasonContext): Reason | undefined {
  const at = words.findIndex((word) => word === 'pr' || word === 'run');
  const verb = at < 0 ? undefined : words[at + 1];
  if (verb === undefined) {
    return undefined;
  }
  if (words[at] === 'run') {
    return RUN_REVIEW_VERBS.has(verb) ? 'review:ci' : undefined;
  }
  return PR_REVIEW_VERBS.has(verb) ? prReviewOf(prNumberOf(words.slice(at + 2)), context) : undefined;
}

/** The value of option `name` (`--what x` or `--what=x`). */
function optionOf(words: readonly string[], name: string): string | undefined {
  for (const [index, word] of words.entries()) {
    if (word === name) {
      return words[index + 1];
    }
    if (word.startsWith(`${name}=`)) {
      return word.slice(name.length + 1);
    }
  }
  return undefined;
}

function teamrigReasonOf(words: readonly string[], context: ReasonContext): Reason | undefined {
  const [command, verb] = words;
  switch (command) {
    case 'approve':
      return 'review:lead-approval';
    case 'exec':
      return verb !== undefined && SECURITY_VERDICTS.has(verb) ? 'review:security' : undefined;
    case 'ci':
      return verb === 'rerun' ? 'review:ci' : undefined;
    case 'gh':
      return ghReasonOf(words.slice(1), context);
    case 'refresh':
      return 'refresh';
    case 'merge':
      return rerunOf(words, context);
    default:
      return undefined;
  }
}

/** A step the ledger holds as failed, run again: its `--what` and `--task` name it. */
function rerunOf(words: readonly string[], context: ReasonContext): Reason | undefined {
  return context.failedBefore({ what: optionOf(words, '--what'), task: optionOf(words, '--task') }) ? 'rerun' : undefined;
}

/** A queued step's rerun: the parser starts the step's command as the run, and keeps the queue's own words on it. */
function queuedRerunOf(run: ProgramRun, context: ReasonContext): Reason | undefined {
  const words = run.runnerArgs === undefined ? [] : textsOf(run.runnerArgs);
  return words[0] !== undefined && QUEUE_SUBCOMMANDS.has(words[0]) ? rerunOf(words, context) : undefined;
}

function runReasonOf(run: ProgramRun, context: ReasonContext): Reason | undefined {
  const rerun = queuedRerunOf(run, context);
  if (rerun !== undefined) {
    return rerun;
  }
  const teamrigWords = teamrigWordsOf(run);
  if (teamrigWords !== undefined) {
    return teamrigReasonOf(textsOf(teamrigWords), context);
  }
  if (run.name === 'gh') {
    return ghReasonOf(textsOf(run.args), context);
  }
  return touchesHandover(run) ? 'refresh' : undefined;
}

function toolReasonsOf(tool: ReasonTool, context: ReasonContext): readonly Reason[] {
  if (tool.name === 'Skill') {
    const skill = tool.skill ?? '';
    return skill === 'teamrig:approvals' ? ['review:lead-approval'] : SECURITY_SKILL.test(skill) ? ['review:security'] : OUTSIDE_PR_SKILLS.has(skill) ? ['review:outside-pr'] : [];
  }
  if (HANDOVER_TOOLS.has(tool.name)) {
    return tool.path !== undefined && HANDOVER_PATH.test(tool.path) ? ['refresh'] : [];
  }
  return shellRunsOf(tool).flatMap((run) => {
    const reason = runReasonOf(run, context);
    return reason === undefined ? [] : [reason];
  });
}

function strongest(reasons: readonly Reason[]): Reason | undefined {
  return reasons.reduce<Reason | undefined>((best, reason) => (best === undefined || REASONS.indexOf(reason) < REASONS.indexOf(best) ? reason : best), undefined);
}

/** The reason a call's own tools give, the strongest of them; undefined for a call with no signal. */
export function signalOf(tools: readonly ReasonTool[], context: ReasonContext): Reason | undefined {
  return strongest(tools.flatMap((tool) => toolReasonsOf(tool, context)));
}

/** Whether one program only reads status: the register, the inbox, git's log or status, a log's tail. */
function readsStatus(run: ProgramRun): boolean {
  const teamrigWords = teamrigWordsOf(run);
  if (teamrigWords !== undefined) {
    return STATUS_SUBCOMMANDS.has(teamrigWords[0]?.text ?? '');
  }
  if (run.name === 'git') {
    return run.args.some((arg) => STATUS_GIT.has(arg.text));
  }
  return run.piped || STATUS_PROGRAMS.has(run.name);
}

function onlyReadsStatus(tool: ReasonTool): boolean {
  const runs = shellRunsOf(tool);
  return runs.length > 0 && runs.every(readsStatus);
}

/** A turn that only reads status on a task that waits: a session checking on its wait. */
function isWait(turn: ReasonTurn, context: ReasonContext): boolean {
  const tools = turn.calls.flat();
  return tools.length > 0 && tools.every(onlyReadsStatus) && turn.tasks.some((task) => context.waiting(task));
}

/** Each call's reason before the turn-wide ones (wait, re-review): its own signal, else what the turn holds. */
function callReasonsOf(turn: ReasonTurn, context: ReasonContext): readonly Reason[] {
  let held: Reason | undefined = turn.opening === 'pushed' ? 'wake' : turn.opening === 'continuation' ? 'refresh' : undefined;
  // A call before any prompt answers nothing, so none of it is coordination, as the rollup's classes have it.
  const coordination: Reason = turn.opening === 'none' ? 'work' : 'coordination';
  return turn.calls.map((tools) => {
    const signal = signalOf(tools, context);
    if (signal !== undefined) {
      held = signal;
    } else if (tools.length === 0) {
      held ??= coordination;
    } else if (held === undefined || !HELD.has(held)) {
      // A status read (git log, a log's tail) checks on what woke the turn, so it keeps the opening as coordination does.
      const opening = held !== undefined && OPENING.has(held) ? held : undefined;
      const keepsOpening = opening !== undefined && tools.every((tool) => isCoordinationTool(tool) || onlyReadsStatus(tool));
      held = keepsOpening ? opening : tools.every(isCoordinationTool) ? coordination : 'work';
    }
    return held;
  });
}

/** Each call's reason in `turn`, in order. */
export function reasonsOf(turn: ReasonTurn, context: ReasonContext): readonly Reason[] {
  if (isWait(turn, context)) {
    return turn.calls.map(() => 'wait');
  }
  const reReview = turn.tasks.some((task) => context.approvalDropped(task));
  return callReasonsOf(turn, context).map((reason) => (reReview && REVIEWS.has(reason) ? 'review:re-review' : reason));
}
