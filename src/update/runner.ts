/**
 * The programs behind the update band (T2466), run through the kit's HookRunner (no shell, a time limit, the whole
 * process tree killed past it): git for the check, and the host program's own plugin commands for the update itself, so
 * the install lands exactly as the host's own plugin command would land it.
 */
import { hookEndText, succeeded, type HookEnd, type HookRunner } from '../deploy/hooks.ts';
import { gitEnvironment } from '../core/git-run.ts';
import type { Env } from '../core/home.ts';
import type { HostProgram } from '../open/host-program.ts';
import type { HostPlugin } from '../ports/host/index.ts';
import type { UpdateGit } from './check.ts';

/** A git step of the check (a fetch of one commit is the longest, about 4 s on 11-11) is killed past this. */
export const GIT_TIMEOUT_MS = 60_000;
/** A host's marketplace update clones or pulls a whole marketplace; past this it is killed and the update failed. */
export const APPLY_TIMEOUT_MS = 180_000;

/** git through `hooks`, never asking for a login (`gitEnvironment` turns prompts off): a remote that wants one fails quietly. */
export function hookGit(hooks: HookRunner, env: Env): UpdateGit {
  return {
    async run(cwd, args) {
      const lines: string[] = [];
      const end = await hooks.run({
        argv: ['git', ...args],
        cwd,
        env: gitEnvironment(env),
        timeoutMs: GIT_TIMEOUT_MS,
        onLine: (line) => lines.push(line),
      });
      return succeeded(end) ? lines.join('\n') : undefined;
    },
  };
}

/** How an update ended: done, or the step that failed with why: what it printed, or how it ended when it was cut short. */
export type ApplyOutcome = { readonly ok: true } | { readonly ok: false; readonly step: string; readonly said: string };

/** What runs the host's program: the runner, its environment and folder, and the program found on this machine. */
export interface StepDeps {
  readonly hooks: HookRunner;
  readonly env: Env;
  readonly program: HostProgram;
  /** The program's name as a person types it, which a failed step is named by. */
  readonly name: string;
  readonly cwd: string;
}

export interface ApplyDeps extends StepDeps {
  /** The host's plugin port, which names the update's steps. */
  readonly plugin: Pick<HostPlugin, 'updateSteps'>;
}

/**
 * Updates `plugin` from `marketplace` by the steps the host's plugin port names (`updateSteps`), each run in order
 * until one fails. The tab runs the new version once it reloads its plugins.
 */
export async function applyUpdate(deps: ApplyDeps, plugin: string, marketplace: string): Promise<ApplyOutcome> {
  return runSteps(deps, deps.plugin.updateSteps(plugin, marketplace));
}

/**
 * Runs each of the host program's `steps` in order, each killed past APPLY_TIMEOUT_MS, until one fails. A person asked
 * for them and waits: below normal, a full CPU starves a plugin's clone until the limit stops it (T8512).
 */
export async function runSteps(deps: StepDeps, steps: readonly (readonly string[])[]): Promise<ApplyOutcome> {
  for (const step of steps) {
    const lines: string[] = [];
    const errorLines: string[] = [];
    const end = await deps.hooks.run({
      argv: [deps.program.command, ...deps.program.prefix, ...step],
      cwd: deps.cwd,
      env: deps.env,
      timeoutMs: APPLY_TIMEOUT_MS,
      keepsPriority: true,
      onLine: (line) => lines.push(line),
      onErrorLine: (line) => errorLines.push(line),
    });
    if (!succeeded(end)) {
      return { ok: false, step: `${deps.name} ${step.join(' ')}`, said: whyOf(end, lines, errorLines) };
    }
  }
  return { ok: true };
}

/**
 * Why a step failed: what it printed on stderr, where a host's program puts its reason, else on stdout, which may hold
 * only its progress (T8512). A step cut short had no chance to say why, so how it ended comes first.
 */
function whyOf(end: HookEnd, lines: readonly string[], errorLines: readonly string[]): string {
  const printed = errorLines.join('\n').trim() || lines.join('\n').trim();
  if (end.kind === 'exited') {
    return printed;
  }
  const cut = end.kind === 'timedOut' ? `not finished after ${APPLY_TIMEOUT_MS / 60_000} minutes, so it was stopped` : hookEndText(end);
  return printed === '' ? cut : `${cut}; it had printed: ${printed}`;
}
