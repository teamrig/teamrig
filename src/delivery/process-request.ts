import type { PrioritiesConfig } from '../config/types.ts';
import { isRecord } from '../core/guards.ts';
import { classOf } from '../register/focus.ts';
import type { Task } from '../register/fold.ts';
import { ACTIVE_STATUSES, isPriorityId, TASK_ID } from '../register/model.ts';
import type { LineFront } from './line-front.ts';

/**
 * What kind of work a queued step is: given with `queue --kind`, else read from its command (`kindOfCommand`); merge and
 * deploy name their own, and a ship tool's merge (it pushes and merges a change) says so with `--kind ship`; its run without --merge only
 * commits and checks a worktree, so it is `--kind test` (T3414).
 * A step's need is learned from the steps of its kind when its own label has no runs. A new kind goes at the end: an
 * older kit reads a ticket or ledger record of a kind it does not know as naming none.
 */
export const STEP_KINDS = ['build', 'test', 'lint', 'push', 'merge', 'deploy', 'other', 'ship'] as const;

export type StepKind = (typeof STEP_KINDS)[number];

export function isStepKind(value: unknown): value is StepKind {
  return STEP_KINDS.some((kind) => kind === value);
}

/** The kinds of step a change request's CI can repeat (`delivery.repos.<name>.ciRepeats`): its checks, never a step that moves a branch. */
export const CI_REPEAT_KINDS = ['build', 'test', 'lint'] as const satisfies readonly StepKind[];

export type CiRepeatKind = (typeof CI_REPEAT_KINDS)[number];

export function isCiRepeatKind(value: unknown): value is CiRepeatKind {
  return CI_REPEAT_KINDS.some((kind) => kind === value);
}

/**
 * Why a step that repeats a CI check runs here all the same (`--local-why`): to find the cause of a CI failure, to prove
 * something live, to see a spec fail on the old code, or on the lead's word.
 */
export const LOCAL_WHY_REASONS = ['ci-failure', 'live-proof', 'old-code', 'lead'] as const;

export type LocalWhyReason = (typeof LOCAL_WHY_REASONS)[number];

export function isLocalWhyReason(value: unknown): value is LocalWhyReason {
  return LOCAL_WHY_REASONS.some((reason) => reason === value);
}

/** A step's reason to run here a check its repository's CI repeats: which of the reasons, and the caller's own words. */
export interface LocalWhy {
  readonly reason: LocalWhyReason;
  readonly text: string;
}

/** The characters a reason's own words hold at most, as it stands in every record of its step. */
export const LOCAL_WHY_MAX_LENGTH = 200;

/** A reason as a record stores it. */
export function isLocalWhy(value: unknown): value is LocalWhy {
  if (!isRecord(value)) {
    return false;
  }
  const { reason, text } = value;
  return isLocalWhyReason(reason) && typeof text === 'string' && text !== '' && text.length <= LOCAL_WHY_MAX_LENGTH;
}

/**
 * The kinds that move a main branch, which hold their repository's ship slot (T2727): two of them beside each other
 * race to main, and the later one's rebase or merge fails after its whole run. A `push` is not one, as most push a branch.
 */
const SHIP_SLOT_KINDS: ReadonlySet<StepKind> = new Set<StepKind>(['ship', 'merge', 'deploy']);

/** Whether a step of `kind` holds the ship slot; false for a step that names no kind (an older kit's). */
export function takesShipSlot(kind: StepKind | undefined): boolean {
  return kind !== undefined && SHIP_SLOT_KINDS.has(kind);
}

/**
 * Whether a queued step of `kind` takes the whole host by default (the lock file, as `--exclusive` does): one that
 * moves a main branch (`takesShipSlot`, T7013), and a push, as a queued push runs its repository's pre-push gate,
 * which beside another heavy step timed out and was killed at its limit (T7115). `queue` lets a push share the host all
 * the same when its repository says the hook is short (`isLightPush`, T8511).
 */
export function takesWholeHost(kind: StepKind): boolean {
  return kind === 'push' || takesShipSlot(kind);
}

/**
 * Whether two ships, by the repositories they move (`LineRequest.repo`), hold the same slot (#1711): the race to main
 * is per repository, so ships of two repositories run beside each other. One that names no repository (its folder is
 * none, or an older kit queued it) shares the slot of every one, as the host's one slot did.
 */
export function sharesShipSlot(a: string | undefined, b: string | undefined): boolean {
  return a === undefined || b === undefined || a === b;
}

/** What a queued step asks for besides its label and session, recorded on its start and refusal records. */
export interface ProcessRequest {
  readonly kind: StepKind;
  /** The register task it works for: `queue --task`, else the first task id in its label (`taskOfLabel`). */
  readonly task?: string;
  /**
   * Its task's register priority when it queued (`p1` is 1, the most urgent): recorded only, as ordering the line by it
   * is admission's work (T2210).
   */
  readonly priority?: number;
}

/** A request of `kind` for `task` at the task's `priority`, each left out when unset; a priority is kept only with its task. */
export function processRequest(kind: StepKind, task: string | undefined, priority?: number): ProcessRequest {
  if (task === undefined) {
    return { kind };
  }
  return priority === undefined ? { kind, task } : { kind, task, priority };
}

/**
 * The register's task as the host lock's line reads it: its priority, its work class, its status, as a done task's
 * front or rush mark lapses, and its goals, which a rush tests.
 */
export type LineTask = Pick<Task, 'priority' | 'workClass'> & Partial<Pick<Task, 'status' | 'goals'>>;

/** What the line reads of the team's focus: the class a task with none counts as, and each class's planned share of the week. */
export type RequestFocus = Pick<PrioritiesConfig, 'defaultClass' | 'allocation'>;

/**
 * What a step in the host lock's line asks, as its ticket says, so admission can order the line by it (T2210): its
 * request, the work class its task counts as, and that class's planned percent of the week.
 */
export interface LineRequest extends ProcessRequest {
  /** Its task's class (`classOf`), else the team's `priorities.defaultClass`: a step with no task, or one the register lacks, counts as team tooling. */
  readonly class: string;
  /** `priorities.allocation` for its class when it queued; 0 for a class the allocation gives no share. */
  readonly classPct: number;
  /**
   * When its team's lead put its task at the front of the line (`teamrig pipeline front`, T4082), an ISO time: a fronted
   * step goes ahead of every other, p0 too. Left out for every other step, and once its task is done or dropped.
   */
  readonly frontAt?: string;
  /**
   * The repository a step that holds the ship slot moves (#1711), as its shared git folder's `pathKey`, so the worktrees
   * of one repository name the same one in any spelling (cli/ship-role-check.ts `shipSlotRepoOf`). Left out when that is
   * in doubt, and by an older kit.
   */
  readonly repo?: string;
  /**
   * The rush its task serves (T2839): until the rush's end, admission puts the step after fronted and right-now steps,
   * ahead of every class's turn. The ticket carries the end, so every kit on the host orders the line the same way
   * without reading the team's bursts. Left out for a step of other work, outside a rush, and once its task is done.
   */
  readonly rush?: RushMark;
}

/** A rush as a ticket names it: its goal, and when it ends, epoch ms. */
export interface RushMark {
  readonly goal: string;
  readonly endsAt: number;
}

/** The team's rush in force as a step's request is read, and whether a task serves its goal. */
export interface LineRush {
  readonly mark: RushMark;
  serves(task: LineTask): boolean;
}

/** What may put a step ahead of its class's turn: its lead's front (T4082), and its team's rush (T2839). */
export interface LineMarks {
  readonly front?: LineFront | undefined;
  readonly rush?: LineRush | undefined;
}

/** Whether a task the register lacks (undefined) or names counts for a front or a rush: only while it is still active. */
function markCounts(task: LineTask): boolean {
  return task.status === undefined || ACTIVE_STATUSES.includes(task.status);
}

/**
 * `request` in the line: the class of its register `task` (the default class without one) and that class's share; the
 * time its task was put at the front when `marks.front` names that task, and the rush's mark when the task serves the
 * goal of `marks.rush`, each only while the task is still active.
 */
export function lineRequest(request: ProcessRequest, task: LineTask | undefined, focus: RequestFocus, marks: LineMarks = {}): LineRequest {
  const workClass = task === undefined ? focus.defaultClass : classOf(task, focus);
  const line: LineRequest = { ...request, class: workClass, classPct: focus.allocation[workClass] ?? 0 };
  if (task === undefined || !markCounts(task)) {
    return line;
  }
  const { front, rush } = marks;
  const fronted = front !== undefined && request.task === front.task ? { frontAt: front.at } : {};
  const rushed = rush !== undefined && rush.serves(task) ? { rush: rush.mark } : {};
  return { ...line, ...fronted, ...rushed };
}

/**
 * `request` in the line, its priority and class read from the register task it names by `taskOf`, with one read: a
 * request that names none asks the register nothing, and one whose task the register lacks (another team's, or a
 * typo) keeps no priority, counts as the default class and is never fronted nor marked for a rush.
 */
export async function lineRequestOf(request: ProcessRequest, taskOf: (id: string) => Promise<LineTask | undefined>, focus: RequestFocus, marks: LineMarks = {}): Promise<LineRequest> {
  const task = request.task === undefined ? undefined : await taskOf(request.task);
  return lineRequest(processRequest(request.kind, request.task, task?.priority), task, focus, marks);
}

function isRushMark(value: unknown): value is RushMark {
  return isRecord(value) && typeof value['goal'] === 'string' && typeof value['endsAt'] === 'number' && Number.isFinite(value['endsAt']);
}

/**
 * Where a waiting step reads its line request again (T4082): its task's priority and class as the register has them
 * now, and its front, so a task raised, or put at the front, while its step waits moves that step in the line.
 */
export interface RequestSource {
  current(request: ProcessRequest): Promise<LineRequest>;
}

/** A line request as a ticket or share stores it; a field another kit adds is ignored. */
export function isLineRequest(value: unknown): value is LineRequest {
  if (!isRecord(value)) {
    return false;
  }
  const { kind, task, priority, class: workClass, classPct, frontAt, repo, rush } = value;
  return (
    isStepKind(kind) &&
    (task === undefined || typeof task === 'string') &&
    (priority === undefined || isPriorityId(priority)) &&
    typeof workClass === 'string' &&
    typeof classPct === 'number' &&
    Number.isFinite(classPct) &&
    classPct >= 0 &&
    (frontAt === undefined || (typeof frontAt === 'string' && !Number.isNaN(Date.parse(frontAt)))) &&
    (repo === undefined || (typeof repo === 'string' && repo !== '')) &&
    (rush === undefined || isRushMark(rush))
  );
}

/** A command word's program: its last path part in lower case, without a launcher's or a script's extension. */
function programOf(word: string): string {
  const last = word.split(/[\\/]/).pop() ?? word;
  return last.toLowerCase().replace(/\.(cmd|exe|bat|ps1|js|mjs|cjs|ts|mts)$/, '');
}

const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** Programs whose run is one kind of work wherever they appear in a command (`npx eslint`, `node .../tsc.js`). */
const PROGRAM_KINDS: ReadonlyMap<string, StepKind> = new Map([
  ...['vitest', 'jest', 'mocha', 'ava', 'playwright', 'pytest'].map((program): [string, StepKind] => [program, 'test']),
  ...['eslint', 'biome', 'prettier', 'stylelint', 'lint-staged'].map((program): [string, StepKind] => [program, 'lint']),
  ...['tsc', 'webpack', 'esbuild', 'rollup', 'tsup'].map((program): [string, StepKind] => [program, 'build']),
]);

/** A package script's kind by its name's first part: `test:unit` tests, `lint` lints, `build` and `typecheck` build. */
function scriptKindOf(script: string): StepKind | undefined {
  const name = script.toLowerCase().split(':')[0] ?? '';
  if (name === 'test' || name === 't') {
    return 'test';
  }
  if (name === 'lint') {
    return 'lint';
  }
  return name === 'build' || name === 'typecheck' || name === 'tsc' ? 'build' : undefined;
}

/** Package runner flags whose next word is their value, not the script: `npm --prefix app test`, `pnpm -C app build`. */
const VALUED_FLAGS: ReadonlySet<string> = new Set(['--prefix', '-C', '--dir', '--cwd', '--filter', '-F', '--workspace']);

/**
 * The script a package runner runs (`npm test`, `npm --prefix app run lint`, `pnpm build`): the word after `run`, else
 * its first word that is neither a flag nor a flag's value; undefined when it names none.
 */
function packageScriptOf(words: readonly string[], runner: number): string | undefined {
  const rest = words.slice(runner + 1);
  const run = rest.findIndex((word) => word === 'run' || word === 'run-script');
  return run >= 0 ? rest[run + 1] : rest.find((word, index) => !word.startsWith('-') && !VALUED_FLAGS.has(rest[index - 1] ?? ''));
}

/** The kind of the script a package runner runs; undefined for a script whose name shows none. */
function packageScriptKindOf(words: readonly string[], runner: number): StepKind | undefined {
  const script = packageScriptOf(words, runner);
  return script === undefined ? undefined : scriptKindOf(script);
}

/** The package scripts a command runs, by name, one for each package runner among its words. */
export function scriptsOfCommand(words: readonly string[]): string[] {
  return words.flatMap((word, index) => {
    const script = PACKAGE_RUNNERS.has(programOf(word)) ? packageScriptOf(words, index) : undefined;
    return script === undefined ? [] : [script];
  });
}

/**
 * The kind of work a command does, read from its words: a `git ... push` pushes; `node --test`, a test runner or a
 * package's test script tests; a linter or a lint script lints; tsc, a bundler, or a build or typecheck script builds.
 * Anything else (a check that does all three, a script of the team's own) is `other`.
 */
export function kindOfCommand(words: readonly string[]): StepKind {
  const programs = words.map(programOf);
  const git = programs.indexOf('git');
  if (git >= 0 && programs.slice(git + 1).includes('push')) {
    return 'push';
  }
  if (words.includes('--test')) {
    return 'test';
  }
  for (const [index, program] of programs.entries()) {
    const kind = PACKAGE_RUNNERS.has(program) ? packageScriptKindOf(words, index) : PROGRAM_KINDS.get(program);
    if (kind !== undefined) {
      return kind;
    }
  }
  return 'other';
}

/** The first register task id a step's label names (`teamrig T2192 tests`); undefined when it names none. */
export function taskOfLabel(what: string): string | undefined {
  return what.split(/[^A-Za-z0-9]+/).find((word) => TASK_ID.test(word));
}
