import { DEFAULT_QUEUE } from '../config/defaults.ts';
import type { ConfigLoad } from '../config/load.ts';
import type { UnqueuedSteps } from '../config/types.ts';
import { programsOf, type ProgramRun, type ProgramsContext } from '../package-guard/programs.ts';
import { queuedStepOf, type QueuedStep } from '../package-guard/queued-steps.ts';
import type { HookEvent, HookReply } from '../ports/host/index.ts';
import { absoluteDir } from '../push-guard/folder-paths.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { posixWord } from '../test-run/shell.ts';
import { refusal } from './permission.ts';

/**
 * The queue guard: a test suite or a build a Bash or PowerShell call runs outside `teamrig queue` and `teamrig test`
 * runs outside the host lock, so parallel sessions starve the host. Under `delivery.queue.unqueued: deny` the guard
 * refuses it and hands back the `teamrig queue` call that runs the same words, the way the budget counts it as a miss
 * (`missHeavyOutside`).
 */

/** A `--what` label longer than this is cut, so the ledger line stays short. */
const LABEL_MAX_LENGTH = 40;
/** The placeholder a suggested call names as its session when the guard cannot tell whose tab it is. */
export const UNKNOWN_SESSION = '<you>';

export interface QueueGuardEnv {
  /** The folder to judge from when the payload names none. */
  readonly cwd: string;
  readonly home: string;
  readonly unqueued: UnqueuedSteps;
  /** This tab's team session, read only when the guard refuses; undefined when the tab is bound to none. */
  readonly session: () => Promise<string | undefined>;
}

/** A refused run and the step it is. */
export interface UnqueuedStep {
  readonly run: ProgramRun;
  readonly step: QueuedStep;
}

/**
 * What a test or build outside the host lock gets. A missing or unreadable config takes the default, allow: this guard
 * guards the host's load, not a secret, and a broken config must not refuse every test a session runs to repair it.
 */
export function unqueuedOf(load: ConfigLoad | undefined): UnqueuedSteps {
  return load?.status === 'loaded' ? load.config.delivery.queue.unqueued : DEFAULT_QUEUE.unqueued;
}

/** A word as a POSIX shell line keeps it: a word only known when it runs stays as written, inside double quotes. */
function shellWord(word: ShellWord): string {
  return word.dynamic ? `"${word.text.replaceAll('"', '\\"')}"` : posixWord(word.text);
}

function labelOf(words: readonly string[]): string {
  const label = words.join(' ');
  return label.length <= LABEL_MAX_LENGTH ? label : `${label.slice(0, LABEL_MAX_LENGTH - 3)}...`;
}

/**
 * The `teamrig queue` call that runs the step under the host lock; a test also runs inside `teamrig test`. `session`
 * undefined names the `<you>` placeholder.
 */
export function queuedCall({ run, step }: UnqueuedStep, session: string | undefined): string {
  const who = session === undefined ? UNKNOWN_SESSION : posixWord(session);
  const words = [run.name, ...run.args.map(shellWord)].join(' ');
  const queue = `teamrig queue --session ${who} --what ${posixWord(labelOf([run.name, ...run.args.map((word) => word.text)]))} --`;
  return step === 'test' ? `${queue} teamrig test --session ${who} -- ${words}` : `${queue} ${words}`;
}

/** Why the line is refused: each step with the call that runs it, and where it runs when that is not the line's own folder. */
export function queueReason(steps: readonly UnqueuedStep[], session: string | undefined, context: ProgramsContext): string {
  const start = context.cwd === undefined ? undefined : absoluteDir(context.cwd);
  const calls = steps.map((unqueued) => {
    const { dir } = unqueued.run;
    const from = dir !== undefined && dir !== start ? ` (from ${dir})` : '';
    return `\`${queuedCall(unqueued, session)}\`${from}`;
  });
  const shell = context.dialect === 'powershell' ? ' The call is written for a POSIX shell: run it in the Bash tool.' : '';
  return (
    `teamrig queue guard: this line runs a test or a build outside the host lock, which keeps parallel sessions from ` +
    `starving the host. Run it as ${calls.join(', then ')}, in the background.${shell} A pipe or a redirect such as ` +
    '`| tail` may stay outside the teamrig queue call; a line of several commands can also go as one quoted word after --, ' +
    'which runs as written. [delivery.queue.unqueued]'
  );
}

/**
 * The steps a line's runs hold outside the host lock, each as the run the line itself starts. A package runner is no
 * step itself; the collector hands what it starts (`vitest` in `npx vitest run`) as runs of their own right after it,
 * naming it in `packageRunner`, so such a step is the runner's run: the call handed back keeps `npx` and every option
 * it was given. A runner that starts a test and a build is one test, as `teamrig test` inside the queue holds both.
 */
export function unqueuedStepsOf(runs: readonly ProgramRun[]): readonly UnqueuedStep[] {
  const steps = new Map<ProgramRun, QueuedStep>();
  let outer: ProgramRun | undefined;
  for (const run of runs) {
    const own = run.packageRunner === undefined;
    if (own) {
      outer = run;
    }
    const step = run.runner ? undefined : queuedStepOf(run);
    const at = own ? run : outer;
    if (step !== undefined && at !== undefined && steps.get(at) !== 'test') {
      steps.set(at, step);
    }
  }
  return [...steps].map(([run, step]) => ({ run, step }));
}

/**
 * The reply to a shell call about to run: a refusal, naming the `teamrig queue` call to run instead, when the line runs
 * a test suite or a build that neither `teamrig queue` nor `teamrig test` starts; else none, so the normal permission
 * flow decides. The line is judged in each text its shell may run (the call's `readings`): one that holds a step
 * refuses the call, and the first such text names the calls.
 */
export async function queueGuardReply(event: HookEvent, env: QueueGuardEnv): Promise<HookReply | undefined> {
  const { call } = event;
  if (env.unqueued === 'allow' || call?.kind !== 'shell' || call.command === undefined) {
    return undefined;
  }
  const context: ProgramsContext = { cwd: event.cwd ?? env.cwd, home: env.home, dialect: call.dialect };
  const steps = call.readings.map((text) => unqueuedStepsOf(programsOf(text, context))).find((found) => found.length > 0);
  if (steps === undefined) {
    return undefined;
  }
  return refusal(queueReason(steps, await env.session(), context));
}
