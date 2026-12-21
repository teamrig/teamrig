import type { RunningProgram, SessionIdentity, SessionPlace } from '../../../plugin-api/index.ts';
import { wordsOf } from './session-process.ts';

/** The session id a command line names with `--session`/`-s`, written with a space or `=`. */
function sessionIdOf(args: readonly string[]): string | undefined {
  for (const [index, arg] of args.entries()) {
    if (arg.startsWith('--session=')) {
      return arg.slice('--session='.length) || undefined;
    }
    if (arg.startsWith('-s=')) {
      return arg.slice('-s='.length) || undefined;
    }
    if (arg === '--session' || arg === '-s') {
      return args[index + 1];
    }
  }
  return undefined;
}

/**
 * Whether `commandLine` is an OpenCode `--fork` of session `session`: `opencode run --fork --session <id>` or
 * `opencode mini --fork --session <id>`, a new session branched from that one. A plain resume has no `--fork`.
 */
export function isForkOf(commandLine: string, session: string): boolean {
  const args = wordsOf(commandLine);
  return args.includes('--fork') && sessionIdOf(args) === session;
}

/** OpenCode has no background job host of its own; one shared server serves every session. */
export function backgroundJobSession(_lineage: readonly RunningProgram[]): string | undefined {
  return undefined;
}

/** OpenCode tells no start word or session kind in the environment, so it says nothing of a place. */
export function sessionPlaceOf(_told: Pick<SessionIdentity, 'startedAs' | 'sessionKind'>): SessionPlace | undefined {
  return undefined;
}
