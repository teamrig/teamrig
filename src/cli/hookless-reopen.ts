import type { Roster } from '../config/roster.ts';
import { KIT_NAME } from '../core/home.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import type { HostSteps, RunningProgram } from '../ports/host/index.ts';
import type { CloseRecord, SessionLogRecord } from '../sessions/log.ts';
import type { SessionRecord } from '../sessions/record.ts';

/**
 * Reopened tabs no teamrig hook started in (T1100), kept pure: a tab's SessionStart hook writes its session's record
 * (src/sessions/record.ts) at each start, so a session whose newest log record is a reopen while its record is still
 * from before its close runs in a tab that loaded no teamrig, as one that loaded its plugins while an install was
 * copied (T561). It gets no inbox, guards or tab status, and no one watches a tab the idle pass reopened. The Stop
 * hook's hookless-tab check (src/restore/hookless.ts) never sees it: a tab with no hook since its start has no
 * restore entry.
 */

/** How long a reopened tab may run before its first hook is missed: well past any tab's start, a resume's included. */
export const FIRST_HOOK_MS = 5 * MS_PER_MINUTE;

/** A session reopened over `FIRST_HOOK_MS` ago whose tab no teamrig hook started in. */
export interface HooklessReopen {
  readonly id: string;
  /** The reopen's time, epoch ms. */
  readonly at: number;
  /** The host session its tab resumed; undefined when it opened fresh. */
  readonly resumed: string | undefined;
}

/** The session's close the reopen at `index` follows: its record before it, when that is a close. */
function closeBefore(records: readonly SessionLogRecord[], index: number, id: string): CloseRecord | undefined {
  const before = records.slice(0, index).findLast((record) => record.session === id);
  return before?.kind === 'close' ? before : undefined;
}

/**
 * Session `id`'s reopen whose start no SessionStart hook recorded, at any age: its newest log record is a reopen and
 * its start record (`start`) is missing or no newer than the close before it. The close, not the reopen: no tab of
 * the session runs between the two, and the reopen is logged only after its tab opened, so a quick tab's first hook
 * can come before it. With no close found, the reopen's own time. A tab whose prompt hook finds one gives its start
 * there (T7644): under load a reopen can run no SessionStart hook while its later hooks run.
 */
export function missedStartOf(records: readonly SessionLogRecord[], start: SessionRecord | undefined, id: string): HooklessReopen | undefined {
  const index = records.findLastIndex((record) => record.session === id);
  const reopen = records[index];
  if (reopen?.kind !== 'reopen') {
    return undefined;
  }
  const since = Date.parse(closeBefore(records, index, id)?.at ?? reopen.at);
  return start === undefined || !(Date.parse(start.at) > since) ? { id, at: Date.parse(reopen.at), resumed: reopen.resumed } : undefined;
}

/**
 * The sessions of `ids` whose start was missed (`missedStartOf`, their start records in `starts`) by a reopen at least
 * `FIRST_HOOK_MS` old (one after now, the clock gone back, is not): a tab with a hook in it gave its start at its first
 * prompt, so such a tab has no teamrig hook at all.
 */
export function hooklessReopensOf(records: readonly SessionLogRecord[], starts: ReadonlyMap<string, SessionRecord | undefined>, ids: readonly string[], now: number): HooklessReopen[] {
  return ids.flatMap((id) => {
    const missed = missedStartOf(records, starts.get(id), id);
    return missed !== undefined && now - missed.at >= FIRST_HOOK_MS ? [missed] : [];
  });
}

/** Whether `commandLine` names host session `session`: as a word of its own (`--resume <id>`, `resume <id>`) or a flag's value (`--resume=<id>`). */
function namesSession(commandLine: string, session: string): boolean {
  return commandLine
    .split(/[\s\0]+/)
    .some((word) => word === session || word.endsWith(`=${session}`));
}

/**
 * What kept a hookless reopen as one whose tab may still run, kept in its line and its log record (T6979), so a line
 * naming a tab that was not there shows which route held it: `named`, a session process names its host session;
 * `fresh`, it opened fresh, with no session id to look for; `hidden`, a session process's command line is hidden from
 * this user; `unlisted`, the host's processes could not be listed. Only `named` proves the tab runs.
 */
export type ReopenSeen = 'named' | 'fresh' | 'hidden' | 'unlisted';

/** A hookless reopen whose tab may still run, and what kept it ({@link ReopenSeen}). */
export interface RunningReopen extends HooklessReopen {
  readonly seen: ReopenSeen;
}

/**
 * The hookless reopens whose tab may still run (T6038). A reopen that resumed a host session runs only while one of
 * the host's session processes (`isSessionProcess`) names that session on its command line, a fork of it included;
 * with none, its tab ended and there is no tab to exit: the pass already calls such a session AWAY, with the reopen
 * as its route, so a HOOKLESS line would hand the reader a wrong step. Kept, as it cannot be ruled out: every reopen
 * when the processes could not be listed (`listed` undefined), one that opened fresh (no session id to look for),
 * and one while a session process's command line is hidden from this user; each says which (`seen`).
 */
export function runningReopensOf(hookless: readonly HooklessReopen[], listed: readonly RunningProgram[] | undefined, isSessionProcess: (process: RunningProgram) => boolean): RunningReopen[] {
  if (listed === undefined) {
    return hookless.map((reopen) => ({ ...reopen, seen: 'unlisted' }));
  }
  const sessions = listed.filter(isSessionProcess);
  const hidden = sessions.some((process) => process.commandLine === '');
  return hookless.flatMap((reopen): RunningReopen[] => {
    const { resumed } = reopen;
    if (resumed === undefined) {
      return [{ ...reopen, seen: 'fresh' }];
    }
    if (sessions.some((process) => namesSession(process.commandLine, resumed))) {
      return [{ ...reopen, seen: 'named' }];
    }
    return hidden ? [{ ...reopen, seen: 'hidden' }] : [];
  });
}

/** Why teamrig cannot tell whether a kept reopen's tab runs; undefined when a session process names it. */
function unsureWhy(seen: ReopenSeen): string | undefined {
  switch (seen) {
    case 'named':
      return undefined;
    case 'fresh':
      return 'it opened fresh, so no process names it';
    case 'hidden':
      return "a session process's command line is hidden from this user";
    case 'unlisted':
      return "the host's processes could not be listed";
  }
}

/**
 * The line naming a hookless reopen, written at `now`: a tab that resumed its host session resumes it again in the
 * same terminal once the plugins settled, and one that opened fresh lost nothing, so it opens again. The exit and the
 * resume are what the host's person types there (`steps`). It names the session as `session`, as the reader's team
 * writes it (`app/lead` on a team above), which `open` takes there too. When nothing proves its tab still runs
 * (`seen` other than `named`), it says why and names both routes, as exiting a tab that is not open is a wrong step.
 */
export function hooklessReopenLine(reopen: RunningReopen, session: string, roster: Roster, steps: HostSteps, zone: TimeZone, now: number): string {
  const minutes = Math.floor((now - reopen.at) / MS_PER_MINUTE);
  const open = `run ${KIT_NAME} open ${session}`;
  const restart = reopen.resumed === undefined ? open : `run ${steps.resume(reopen.resumed)} in its terminal`;
  const unsure = unsureWhy(reopen.seen);
  const route = unsure === undefined ? `${steps.exit} that tab and ${restart}` : `${KIT_NAME} cannot tell whether that tab still runs (${unsure}): if it does, ${steps.exit} it and ${restart}; if no tab of it is open, ${open}`;
  return (
    `HOOKLESS ${roster.nameOf(reopen.id) ?? session} (session ${session}): reopened ${zone.shortMinute(new Date(reopen.at))}, and no teamrig hook ` +
    `has started in its tab in the ${minutes} min since, so it gets no inbox, guards or tab status: ${route}`
  );
}
