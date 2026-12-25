import { join } from 'node:path';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import type { ProgramResult } from '../../core/program-runner.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { hookLauncher } from '../../kit/hook-launcher.ts';
import { kitVersionFolder } from '../../kit/kit-versions.ts';
import { kitLauncherHooksOf, type KitLauncherHooks } from '../host.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readUserSettings } from '../user-settings.ts';

/**
 * The hooks files that follow `teamrig kit use` (T7890). A host whose lines run the kit launcher (its adapter
 * sets `kitLauncher`) runs whichever version the kit home names current, but only `setup hooks` writes the lines, and a
 * version refuses a line naming a guard it does not know. So each such file that holds this kit home's lines is
 * rewritten for the version current moved to, by that version's own `setup hooks`: it writes the lines from its own
 * hooks file, in a form it takes, and its own drift check then finds them in step. A file that holds none of them is
 * left alone, and none is created. A file that cannot be rewritten never stops the move, as a move down is the way out
 * of a bad release: it is told with the command that heals it, and the run fails.
 */

/** The entry script of a kept version, below its folder. */
const VERSION_MAIN: readonly string[] = ['dist', 'cli', 'main.js'];

/** A hooks file that follows the version in use, or one that cannot be read for lines and why. */
interface FollowingHooks {
  readonly host: string;
  readonly target: string;
  readonly problem?: string;
}

/** What `kit use` moves to and how it was asked. */
export interface HooksMove {
  readonly kitHome: string;
  readonly version: string;
  /** The team `--team` named, which `setup hooks` reads the listed hosts from; else it finds the folder's own. */
  readonly team: string | undefined;
  readonly write: boolean;
}

async function followingOf(runtime: CliRuntime, kitHome: string, { port, lines }: KitLauncherHooks): Promise<FollowingHooks | undefined> {
  const { host } = port;
  const target = port.file(runtime.userHome);
  try {
    const current = await readUserSettings(runtime, target);
    if (!current.exists) return undefined;
    // What a removal would take out is what the file holds of this kit home's: another kit home's lines stay (T6321).
    const answer = lines.remove(current.json, hookLauncher(kitHome));
    if (!answer.ok) return { host, target, problem: answer.problem };
    return answer.value.counts.removed === 0 ? undefined : { host, target };
  } catch (error) {
    if (error instanceof RefusedError) return { host, target, problem: error.message };
    throw error;
  }
}

function setupHooksWords(host: string, { team, write }: HooksMove): readonly string[] {
  return ['setup', 'hooks', '--host', host, ...(team === undefined ? [] : ['--team', team]), ...(write ? [`--${WRITE_SWITCH}`] : [])];
}

function textLines(text: string): readonly string[] {
  return text.split(/\r?\n/u).filter((line) => line.trim() !== '');
}

/** Why a `setup hooks` run did not do its work: its last line, where a refusal says why, else how it ended. */
function failureOf({ end, stdout, stderr }: ProgramResult): string | undefined {
  if (end.kind === 'exited' && end.code === EXIT.ok) return undefined;
  const ended = end.kind === 'exited' ? `it exited ${end.code}` : `it was ended by ${end.signal}`;
  return textLines(stdout).at(-1) ?? textLines(stderr).at(-1) ?? ended;
}

/** Runs the moved-to version's own `setup hooks` for one host: the lines it printed, or why it did not do its work. */
async function setupHooksRun(runtime: CliRuntime, host: string, move: HooksMove): Promise<{ readonly lines: readonly string[] } | { readonly problem: string }> {
  const main = join(kitVersionFolder(move.kitHome, move.version), ...VERSION_MAIN);
  try {
    const result = await runtime.run({ program: runtime.self.node, args: [main, ...setupHooksWords(host, move)] });
    const problem = failureOf(result);
    return problem === undefined ? { lines: textLines(result.stdout) } : { problem };
  } catch (error) {
    return { problem: errorMessage(error) };
  }
}

/**
 * Rewrites each hooks file that follows the version in use for the version `move` names, or previews it without
 * `write`, printing what that version's `setup hooks` says. `log` takes a line per file written or not. Failed when a
 * write left any file as it was; a preview only tells it.
 */
export async function hooksFollowed(runtime: CliRuntime, move: HooksMove, log: (line: string) => Promise<void>): Promise<ExitCode> {
  let failed = false;
  for (const hooks of kitLauncherHooksOf(runtime)) {
    const following = await followingOf(runtime, move.kitHome, hooks);
    if (following === undefined) continue;
    const { host, target } = following;
    const ran = following.problem === undefined ? await setupHooksRun(runtime, host, move) : { problem: following.problem };
    if ('lines' in ran) {
      ran.lines.forEach((line) => runtime.out.stdout(line));
      if (move.write) await log(`${target}: hook lines of teamrig ${move.version}`);
      continue;
    }
    const heal = `${KIT_NAME} ${setupHooksWords(host, { ...move, write: true }).join(' ')}`;
    const state = move.write ? 'is not rewritten' : 'cannot be rewritten';
    runtime.out.stdout(`NOTE ${target} ${state} for teamrig ${move.version}: ${ran.problem}. Its hook lines may name a guard ${move.version} does not know, which it refuses with every call of ${host}; once that is mended, run ${heal}`);
    if (move.write) {
      failed = true;
      await log(`${target} is not rewritten: ${ran.problem}`);
    }
  }
  return failed ? EXIT.failed : EXIT.ok;
}
