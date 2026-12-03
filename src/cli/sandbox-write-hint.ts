import { restrictionOf } from '../config/launch.ts';
import type { LaunchSandbox } from '../config/types.ts';
import { errorCode } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import { resolveTeam } from '../core/team.ts';
import { isHookCommand } from './args.ts';
import { hostIdOf } from './host.ts';
import { envSession } from './commands/hook-input.ts';
import { openKit, rosterOf, teamFolders } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/** The codes a refused write ends with, which a sandbox's refusal shares with a Windows file hold (src/core/retry.ts). */
const REFUSED_WRITE_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES']);

/** The sandboxes whose shell writes nothing outside the workspace, so the team folder is refused unless granted. */
const WRITE_RESTRICTING: ReadonlySet<LaunchSandbox> = new Set(['read-only', 'workspace-write']);

/** What the failed run named: its command and the session it ran as (`--session`). */
export interface FailedRun {
  readonly command: string | undefined;
  readonly session: string | undefined;
}

/**
 * The clause a failed command's line gains when its write was refused and the session it ran as is declared under a
 * sandbox that refuses writes outside the workspace (`open.restriction`, T6012), or undefined otherwise (T6110). The
 * retry of EPERM and EACCES stays, as a granted session can still meet a real Windows hold; only the line, once the
 * retry gave up, says which one it most likely was and how to grant the folder. A hook gets none: its own reply
 * speaks to the host, not the model. `runtime` is the run's, in the host it chose. It never throws: a team or config it cannot read gives no clause.
 */
export async function sandboxWriteHint(runtime: CliRuntime, error: unknown, run: FailedRun): Promise<string | undefined> {
  const code = errorCode(error);
  if (code === undefined || !REFUSED_WRITE_CODES.has(code) || run.command === undefined || isHookCommand(run.command)) {
    return undefined;
  }
  const named = run.session ?? envSession(runtime);
  if (named === undefined) {
    return undefined;
  }
  try {
    const found = await resolveTeam(runtime.files, runtime.env, teamFolders(runtime, [runtime.cwd]));
    if (found.kind !== 'team') {
      return undefined;
    }
    const kit = await openKit(runtime, found.team);
    if (kit.load.status !== 'loaded') {
      return undefined;
    }
    const lookup = (await rosterOf(runtime, kit, kit.load.config)).lookup(named);
    if (!lookup.ok) {
      return undefined;
    }
    const { sandbox } = restrictionOf(kit.load.config, lookup.id);
    if (sandbox === undefined || !WRITE_RESTRICTING.has(sandbox)) {
      return undefined;
    }
    return `${lookup.id} runs under the ${sandbox} sandbox open.restriction sets, which refuses a write outside the workspace: run ${KIT_NAME} setup hooks --host ${hostIdOf(runtime)} so the host grants the team folder, then start a new session`;
  } catch {
    return undefined;
  }
}
