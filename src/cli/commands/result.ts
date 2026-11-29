import { isCallId, resultsFolder, WriterResults } from '../../hooks/writer-results.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf } from '../kit.ts';
import { RefusedError, type CliRuntime, type ProcessExit } from '../runtime.ts';
import { tabSessionOf } from './tab-session.ts';

/**
 * `result <id>`: what a `teamrig` call the sandbox writer ran outside the sandbox printed, and its exit code (T6012,
 * security verdict T6013 C6). The writer stores each run under the host's tool-call id and rewrites the model's call
 * to this one, so the model reads the run as if its own call had printed it. A result is read only from the caller's
 * own folder, so one session never reads another's; a missing, expired or foreign result is refused. A tab bound to a
 * session reads only that session's results, whatever `--session` names, as `result` is no write the T3082 gate checks.
 */
export async function result(args: ParsedArgs, runtime: CliRuntime): Promise<ProcessExit> {
  const id = onePositional(args, 'id');
  if (!isCallId(id)) {
    throw new UsageError(`"${id}" is not a tool-call id: letters, digits, _ and - only`);
  }
  const kit = await openTeamKit(runtime);
  const roster = await rosterOf(runtime, kit, requireConfig(kit, runtime, 'read'));
  const session = (await tabSessionOf(args, runtime, kit, roster, 'reads only its own results')) ?? sessionIdOf(roster, callerOf(args.flags, runtime.env));
  const stored = await new WriterResults(runtime.files, runtime.clock, resultsFolder(kit.paths.state, session)).read(id);
  if (stored === undefined) {
    throw new RefusedError(`no result ${id} for ${session}: it never ran, ran for another session, or is past its 24 hours`);
  }
  for (const line of stored.stdout) {
    runtime.out.stdout(line);
  }
  for (const line of stored.stderr) {
    runtime.out.stderr(line);
  }
  return stored.code;
}
