import { join } from 'node:path';
import { DEFAULT_PASS_ENV, DEFAULT_TESTS } from '../../config/defaults.ts';
import type { KitConfig } from '../../config/types.ts';
import { withoutCredentials } from '../../core/child-env.ts';
import { errorMessage } from '../../core/guards.ts';
import { ENV, resolveKitHome, type Env } from '../../core/home.ts';
import { resolveTeam } from '../../core/team.ts';
import type { LocalWhy } from '../../delivery/process-request.ts';
import { treeHeader } from '../../delivery/run-tree.ts';
import { stepFolderOf } from '../../delivery/step-folder.ts';
import { commandHeader, LiveLog, pruneLogs, reserveLog } from '../../test-run/logs.ts';
import { cleanOutput, parseTestOutput } from '../../test-run/parse.ts';
import { labelOf, reportLines } from '../../test-run/report.ts';
import { commandLine, type ShellRequest, type ShellResult } from '../../test-run/shell.ts';
import type { ParsedArgs } from '../args.ts';
import { LOCAL_WHY_FLAG, localWhyOf, refuseCiRepeat, refuseSecretWhy, withLocalWhy, withoutLocalWhy } from '../ci-repeat-check.ts';
import { sessionRef, shellWordsOf } from '../inputs.ts';
import { openKit, rosterOf, teamFolders, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode, type SelfLocation } from '../runtime.ts';
import { hiddenVariablesOf } from '../secret-env.ts';
import { STEP_RUNNING } from './queue.ts';

/** The team whose host queue a run goes through. */
interface QueueTeam {
  readonly kit: Kit;
  readonly config: KitConfig;
  /** The run's session, when the roster knows it. */
  readonly session?: string;
}

/** Where a run's log goes, whose it is, and how much of its failures is printed. */
interface LogPlace {
  readonly dir: string;
  /** The session the log is named after, null for none. */
  readonly session: string | null;
  readonly maxFailureChars: number;
  /** The team's `tests.idleStopSeconds`: how long the run may print nothing before it is stopped; 0 never. */
  readonly idleStopSeconds: number;
  /** The team's `delivery.passEnv`: the credential variables the command still gets; none outside a team. */
  readonly passEnv: readonly string[];
  /** The variables the team's terminal hosts keep a secret in, which the command does not get; none outside a team. */
  readonly hidden: readonly string[];
  /** The team whose host queue the run goes through: one whose config loads, which the queue reads; unset for a bare run. */
  readonly queued?: QueueTeam;
}

/** The session the run is for, as given: `--session`, else the session variable, else none. */
function givenSession(args: ParsedArgs, runtime: CliRuntime): string | null {
  const flag = args.flags.get('session');
  if (flag !== undefined) {
    return sessionRef('--session', flag);
  }
  const fromEnv = runtime.env[ENV.session]?.trim();
  return fromEnv === undefined || fromEnv === '' ? null : sessionRef(`$${ENV.session}`, fromEnv);
}

/**
 * In a team, its logs folder and config, with the session named by its id when the roster knows the
 * name; a name it does not know still names the log. Outside a team (or with a broken pointer), the
 * kit home's logs folder and the default cap, so the command works in any folder.
 */
async function logPlace(runtime: CliRuntime, session: string | null): Promise<LogPlace> {
  const team = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
  if (team.kind !== 'team') {
    return { dir: join(resolveKitHome(runtime.env, runtime.userHome), 'logs'), session, maxFailureChars: DEFAULT_TESTS.maxFailureChars, idleStopSeconds: DEFAULT_TESTS.idleStopSeconds, passEnv: DEFAULT_PASS_ENV, hidden: [] };
  }
  const kit = await openKit(runtime, team.team);
  if (kit.load.status !== 'loaded') {
    return { dir: kit.paths.logs, session, maxFailureChars: DEFAULT_TESTS.maxFailureChars, idleStopSeconds: DEFAULT_TESTS.idleStopSeconds, passEnv: DEFAULT_PASS_ENV, hidden: [] };
  }
  const { config } = kit.load;
  const found = session === null ? undefined : (await rosterOf(runtime, kit, config)).lookup(session);
  const known = found?.ok === true ? found.id : undefined;
  return { dir: kit.paths.logs, session: known ?? session, maxFailureChars: config.tests.maxFailureChars, idleStopSeconds: config.tests.idleStopSeconds, passEnv: config.delivery.passEnv, hidden: await hiddenVariablesOf(runtime, config), queued: { kit, config, ...(known === undefined ? {} : { session: known }) } };
}

/** A spec file's name, and the characters of a glob, which may match many. */
const SPEC_FILE = /\.test\.[cm]?[jt]sx?$/;
const GLOB = /[*?[]/;
const NODE = /^node(\.exe)?$/i;

/**
 * Whether the words run one spec file with node (`node --test a.test.ts`, flags allowed), a small step for the host
 * queue; a glob, a folder, a package script or a second file may run the whole suite, a heavy one.
 */
export function runsOneSpecFile(words: readonly string[]): boolean {
  const tokens = words.flatMap((word) => word.split(/\s+/)).map((token) => token.replaceAll(/["']/g, '')).filter((token) => token !== '');
  const program = tokens[0]?.split(/[\\/]/).pop() ?? '';
  return NODE.test(program) && tokens.filter((token) => SPEC_FILE.test(token)).length === 1 && !tokens.some((token) => GLOB.test(token));
}

/**
 * The words that run the test command through `teamrig queue` (T2323): in its turn for host memory and the host lock,
 * below normal priority, one spec file as a small step and anything more as a heavy one. A bare run took none of these,
 * so the whole suite ran beside the queued heavy steps, above them in priority, and the host froze. Under a queued step
 * (`teamrig queue -- teamrig test ...`) the queue runs it at once, as part of that step.
 */
export function queuedWords(self: SelfLocation, words: readonly string[], session: string | null): string[] {
  const size = runsOneSpecFile(words) ? ['--small'] : [];
  const owner = session === null ? [] : ['--session', session];
  return [self.node, self.script, 'queue', '--kind', 'test', ...size, '--what', queuedWhat(words), ...owner, '--', ...words];
}

/** The step's name in the host queue, which its start line (`running: <what>`) names too. */
function queuedWhat(words: readonly string[]): string {
  return `test: ${labelOf(words)}`;
}

/**
 * Refuses a run that repeats a check its repository's CI runs (ci-repeat-check.ts), or whose reason looks like it holds a
 * secret, before its log is made: the queue it starts would refuse it too, but as a failed run with a log. Under a
 * queued step, and for a session the roster does not know, the queue decides by itself.
 */
async function refuseUpFront(runtime: CliRuntime, team: QueueTeam, words: readonly string[], folder: string, why: LocalWhy | undefined): Promise<void> {
  const { kit, config, session } = team;
  refuseSecretWhy(config, why);
  if (session !== undefined && (runtime.env[ENV.hostLock] ?? '').trim() === '') {
    await refuseCiRepeat(runtime, kit, config, { session, what: queuedWhat(words), words, folder, request: { kind: 'test' } }, why);
  }
}

/** The run's environment: no credential the team holds back, and the reason of `args` for the queue alone, which a bare run has no use for. */
function runEnv(runtime: CliRuntime, place: LogPlace, args: ParsedArgs): Env {
  const env = withoutLocalWhy(withoutCredentials(runtime.env, place.passEnv, place.hidden));
  const why = args.flags.get(LOCAL_WHY_FLAG);
  return place.queued === undefined || why === undefined ? env : { ...env, [ENV.localWhy]: why };
}

/** Runs the command; when it cannot start, the log (holding the command line) says why before the error goes on. */
async function runLogged(runtime: CliRuntime, request: ShellRequest, log: string, live: LiveLog): Promise<ShellResult> {
  try {
    return await runtime.shell.run({ ...request, onOutput: (chunk) => live.write(chunk) });
  } catch (error) {
    await runtime.files.append(log, `could not start: ${errorMessage(error)}\n`);
    throw error;
  }
}

/**
 * `teamrig test -- <command ...>`: runs a test command in the shell (in a team through the host queue, `queuedWords`), writes all it printed to a
 * numbered log (the session's newest 20 are kept) and prints one PASS or FAIL line, then each failing
 * test within `tests.maxFailureChars`, so a long test run costs the model a few lines. A run that prints
 * nothing for `tests.idleStopSeconds` (a queued one from its step's start) is stopped with every process it started
 * and fails (#1532). In a team, a run its repository's CI repeats needs `--local-why` (`refuseUpFront`). Exit 0 when
 * the command passed, 1 otherwise, 2 refused.
 */
export async function test(given: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const args = withLocalWhy(given, runtime.env);
  const why = localWhyOf(args);
  const words = shellWordsOf(args, runtime.platform);
  const place = await logPlace(runtime, givenSession(args, runtime));
  const command = commandLine(words, runtime.platform);
  const folder = stepFolderOf(words, runtime.cwd, runtime.platform);
  if (place.queued !== undefined) {
    await refuseUpFront(runtime, place.queued, words, folder, why);
  }
  const header = treeHeader(folder, runtime.trees.ranIn(folder)) + commandHeader(command);
  const log = await reserveLog(runtime.files, place.dir, place.session, header);
  const run = place.queued !== undefined ? commandLine(queuedWords(runtime.self, words, place.session), runtime.platform) : command;
  const started = runtime.clock.now();
  const live = new LiveLog(runtime.files, log);
  // A queued run is timed from its step's start line: its wait for its turn in the queue prints nothing for long spells.
  // Only the line's start is matched: the label reaches the queue through a shell line, which may print it otherwise
  // (cmd.exe expands %NAME% even inside double quotes), and before its step starts the queue prints nothing of the step's.
  const idleFrom = place.queued !== undefined ? { idleFrom: STEP_RUNNING } : {};
  const result = await runLogged(runtime, { command: run, cwd: runtime.cwd, env: runEnv(runtime, place, args), idleMs: place.idleStopSeconds * 1000, ...idleFrom }, log, live);
  const tookMs = runtime.clock.now() - started;
  const output = cleanOutput(result.output);
  await live.end(result.end, result.heldOpen === true);
  await pruneLogs(runtime.files, place.dir, place.session);
  const lines = reportLines({ label: labelOf(words), end: result.end, tookMs, log, output, parsed: parseTestOutput(output), maxFailureChars: place.maxFailureChars });
  for (const line of lines) {
    runtime.out.stdout(line);
  }
  return result.end.kind === 'exited' && result.end.code === 0 ? EXIT.ok : EXIT.failed;
}
