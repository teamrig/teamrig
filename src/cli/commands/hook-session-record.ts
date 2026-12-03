import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { DEFAULT_HOST } from '../../composition/adapters.ts';
import { SessionRecordStore, type SessionRecord } from '../../sessions/record.ts';
import { hostIdOf, hostNameOf, recordedModesOf, recordHostNameOf } from '../host.ts';
import type { Kit } from '../kit.ts';
import { isLiveRunOwn, liveRunOf, type LiveRun } from '../live-run.ts';
import type { CliRuntime } from '../runtime.ts';
import { hookSession } from '../session-process.ts';

/** What recording a session's start has to say; both undefined when it recorded it, or kept it silently. */
export interface StartRecordNotes {
  /** For the user: why the start's Claude Code process could not be recorded. */
  readonly failure: string | undefined;
  /** For the user and the session: this Claude Code is a second one of a session that runs in another, so it stops. */
  readonly duplicate: string | undefined;
}

const RECORDED: StartRecordNotes = { failure: undefined, duplicate: undefined };

/**
 * Records where session `id`, of a team whose sessions are `ids`, started (src/sessions/record.ts): the tab's Claude
 * Code session and its transcript (undefined: the payload named none), and its host process (`hookSession`): this
 * hook's parent where the host starts its hooks itself, else the host program above the shell the host ran the
 * hook's line in, which ends with the hook. With none found it records nothing. While the session runs in another
 * Claude Code process it keeps that one's record, so wakes and closes still find the live tab: a Claude Code that one
 * started, such as a `claude -p` run inside the session, or a fork or background job of the same conversation, says
 * nothing, and any other is told to stop. While the system cannot tell whether the recorded process still runs, it
 * keeps that record too, with a note. It never throws: a failure is the note the start shows, and the next start
 * records again.
 */
export async function recordSessionStart(
  runtime: CliRuntime,
  kit: Pick<Kit, 'paths'>,
  ids: readonly string[],
  id: string,
  hostSession: string,
  transcript: string | undefined,
): Promise<StartRecordNotes> {
  try {
    const sessionPid = await hookSession(runtime);
    if (sessionPid === undefined) {
      // A shell's pid would read as a session that ended the moment this hook did.
      return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (no ${hostNameOf(runtime)} process above this hook).`, duplicate: undefined };
    }
    const look = await liveRunOf(runtime, kit.paths, ids, id, sessionPid);
    if (look.kind === 'running') {
      const live = look.run;
      // Its own tree, a fork of its conversation or the background job it handed it to is no second one.
      return { failure: undefined, duplicate: (await isLiveRunOwn(runtime, live, sessionPid)) ? undefined : duplicateText(id, sessionPid, live, { live: recordHostNameOf(runtime, live.record), own: hostNameOf(runtime) }) };
    }
    if (look.kind === 'unknown') {
      // Overwriting it could take the record off a tab that still runs, and its wakes and closes with it (T4041).
      return {
        failure: `${KIT_NAME} kept session ${id}'s record on ${recordHostNameOf(runtime, look.record)} process ${look.record.claudePid}: ${look.why}, so it cannot tell whether that one still runs; the next start records again.`,
        duplicate: undefined,
      };
    }
    const host = hostIdOf(runtime);
    const modes = recordedModesOf(runtime);
    const record: SessionRecord = {
      claudePid: sessionPid,
      hostSession,
      at: new Date(runtime.clock.now()).toISOString(),
      ...(transcript === undefined ? {} : { transcript }),
      // The default host is left out, so a record reads the same to a teamrig that keeps no host.
      ...(host === DEFAULT_HOST ? {} : { host }),
      // A resume of this host session sets them again (T6048); a host that declares none records none.
      ...(modes === undefined ? {} : { modes }),
    };
    await new SessionRecordStore(runtime.files, kit.paths).write(id, record);
    return RECORDED;
  } catch (error) {
    return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (${errorMessage(error)}).`, duplicate: undefined };
  }
}

/** The line that stops process `sessionPid` of the `hosts.own` host, a second one of session `id`, which runs in `live`, a process of `hosts.live`. */
function duplicateText(id: string, sessionPid: number, live: LiveRun, hosts: { live: string; own: string }): string {
  return (
    `STOP: session ${id} already runs in ${hosts.live} process ${live.claudePid}, so this ${hosts.own} (process ${sessionPid}) is a second one, ` +
    `which would work beside it on the same tasks; ${KIT_NAME} kept the session's record on the first. Do no work here: tell the user to use that tab and close this one.`
  );
}
