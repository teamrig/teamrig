import { isRecord } from "../core/guards.js";
import { classOf } from "../register/focus.js";
import { ACTIVE_STATUSES, isPriorityId, TASK_ID } from "../register/model.js";
/**
 * What kind of work a queued step is: given with `queue --kind`, else read from its command (`kindOfCommand`); merge and
 * deploy name their own, and a ship tool's merge (it pushes and merges a change) says so with `--kind ship`; its run without --merge only
 * commits and checks a worktree, so it is `--kind test` (T3414).
 * A step's need is learned from the steps of its kind when its own label has no runs. A new kind goes at the end: an
 * older kit reads a ticket or ledger record of a kind it does not know as naming none.
 */
export const STEP_KINDS = ['build', 'test', 'lint', 'push', 'merge', 'deploy', 'other', 'ship'];
export function isStepKind(value) {
    return STEP_KINDS.some((kind) => kind === value);
}
/** The kinds of step a change request's CI can repeat (`delivery.repos.<name>.ciRepeats`): its checks, never a step that moves a branch. */
export const CI_REPEAT_KINDS = ['build', 'test', 'lint'];
export function isCiRepeatKind(value) {
    return CI_REPEAT_KINDS.some((kind) => kind === value);
}
/**
 * Why a step that repeats a CI check runs here all the same (`--local-why`): to find the cause of a CI failure, to prove
 * something live, to see a spec fail on the old code, or on the lead's word.
 */
export const LOCAL_WHY_REASONS = ['ci-failure', 'live-proof', 'old-code', 'lead'];
export function isLocalWhyReason(value) {
    return LOCAL_WHY_REASONS.some((reason) => reason === value);
}
/** The characters a reason's own words hold at most, as it stands in every record of its step. */
export const LOCAL_WHY_MAX_LENGTH = 200;
/** A reason as a record stores it. */
export function isLocalWhy(value) {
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
const SHIP_SLOT_KINDS = new Set(['ship', 'merge', 'deploy']);
/** Whether a step of `kind` holds the ship slot; false for a step that names no kind (an older kit's). */
export function takesShipSlot(kind) {
    return kind !== undefined && SHIP_SLOT_KINDS.has(kind);
}
/**
 * Whether a queued step of `kind` takes the whole host by default (the lock file, as `--exclusive` does): one that
 * moves a main branch (`takesShipSlot`, T7013), and a push, as a queued push runs its repository's pre-push gate,
 * which beside another heavy step timed out and was killed at its limit (T7115).
 */
export function takesWholeHost(kind) {
    return kind === 'push' || takesShipSlot(kind);
}
/**
 * Whether two ships, by the repositories they move (`LineRequest.repo`), hold the same slot (#1711): the race to main
 * is per repository, so ships of two repositories run beside each other. One that names no repository (its folder is
 * none, or an older kit queued it) shares the slot of every one, as the host's one slot did.
 */
export function sharesShipSlot(a, b) {
    return a === undefined || b === undefined || a === b;
}
/** A request of `kind` for `task` at the task's `priority`, each left out when unset; a priority is kept only with its task. */
export function processRequest(kind, task, priority) {
    if (task === undefined) {
        return { kind };
    }
    return priority === undefined ? { kind, task } : { kind, task, priority };
}
/** Whether a task the register lacks (undefined) or names counts for a front or a rush: only while it is still active. */
function markCounts(task) {
    return task.status === undefined || ACTIVE_STATUSES.includes(task.status);
}
/**
 * `request` in the line: the class of its register `task` (the default class without one) and that class's share; the
 * time its task was put at the front when `marks.front` names that task, and the rush's mark when the task serves the
 * goal of `marks.rush`, each only while the task is still active.
 */
export function lineRequest(request, task, focus, marks = {}) {
    const workClass = task === undefined ? focus.defaultClass : classOf(task, focus);
    const line = { ...request, class: workClass, classPct: focus.allocation[workClass] ?? 0 };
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
export async function lineRequestOf(request, taskOf, focus, marks = {}) {
    const task = request.task === undefined ? undefined : await taskOf(request.task);
    return lineRequest(processRequest(request.kind, request.task, task?.priority), task, focus, marks);
}
function isRushMark(value) {
    return isRecord(value) && typeof value['goal'] === 'string' && typeof value['endsAt'] === 'number' && Number.isFinite(value['endsAt']);
}
/** A line request as a ticket or share stores it; a field another kit adds is ignored. */
export function isLineRequest(value) {
    if (!isRecord(value)) {
        return false;
    }
    const { kind, task, priority, class: workClass, classPct, frontAt, repo, rush } = value;
    return (isStepKind(kind) &&
        (task === undefined || typeof task === 'string') &&
        (priority === undefined || isPriorityId(priority)) &&
        typeof workClass === 'string' &&
        typeof classPct === 'number' &&
        Number.isFinite(classPct) &&
        classPct >= 0 &&
        (frontAt === undefined || (typeof frontAt === 'string' && !Number.isNaN(Date.parse(frontAt)))) &&
        (repo === undefined || (typeof repo === 'string' && repo !== '')) &&
        (rush === undefined || isRushMark(rush)));
}
/** A command word's program: its last path part in lower case, without a launcher's or a script's extension. */
function programOf(word) {
    const last = word.split(/[\\/]/).pop() ?? word;
    return last.toLowerCase().replace(/\.(cmd|exe|bat|ps1|js|mjs|cjs|ts|mts)$/, '');
}
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Programs whose run is one kind of work wherever they appear in a command (`npx eslint`, `node .../tsc.js`). */
const PROGRAM_KINDS = new Map([
    ...['vitest', 'jest', 'mocha', 'ava', 'playwright', 'pytest'].map((program) => [program, 'test']),
    ...['eslint', 'biome', 'prettier', 'stylelint', 'lint-staged'].map((program) => [program, 'lint']),
    ...['tsc', 'webpack', 'esbuild', 'rollup', 'tsup'].map((program) => [program, 'build']),
]);
/** A package script's kind by its name's first part: `test:unit` tests, `lint` lints, `build` and `typecheck` build. */
function scriptKindOf(script) {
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
const VALUED_FLAGS = new Set(['--prefix', '-C', '--dir', '--cwd', '--filter', '-F', '--workspace']);
/**
 * The script a package runner runs (`npm test`, `npm --prefix app run lint`, `pnpm build`): the word after `run`, else
 * its first word that is neither a flag nor a flag's value; undefined when it names none.
 */
function packageScriptOf(words, runner) {
    const rest = words.slice(runner + 1);
    const run = rest.findIndex((word) => word === 'run' || word === 'run-script');
    return run >= 0 ? rest[run + 1] : rest.find((word, index) => !word.startsWith('-') && !VALUED_FLAGS.has(rest[index - 1] ?? ''));
}
/** The kind of the script a package runner runs; undefined for a script whose name shows none. */
function packageScriptKindOf(words, runner) {
    const script = packageScriptOf(words, runner);
    return script === undefined ? undefined : scriptKindOf(script);
}
/** The package scripts a command runs, by name, one for each package runner among its words. */
export function scriptsOfCommand(words) {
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
export function kindOfCommand(words) {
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
export function taskOfLabel(what) {
    return what.split(/[^A-Za-z0-9]+/).find((word) => TASK_ID.test(word));
}
