import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { LockBusyError } from '../../core/lock.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { StartOutcome } from '../../open/processes.ts';
import { hooklessReader } from '../../restore/hookless.ts';
import { SessionLog } from '../../sessions/log.ts';
import { SessionRecordStore } from '../../sessions/record.ts';
import { postToHolder, sessionNameOn } from '../holder-team.ts';
import { sessionProcessCheckOf, stepsIfKnown } from '../host.ts';
import { hooklessReopenLine, hooklessReopensOf, runningReopensOf, type RunningReopen } from '../hookless-reopen.ts';
import { idlePassOf, passLineOf, type PassStep, type SessionFolderOf } from '../idle-pass.ts';
import { readIdlePassState } from '../idle-pass-check.ts';
import {
  actsToStart,
  failedState,
  formatIdlePassRecord,
  formatIdlePassState,
  heldActs,
  isPassDue,
  passedState,
  stepsToLog,
  wokenAfter,
  type ActToStart,
  type IdleAct,
  type IdlePassRecord,
  type IdlePassState,
  type PendingAct,
} from '../idle-pass-log.ts';
import { MS_PER_MINUTE } from '../../core/time.ts';
import { teamZone, type Kit } from '../kit.ts';
import { onePassRuntime } from '../pass-processes.ts';
import type { CliRuntime } from '../runtime.ts';
import { postUrgentLine } from '../urgent-line.ts';
import { agedLogOf } from '../aged-logs.ts';
import { fileLockOf } from '../file-locks.ts';
import { sweepDeadDetachedRuns } from '../detached-sweep.ts';
import { sweepDeadTabs } from '../dead-tab-sweep.ts';
import { pagePromptHolds } from '../prompt-hold-page.ts';
import { tellFullHost } from '../full-host-told.ts';
import { wakeHostedSessions } from '../hosted-wake.ts';
import { heldWakesOf } from '../delivery-ports.ts';
import { hostLockOf } from '../../delivery/places.ts';

/** The pass's steps and the hookless reopens now, or the error it failed with. */
type PassRun =
  | { readonly kind: 'ran'; readonly steps: readonly PassStep[]; readonly hookless: readonly RunningReopen[] }
  | { readonly kind: 'failed'; readonly error: string };

/**
 * The team's reopened tabs no teamrig hook started in, from its session log and its sessions' start records, less
 * those whose host session no process runs any more (`runningReopensOf`). The host's processes are listed only when
 * the log names such a reopen, so most passes list none.
 */
async function hooklessReopensNow(runtime: CliRuntime, kit: Kit, roster: Roster, now: number): Promise<RunningReopen[]> {
  const { records } = await new SessionLog(runtime.files, kit.paths.sessionLog).read();
  const hookless = hooklessReopensOf(records, await new SessionRecordStore(runtime.files, kit.paths).readEach(roster.ids), roster.ids, now);
  if (hookless.length === 0) {
    return [];
  }
  const listed = await runtime.sessionProcesses.list();
  return runningReopensOf(hookless, listed?.map(({ info }) => info), sessionProcessCheckOf(runtime));
}

/**
 * Runs the pass, each session in the folder `folderOf` names, as `teamrig sessions --pass` does. The pass reads
 * the host's processes and every session's record, transcript and budget; a failure there is the pass's, logged as
 * such, and must not cost the tab its wake answer. Its readers share the pass's lists of the host's processes
 * (`onePassRuntime`): the acts it starts run apart and list them again.
 */
async function runPass(caller: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, folderOf: SessionFolderOf, now: number): Promise<PassRun> {
  const runtime = onePassRuntime(caller);
  try {
    const steps = await idlePassOf(runtime, kit, config, roster, folderOf);
    return { kind: 'ran', steps, hookless: await hooklessReopensNow(runtime, kit, roster, now) };
  } catch (error) {
    return { kind: 'failed', error: errorMessage(error) };
  }
}

/**
 * Tells of each hookless reopen once: in mode `on` as an urgent line (src/cli/urgent-line.ts) from teamrig to the
 * lead, or the delivery owner for the lead's own tab (`hooklessReader`), on its team, a team above included,
 * and in both modes as a log record, with why the line was not posted. One not posted is still marked told, so a
 * refusing inbox gets no line a minute. Returns each hookless reopen's time by session, for the next pass to skip.
 * A host that names no steps gets no line, as it has no restart to name: the pass's acts go on without it.
 */
async function tellHookless(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, hookless: readonly RunningReopen[], previous: IdlePassState | undefined, now: number): Promise<Record<string, number>> {
  const steps = stepsIfKnown(runtime);
  if (steps === undefined) {
    return {};
  }
  const { mode } = config.open.idle;
  const zone = teamZone(config, runtime);
  const told: Record<string, number> = {};
  for (const reopen of hookless) {
    told[reopen.id] = reopen.at;
    if (previous?.told?.[reopen.id] === reopen.at) {
      continue;
    }
    const to = hooklessReader({ session: reopen.id }, config.roles, kit.paths.team);
    const line = hooklessReopenLine(reopen, sessionNameOn(to.team, kit.paths.team, reopen.id), roster, steps, zone, now);
    const problem = mode === 'on' ? await postToHolder(runtime, { kit, config }, to, { from: KIT_NAME, text: line }, postUrgentLine) : undefined;
    await agedLogOf(runtime, kit.paths, 'idle-pass').append(formatIdlePassRecord({ kind: 'hookless', at: now, mode, id: reopen.id, line, seen: reopen.seen, problem }));
  }
  return told;
}

/** The line that wakes a quiet session for the work it can start (`ids`), naming when it closes if it stays quiet. */
export function idleWakeLine(ids: readonly string[], closesAt: string): string {
  const list = ids.join(', ');
  return (
    `The idle pass found you quiet with work you can start: ${list}. Start it now; one you cannot move yet, set waiting on what it waits for (${KIT_NAME} set <id> --status waiting --waits ...). ` +
    `Still quiet at ${closesAt}, you are closed to free the host, and reopened when work is handed to you or a line wakes you.`
  );
}

/**
 * Wakes each session the pass found quiet with work it can start (T1247): in mode `on` with an urgent line from
 * teamrig to the session (src/cli/urgent-line.ts), which its next wake check takes, and in both modes as a log
 * record, with why the line was not posted. Each is marked woken all the same (`wokenAfter`), so a refusing inbox
 * gets no line a minute; a mark whose line did not go out is woken again, not closed, once it is
 * `open.headroom.closeIdleMinutes` old (`wokenFor`). The sessions whose line went out.
 */
async function wakeQuiet(runtime: CliRuntime, kit: Kit, config: KitConfig, steps: readonly PassStep[], now: number): Promise<ReadonlySet<string>> {
  const { mode } = config.open.idle;
  const closesAt = teamZone(config, runtime).clock(new Date(now + config.open.headroom.closeIdleMinutes * MS_PER_MINUTE));
  const posted = new Set<string>();
  for (const step of steps) {
    if (step.kind !== 'wake') {
      continue;
    }
    const line = idleWakeLine(step.ids, closesAt);
    const problem = mode === 'on' ? await postUrgentLine(runtime, kit, config, { to: step.id, from: KIT_NAME, text: line, quiet: true }) : undefined;
    if (mode === 'on' && problem === undefined) {
      posted.add(step.id);
    }
    await agedLogOf(runtime, kit.paths, 'idle-pass').append(formatIdlePassRecord({ kind: 'wake', at: now, mode, id: step.id, line, problem }));
  }
  return posted;
}

/** The internal command that makes each act (idle-act.ts). */
const ACT_COMMANDS: Readonly<Record<IdleAct, string>> = { close: 'idle-close', reopen: 'idle-open' };

function startProblemOf(started: Exclude<StartOutcome, { readonly kind: 'started' }>): string {
  return started.kind === 'missing' ? 'node was not found' : started.error;
}

/** Starts one act hidden in the folder the pass read its session in; why it did not start, undefined when it did. */
async function startAct(runtime: CliRuntime, kit: Kit, { act, id, project }: ActToStart): Promise<string | undefined> {
  const started = await runtime.processes.startHidden('idle-act', {
    command: runtime.self.node,
    args: [runtime.self.script, ACT_COMMANDS[act], id, '--team', kit.paths.team, '--project', project],
    cwd: project,
    env: runtime.env,
  });
  return started.kind === 'started' ? undefined : startProblemOf(started);
}

/**
 * Starts each act hidden, as hook-restart.ts starts `teamrig restart`: a close takes up to about 22 s
 * (src/open/end-tab.ts) and the mod ends a wake check at 30 s (src/mod/wake-hand.ts), so none runs inside the check.
 * Each act weighs its session again and logs its own outcome. Each is marked pending, one that did not start too, so
 * the passes after it start none on its session for `IDLE_ACT_HOLD_MS`; one that did not start is logged.
 */
async function startActs(runtime: CliRuntime, kit: Kit, roster: Roster, acts: readonly ActToStart[], now: number): Promise<Record<string, PendingAct>> {
  const pending: Record<string, PendingAct> = {};
  for (const toStart of acts) {
    const { act, id } = toStart;
    const problem = await startAct(runtime, kit, toStart);
    pending[id] = { act, at: now };
    if (problem !== undefined) {
      const line = `FAILED to start the ${act} of ${roster.nameOf(id) ?? id} (session ${id}): ${problem}`;
      await agedLogOf(runtime, kit.paths, 'idle-pass').append(formatIdlePassRecord({ kind: 'act', at: now, mode: 'on', act, id, outcome: 'failed', line, before: undefined, after: undefined }));
    }
  }
  return pending;
}

/**
 * One pass, under its lock: logs the steps whose kind changed, every step once the last pass record is an hour old
 * (`stepsToLog`), or a new failure, with the host's commit charge; in mode `on` starts each act its steps ask for and
 * none pending; wakes each quiet session with work it can start (`wakeQuiet`); tells of each new hookless reopen; and
 * keeps the state for the next pass.
 */
async function passOnce(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, folderOf: SessionFolderOf, previous: IdlePassState | undefined, now: number): Promise<IdlePassState> {
  const { mode } = config.open.idle;
  const run = await runPass(runtime, kit, config, roster, folderOf, now);
  if (run.kind === 'failed') {
    if (previous?.failed !== run.error) {
      await agedLogOf(runtime, kit.paths, 'idle-pass').append(formatIdlePassRecord({ kind: 'failed', at: now, mode, error: run.error }));
    }
    return failedState(previous, now, run.error);
  }
  const toLog = stepsToLog(previous, run.steps, now);
  if (toLog.length > 0) {
    const zone = teamZone(config, runtime);
    const steps = toLog.map((step) => ({ kind: step.kind, id: step.id, line: passLineOf(step, roster, zone) }));
    const record: IdlePassRecord = { kind: 'pass', at: now, mode, commit: await runtime.memory.commit(), steps };
    await agedLogOf(runtime, kit.paths, 'idle-pass').append(formatIdlePassRecord(record));
  }
  const held = heldActs(previous?.pending, run.steps, now);
  const started = mode === 'on' ? await startActs(runtime, kit, roster, actsToStart(run.steps, held), now) : {};
  const posted = await wakeQuiet(runtime, kit, config, run.steps, now);
  const told = await tellHookless(runtime, kit, config, roster, run.hookless, previous, now);
  return passedState(now, run.steps, { ...held, ...started }, told, toLog.length > 0 ? now : previous?.logged, wokenAfter(previous?.woken, run.steps, now, posted));
}

/**
 * Releases the wakes held for the host's CPU that fit now. Whoever starts something does too, but a quiet host may start
 * nothing else for a long time. Why it could not is returned, so the rest of the pass still runs.
 */
async function releaseHeldWakes(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<readonly string[]> {
  try {
    await heldWakesOf(runtime, hostLockOf(config.delivery.queue, kit.paths), config).release();
    return [];
  } catch (error) {
    return [`the wakes held for the host's CPU were not released: ${errorMessage(error)}`];
  }
}

/** Says each thing a part of the pass could not do; none of them stops the rest. */
function warnEach(runtime: CliRuntime, problems: readonly string[]): void {
  for (const problem of problems) {
    runtime.out.stderr(`WARN ${problem}`);
  }
}

/**
 * The idle pass as `hook wake-check` runs it (T1100), unless `open.idle.mode` is off: once every `IDLE_PASS_EVERY_MS`
 * across the team, claimed under a lock no check waits for, it works out what `teamrig sessions --pass` prints and
 * appends to the team's pass log the steps whose kind changed since the last pass, and every step once its last
 * pass record is an hour old, with the host's commit charge;
 * a failed pass logs its error once until the error changes. It logs once each reopened tab no teamrig hook started
 * in (src/cli/hookless-reopen.ts), and each wake of a quiet session with work it can start. In dry-run it changes
 * nothing else; in `on` it starts the closes and the reopen its steps ask for, posts each such wake, and tells the
 * lead of each hookless reopen with an urgent line. In both it tells each of the team's
 * detached queue runs that died with no end of its own (src/cli/detached-sweep.ts), removes the tab file of each
 * session whose tab is gone (src/cli/dead-tab-sweep.ts), and pages the owner once for each
 * tab held on a permission prompt (src/cli/prompt-hold-page.ts), tells of queued work the host's CPU has held for an
 * hour (src/cli/full-host-told.ts), releases the wakes held for the host's CPU that fit
 * now (src/delivery/held-wakes.ts), and wakes the sessions of a host with no tab mod
 * (src/cli/hosted-wake.ts). With mode off it reads nothing. Each session is read
 * and acted on in the folder `folderOf` names. Whether this call ran the pass.
 */
export async function runIdlePass(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, folderOf: SessionFolderOf): Promise<boolean> {
  if (config.open.idle.mode === 'off') {
    return false;
  }
  const now = runtime.clock.now();
  if (!isPassDue(await readIdlePassState(runtime.files, kit.paths), now)) {
    return false;
  }
  let ran = false;
  const { files } = runtime;
  const lock = fileLockOf(runtime, kit.paths.idlePassLock, { ...config.lock, waitMs: 0 });
  try {
    await lock.run(async () => {
      const previous = await readIdlePassState(runtime.files, kit.paths);
      if (isPassDue(previous, now)) {
        ran = true;
        await files.write(kit.paths.idlePass, formatIdlePassState(await passOnce(runtime, kit, config, roster, folderOf, previous, now)));
        warnEach(runtime, (await sweepDeadDetachedRuns(runtime, kit, config)).problems);
        warnEach(runtime, await sweepDeadTabs(runtime, kit.paths, roster.ids));
        warnEach(runtime, await pagePromptHolds(runtime, kit, new SecretScanner(config.register.secretPatterns), now));
        // Before the telling, so a wake the host has room for now is let go, not told of as waiting.
        warnEach(runtime, await releaseHeldWakes(runtime, kit, config));
        warnEach(runtime, await tellFullHost(runtime, kit, config, now));
        // The mod of a Claude Code tab checks only its own session; one of a host with no such mod is woken from here.
        (await wakeHostedSessions(runtime, kit, config, roster, roster.ids)).forEach((problem) => runtime.out.stderr(problem));
      }
    });
  } catch (error) {
    // Another tab's check runs the pass now.
    if (!(error instanceof LockBusyError)) {
      throw error;
    }
  }
  return ran;
}
