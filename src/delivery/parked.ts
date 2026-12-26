import { join } from 'node:path';
import type { Env } from '../core/home.ts';
import { isTemporaryName, type Files } from '../core/files.ts';
import { isRecord, isStringArray, stringField } from '../core/guards.ts';

/** The folder of parked steps, inside the detached folder (`detachedDirOf`). */
export const PARKED_DIR = 'parked';

/** The suffix of a parked step's file. */
export const PARKED_SUFFIX = '.parked.json';

/** The parked step's format; a field added is a new format (CONTRIBUTING, Stored files). */
export const PARKED_FORMAT = 1;

/**
 * The format of a step queued after another run (`queue --after-run`, T7656): format 1 and `after`. Only such a step
 * is written in it, so a teamrig from before it still runs every other step, and leaves this one, unread, to a newer one.
 */
export const PARKED_AFTER_FORMAT = 2;

/**
 * The format of a quiet step (`queue --detach --quiet`), queued after a run or not: format 1 or 2 and `quiet`. Only such
 * a step is written in it: a dispatcher from before `--quiet` would end the step as a usage error in its log alone, so
 * it leaves the step, unread, to a newer one.
 */
export const PARKED_QUIET_FORMAT = 3;

/**
 * A step `queue --detach` parked (T4093): what the host's one dispatcher (`queue --dispatch`) needs to run it as a
 * detached run in its own process, so a step waiting for its turn holds a file, not a node process of its own.
 */
export interface ParkedStep {
  readonly v: typeof PARKED_FORMAT | typeof PARKED_AFTER_FORMAT | typeof PARKED_QUIET_FORMAT;
  /** The detached run's id (`detachedIdOf`), which names its log and run record too. */
  readonly id: string;
  /** The team whose step it is: the detached folder may be shared by every team pointing `delivery.dir` at one place. */
  readonly team: string;
  readonly session: string;
  readonly what: string;
  readonly log: string;
  /** The CLI arguments of its detached run, from `queue` on (`detachedArgsOf`). */
  readonly argv: readonly string[];
  readonly cwd: string;
  /** The parking command's allow-listed variables (`parkedEnvOf`), so no secret reaches the disk. */
  readonly env: Env;
  /** An ISO time: when it was parked. */
  readonly parkedAt: string;
  /** Format 2, and format 3 when given: the id of the run of its session it waits for (`queue --after-run`). */
  readonly after?: string;
  /** Format 3 only: its session asked for no line but one on a failure, and no wake (`--quiet`). */
  readonly quiet?: true;
}

/** The parked folder of the detached folder `detachedDir`. */
export function parkedDirOf(detachedDir: string): string {
  return join(detachedDir, PARKED_DIR);
}

/** The file of the parked step `id` in the parked folder `dir`. */
export function parkedPathOf(dir: string, id: string): string {
  return join(dir, `${id}${PARKED_SUFFIX}`);
}

export function formatParked(step: ParkedStep): string {
  return `${JSON.stringify(step)}\n`;
}

/** `value` as an environment, or undefined when one of its values is not text. */
function envOf(value: unknown): Env | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const env: Record<string, string> = {};
  for (const [name, text] of Object.entries(value)) {
    if (typeof text !== 'string') {
      return undefined;
    }
    env[name] = text;
  }
  return env;
}

/** The parked step in `text`, or undefined when it is not one. */
export function parseParked(text: string): ParkedStep | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return parkedOf(value);
}

/** `value` read as a parked step, or undefined when it is not one: for a file that holds a step inside it (claims.ts). */
export function parkedOf(value: unknown): ParkedStep | undefined {
  if (!isRecord(value) || (value['v'] !== PARKED_FORMAT && value['v'] !== PARKED_AFTER_FORMAT && value['v'] !== PARKED_QUIET_FORMAT)) {
    return undefined;
  }
  const record = value;
  const after = stringField(record, 'after');
  const quiet = value['v'] === PARKED_QUIET_FORMAT;
  if (quiet !== (value['quiet'] === true)) {
    return undefined;
  }
  // A quiet step may follow a run or none; an `after` that is no text would else start it before the run it follows ends.
  const afterFits = quiet ? value['after'] === after : (value['v'] === PARKED_AFTER_FORMAT) === (after !== undefined);
  if (!afterFits) {
    return undefined;
  }
  const [id, team, session, what, log, cwd, parkedAt] = ['id', 'team', 'session', 'what', 'log', 'cwd', 'parkedAt'].map((key) => stringField(record, key));
  const argv = record['argv'];
  const env = envOf(record['env']);
  if (id === undefined || team === undefined || session === undefined || what === undefined || log === undefined || cwd === undefined || parkedAt === undefined || !isStringArray(argv) || env === undefined) {
    return undefined;
  }
  const step: ParkedStep = { v: PARKED_FORMAT, id, team, session, what, log, argv, cwd, env, parkedAt };
  const following: ParkedStep = after === undefined ? step : { ...step, v: PARKED_AFTER_FORMAT, after };
  return quiet ? { ...following, v: PARKED_QUIET_FORMAT, quiet } : following;
}

/** Parks a step in the parked folder `dir`: written whole (write then rename), so a dispatcher never reads half of it. */
export async function park(files: Pick<Files, 'write'>, dir: string, step: ParkedStep): Promise<string> {
  const path = parkedPathOf(dir, step.id);
  await files.write(path, formatParked(step));
  return path;
}

/**
 * Whether the parked folder `dir` holds a step of any team, so a dispatcher is still needed. `skip` holds the paths a
 * dispatcher already found are no step (`claimParked`'s unreadable): they would keep it running with nothing to run.
 */
export async function hasParked(files: Pick<Files, 'list'>, dir: string, skip: ReadonlySet<string> = new Set()): Promise<boolean> {
  return (await files.list(dir)).some((name) => name.endsWith(PARKED_SUFFIX) && !isTemporaryName(name) && !skip.has(join(dir, name)));
}

/**
 * The step parked in `dir` that waits for run `id` (`queue --after-run`, T7656), or undefined when none does: the run
 * that passes tells its session that step runs next, and wakes it only when that step is quiet and so will not.
 */
export async function parkedAfter(files: Pick<Files, 'list' | 'read'>, dir: string, id: string): Promise<ParkedStep | undefined> {
  for (const name of (await files.list(dir)).sort()) {
    if (!name.endsWith(PARKED_SUFFIX) || isTemporaryName(name)) {
      continue;
    }
    const text = await files.read(join(dir, name));
    const step = text === undefined ? undefined : parseParked(text);
    if (step?.after === id) {
      return step;
    }
  }
  return undefined;
}

/** What claiming the parked folder found: the steps this call took, oldest first, the files that are no step, and how many steps wait on a run. */
export interface Claimed {
  readonly steps: readonly ParkedStep[];
  readonly unreadable: readonly string[];
  readonly held: number;
}

/**
 * Whether the run `id` a parked step waits for (`after`) is still to end: given in by the dispatcher, which knows
 * the runs it runs. A step queued after a run is left parked until this says no.
 */
export type RunPending = (id: string) => Promise<boolean>;

const NONE_PENDING: RunPending = async () => false;

/**
 * Writes the caller's claim on a step before its parked file is removed (T7748), so a step is always named by its
 * parked file, a claim or a run record; the claim's file, or undefined when none was written.
 */
export type HoldStep = (step: ParkedStep) => Promise<string | undefined>;

const NO_HOLD: HoldStep = async () => undefined;

/**
 * Takes every parked step in `dir`, oldest first: each is read, then removed, and only a step whose removal this
 * call made is taken, so of two dispatchers that both read one, only one runs it. `hold` writes the caller's claim
 * before the removal, and the claim is removed again when the removal was another's. A file that is no parked step is
 * left and named, for the caller to report, never run. A step queued after a run (`after`) is left while that run is
 * `pending`, or was taken by this call, so it starts only once that run ended.
 */
export async function claimParked(files: Pick<Files, 'list' | 'read' | 'remove'>, dir: string, pending: RunPending = NONE_PENDING, hold: HoldStep = NO_HOLD): Promise<Claimed> {
  const steps: ParkedStep[] = [];
  const unreadable: string[] = [];
  let held = 0;
  for (const name of (await files.list(dir)).sort()) {
    if (!name.endsWith(PARKED_SUFFIX) || isTemporaryName(name)) {
      continue;
    }
    const path = join(dir, name);
    const text = await files.read(path);
    if (text === undefined) {
      continue;
    }
    const step = parseParked(text);
    if (step === undefined) {
      unreadable.push(path);
      continue;
    }
    const after = step.after;
    if (after !== undefined && (steps.some(({ id }) => id === after) || (await pending(after)))) {
      held += 1;
      continue;
    }
    const claim = await hold(step);
    if (await files.remove(path)) {
      steps.push(step);
    } else if (claim !== undefined) {
      await files.remove(claim);
    }
  }
  return { steps: steps.sort((a, b) => a.parkedAt.localeCompare(b.parkedAt)), unreadable, held };
}
