import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { DEFAULT_HOST } from '../../composition/adapters.ts';
import { modesText, type HostModes } from '../../open/host-modes.ts';
import type { StartKind } from '../../ports/host/index.ts';
import { SessionRecordStore, type SessionRecord } from '../../sessions/record.ts';
import { hostIdOf, hostNameOf, hostStartModesOf, recordHostNameOf } from '../host.ts';
import type { Kit } from '../kit.ts';
import { isLiveRunOwn, liveRunHostNameOf, liveRunOf, type LiveRun } from '../live-run.ts';
import type { CliRuntime } from '../runtime.ts';
import { hookSession } from '../session-process.ts';

/** What recording a session's start has to say; both undefined when it recorded it, or kept it silently. */
export interface StartRecordNotes {
  /** For the user: why the start's Claude Code process could not be recorded. */
  readonly failure: string | undefined;
  /** For the user and the session: this Claude Code is a second one of a session that runs in another, so it stops. */
  readonly duplicate: string | undefined;
  /** For the user: the tab was opened with modes its host session does not run in, as a resume keeps the ones it began with. */
  readonly modes?: string | undefined;
}

const RECORDED: StartRecordNotes = { failure: undefined, duplicate: undefined };

/** The note for a host session that runs in `modes` (undefined: unknown) while this start's environment set `unapplied`. */
function unappliedModesText(id: string, host: string, modes: HostModes | undefined, unapplied: HostModes): string {
  const runs = modes === undefined ? `${KIT_NAME} cannot tell which modes it runs in, as no record holds its first start` : `it runs with ${modesText(modes)}, as it began`;
  return (
    `Session ${id} resumed a ${host} session that keeps the modes it began with, so ${modesText(unapplied)} from this start's environment does not apply: ${runs}. ` +
    `To run in them, start a fresh one: ${KIT_NAME} open ${id} --fresh.`
  );
}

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
  kind: StartKind | undefined,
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
      return { failure: undefined, duplicate: (await isLiveRunOwn(runtime, live, sessionPid)) ? undefined : duplicateText(id, sessionPid, live, { live: liveRunHostNameOf(runtime, live), own: hostNameOf(runtime) }) };
    }
    if (look.kind === 'unknown') {
      // Overwriting it could take the record off a tab that still runs, and its wakes and closes with it (T4041).
      return {
        failure: `${KIT_NAME} kept session ${id}'s record on ${recordHostNameOf(runtime, look.record)} process ${look.pid}: ${look.why}, so it cannot tell whether that one still runs; the next start records again.`,
        duplicate: undefined,
      };
    }
    const host = hostIdOf(runtime);
    const store = new SessionRecordStore(runtime.files, kit.paths);
    const prior = await store.read(id);
    const kept = prior?.hostSession === hostSession ? prior.modes : undefined;
    const { modes, unapplied } = hostStartModesOf(runtime, kind, kept);
    const record: SessionRecord = {
      claudePid: sessionPid,
      hostSession,
      at: new Date(runtime.clock.now()).toISOString(),
      ...(transcript === undefined ? {} : { transcript }),
      // The default host is left out, so a record reads the same to a teamrig that keeps no host.
      ...(host === DEFAULT_HOST ? {} : { host }),
      // A resume of this host session sets them again (T6048); kept from its first start (T6500); none on a host that declares none.
      ...(modes === undefined ? {} : { modes }),
    };
    await store.write(id, record);
    return unapplied === undefined ? RECORDED : { ...RECORDED, modes: unappliedModesText(id, hostNameOf(runtime), modes, unapplied) };
  } catch (error) {
    return { failure: `${KIT_NAME} could not record the ${hostNameOf(runtime)} process of session ${id} (${errorMessage(error)}).`, duplicate: undefined };
  }
}

/**
 * Records session `id`'s conversation at a prompt when its record names another one or is missing (T8030): under load
 * the start hook of a /clear can be cut, which left the record on the conversation before it, so the idle pass measured
 * and reopened that old one. A record already on this conversation costs the prompt one read. The rest is
 * `recordSessionStart`'s: a headless run, a fork and a second tab leave the live tab's record alone. Silent, as its notes
 * would come with every prompt; the next prompt tries again. The start's kind is unknown here, so it reads as an own start.
 */
export async function recordPromptSession(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, ids: readonly string[], id: string, hostSession: string, transcript: string | undefined): Promise<void> {
  const recorded = await new SessionRecordStore(runtime.files, kit.paths).read(id).catch(() => undefined);
  if (recorded?.hostSession !== hostSession) {
    await recordSessionStart(runtime, kit, ids, id, hostSession, transcript, undefined);
  }
}

/** The line that stops process `sessionPid` of the `hosts.own` host, a second one of session `id`, which runs in `live`, a process of `hosts.live`. */
function duplicateText(id: string, sessionPid: number, live: LiveRun, hosts: { live: string; own: string }): string {
  return (
    `STOP: session ${id} already runs in ${hosts.live} process ${live.pid}, so this ${hosts.own} (process ${sessionPid}) is a second one, ` +
    `which would work beside it on the same tasks; ${KIT_NAME} kept the session's record on the first. Do no work here: tell the user to use that tab and close this one.`
  );
}
