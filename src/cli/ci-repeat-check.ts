import type { KitConfig } from '../config/types.ts';
import { ENV, type Env } from '../core/home.ts';
import { SecretScanner } from '../core/secrets.ts';
import { ciRepeatIn, parseLocalWhy, type CiRepeat } from '../delivery/ci-repeats.ts';
import { deliveryPlaces, teamPlace } from '../delivery/places.ts';
import { LOCAL_WHY_MAX_LENGTH, LOCAL_WHY_REASONS, type LocalWhy, type ProcessRequest } from '../delivery/process-request.ts';
import { recordRefusalAlways } from '../delivery/recorded-step.ts';
import { startedByGit } from '../delivery/starter-watch.ts';
import { WaitLog } from '../delivery/wait-log.ts';
import { UsageError, type ParsedArgs } from './args.ts';
import type { Kit } from './kit.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { sameRepository } from './ship-role-check.ts';

/** `--local-why "<reason>: <text>"`: why a step runs here a check its repository's CI repeats. */
export const LOCAL_WHY_FLAG = 'local-why';

/**
 * `args` with the reason of `$TEAMRIG_LOCAL_WHY` as its `--local-why`, where the line gives none: `teamrig test` hands
 * its reason to the queue so, as its command is one shell line that would read the text's `%` and quotes. A detached
 * run takes none: it inherits its dispatcher's variables, which hold the reason of whichever step started that one.
 */
export function withLocalWhy(args: ParsedArgs, env: Env): ParsedArgs {
  const text = env[ENV.localWhy];
  if (text === undefined || args.flags.has(LOCAL_WHY_FLAG) || args.flags.has('detached-run')) {
    return args;
  }
  return { ...args, flags: new Map([...args.flags, [LOCAL_WHY_FLAG, text]]) };
}

/** `env` less `$TEAMRIG_LOCAL_WHY`, for a step's processes: the reason is that step's own, not one of what it starts. */
export function withoutLocalWhy(env: Env): Env {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== ENV.localWhy));
}

/** `--local-why`, read; undefined when not given. The usage error never prints the text, which no secret scan has read yet. */
export function localWhyOf(args: ParsedArgs): LocalWhy | undefined {
  const text = args.flags.get(LOCAL_WHY_FLAG);
  if (text === undefined) {
    return undefined;
  }
  const why = parseLocalWhy(text);
  if (why === undefined) {
    throw new UsageError(`--${LOCAL_WHY_FLAG} is "<reason>: <text>", the reason one of ${LOCAL_WHY_REASONS.join(', ')} and the text one line of 1 to ${LOCAL_WHY_MAX_LENGTH} characters`);
  }
  return why;
}

/** Refuses a reason that looks like it holds a secret, before anything writes or prints it. */
export function refuseSecretWhy(config: KitConfig, why: LocalWhy | undefined): void {
  const refusal = why === undefined ? undefined : new SecretScanner(config.register.secretPatterns).refusal(`--${LOCAL_WHY_FLAG}`, why.text);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
}

/** A step about to queue, as the check reads it. */
export interface CheckedStep {
  readonly session: string;
  readonly what: string;
  readonly words: readonly string[];
  /** The folder its command runs in (`stepFolderOf`), which tells its repository. */
  readonly folder: string;
  readonly request: ProcessRequest;
}

/** What of a configured repository's CI a step repeats. */
interface RepeatedCheck {
  /** The repository's name in `delivery.repos`. */
  readonly repo: string;
  readonly repeat: CiRepeat;
}

/**
 * The CI check `step` repeats, of the repository its folder is in; undefined when it repeats none, or git cannot tell
 * the repository. Git is read only for a repository whose `ciRepeats` the step matches, so a team without the key pays nothing.
 */
function repeatedCheckOf(runtime: Pick<CliRuntime, 'mergeGit'>, kit: Kit, config: KitConfig, step: CheckedStep): RepeatedCheck | undefined {
  for (const [name, repo] of Object.entries(config.delivery.repos)) {
    const repeat = repo.ciRepeats === undefined ? undefined : ciRepeatIn(repo.ciRepeats, step.request.kind, step.words);
    if (repeat !== undefined && sameRepository(runtime.mergeGit, step.folder, teamPlace(kit.paths, repo.mainCheckout))) {
      return { repo: name, repeat };
    }
  }
  return undefined;
}

/** Whether a git command started this process, as a hook's checks: looked up once, the watch closed at once. */
async function gitStartedThis(runtime: Pick<CliRuntime, 'starters'>): Promise<boolean> {
  const watching = await runtime.starters.watch();
  try {
    return startedByGit(watching.starters);
  } finally {
    watching.close();
  }
}

function refusalText(what: string, { repo, repeat }: RepeatedCheck): string {
  const check = repeat.by === 'kind' ? `is a ${repeat.name} step` : `runs the package script ${repeat.name}`;
  return (
    `${what} ${check}, which CI runs on the change request of ${repo} (delivery.repos.${repo}.ciRepeats): ` +
    `push and read its checks, or say why it must run here: --${LOCAL_WHY_FLAG} "<${LOCAL_WHY_REASONS.join('|')}>: <text>"`
  );
}

/**
 * Refuses a step that runs here a check its repository's CI runs again (`delivery.repos.<name>.ciRepeats`, T8429),
 * before it joins the line, and records the refusal. A step with a reason goes on, its reason a claim kept in its
 * records that nothing reads as an approval; so does a git hook's, as a refusal there would block the commit or push.
 */
export async function refuseCiRepeat(runtime: CliRuntime, kit: Kit, config: KitConfig, step: CheckedStep, why: LocalWhy | undefined): Promise<void> {
  if (why !== undefined) {
    return;
  }
  const repeated = repeatedCheckOf(runtime, kit, config, step);
  if (repeated === undefined || (await gitStartedThis(runtime))) {
    return;
  }
  const { session, what, request } = step;
  const { ledger } = deliveryPlaces(config.delivery, kit.paths);
  const waits = new WaitLog(runtime.clock, runtime.memory.freeMb());
  throw new RefusedError(await recordRefusalAlways(runtime, ledger, waits, { session, ...request, what, outcome: 'refused', reason: refusalText(what, repeated) }));
}
