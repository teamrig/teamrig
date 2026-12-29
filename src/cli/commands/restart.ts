import { launchOf, terminalOf } from '../../config/launch.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import { autoRestartOf } from '../../config/refresh.ts';
import type { KitConfig } from '../../config/types.ts';
import { errorMessage } from '../../core/guards.ts';
import { withoutCredentials } from '../../core/child-env.ts';
import { KIT_NAME } from '../../core/home.ts';
import { plainLine } from '../../core/printable.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { postLine } from '../../inbox/inbox.ts';
import { focusLostNote } from '../../open/open-tab.ts';
import { refreshPrompt } from '../../open/prompt.ts';
import { ClearAsks, clearAskDir } from '../../refresh/clear-asks.ts';
import { helperCapOf, type HelpersHold } from '../../refresh/helper-hold.ts';
import { personHoldOf, runRestart, type RestartResult } from '../../refresh/restart.ts';
import { RestartLog, type RestartRecord } from '../../refresh/restart-log.ts';
import { RefreshStore } from '../../refresh/store.ts';
import { RestoreRegistry, restoreSessionsDir } from '../../restore/registry.ts';
import { WakeAsks } from '../../wake/asks.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { fileRoutesOf, hostProgramsOf, leadLaunchOf, sessionProcessCheckOf, transcriptsOf } from '../host.ts';
import { hostPanesOf } from '../host-panes.ts';
import { hostPlaceOf } from '../host-sessions.ts';
import { openKit, reloadTeamConfig, requireConfig, rosterOf, teamZone, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { hiddenVariablesOf } from '../secret-env.ts';
import { refreshNoteLinesOf } from './hook.ts';
import { idFlag, openSessionTab, type SessionTab } from './open.ts';

/** What the session must know about its restart, as an inbox line: why none happened, or what failed after it. */
function inboxLineOf(result: RestartResult): string | undefined {
  switch (result.kind) {
    case 'cancelled':
    case 'cleared':
      return undefined;
    case 'failed':
      return `the automatic restart did not happen: ${result.why}; type /clear for a fresh start`;
    case 'restarted':
      switch (result.endCommand?.kind) {
        case undefined:
        case 'done':
          return undefined;
        case 'missing':
          return 'you were restarted, but refresh.endCommand was not found, so the hooks a hard end skips did not run';
        case 'failed':
          return `you were restarted, but refresh.endCommand failed (${result.endCommand.error}), so the hooks a hard end skips did not run`;
      }
  }
}

/** The restart's result as the line its run prints and logs. */
export function resultLineOf(result: RestartResult, name: string): string {
  switch (result.kind) {
    case 'cancelled':
      return `CANCELLED the restart of ${name}: ${result.why}`;
    case 'failed':
      return `FAILED the restart of ${name}: ${result.why}`;
    case 'cleared':
      return `CLEARED ${name}: its tab ran /clear`;
    case 'restarted':
      return `RESTARTED ${name} in ${result.where === 'same tab' ? 'the same tab' : 'a new tab'}${focusLostNote(result.focusLost)}`;
  }
}

/** The session whose refresh its live helpers hold. */
interface HeldSession {
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly id: string;
  readonly name: string;
}

/**
 * Tells the session's leader (the lead of its own refresh) once that live helpers hold the refresh past
 * `refresh.helperHoldMaxMinutes`; why it could not, undefined once told. The helpers' descriptions are the session's
 * words, so when the secret check refuses the line it goes without them.
 */
async function tellHeld(runtime: CliRuntime, held: HeldSession, hold: HelpersHold): Promise<string | undefined> {
  const { kit, config, id, name } = held;
  const to = new LeadTree(config).leaderOf(id) ?? config.roles.lead;
  const since = teamZone(config, runtime).clock(new Date(hold.since));
  const lineOf = (why: string): string =>
    `${name}'s refresh is held since ${since}, past refresh.helperHoldMaxMinutes (${config.refresh.helperHoldMaxMinutes} min): ${plainLine(why)}. Its restart still waits for them: stop them in its tab, or type /clear there, which ends them`;
  const post = (why: string): Promise<string | undefined> =>
    postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), { to, from: KIT_NAME, text: lineOf(why), now: new Date(runtime.clock.now()) });
  const [count = hold.why] = hold.why.split(': ');
  const problem = (await post(hold.why)) === undefined ? undefined : await post(count);
  if (problem !== undefined) {
    runtime.out.stderr(`WARN the inbox line to ${to} was not written: ${problem}`);
  }
  return problem;
}

/**
 * `restart <id> --team <team> --at <time> --project <dir>`: the automatic context refresh's restart,
 * which the Stop hook starts hidden once the session's handover is written (`runRestart`): the tab's mod
 * runs /clear when it claims the ask in time, else the session's process is ended. A new tab,
 * when one is needed, opens in the project folder the way `open`'s does. What the session must know
 * goes to its inbox, which it reads at its next prompt or start; every outcome goes to the restart
 * log (`RestartLog`); exit 1 when no restart happened.
 */
export async function restart(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const id = idFlag('session', onePositional(args, 'id'));
  const team = idFlag('--team', requiredFlag(args.flags, 'team'));
  const at = requiredFlag(args.flags, 'at');
  if (Number.isNaN(Date.parse(at))) {
    throw new UsageError(`--at "${at}" is not a time`);
  }
  const project = requiredFlag(args.flags, 'project');
  const kit = await openKit(runtime, team);
  const config = requireConfig(kit, runtime, 'read');
  const roster = await rosterOf(runtime, kit, config);
  const name = roster.nameOf(id) ?? id;
  const store = new RefreshStore(runtime.files, kit.paths);
  const log = new RestartLog(runtime.files, kit.paths);
  if (!config.refresh.enabled || !autoRestartOf(config, id)) {
    await store.clearRestart(id);
    const off: RestartResult = { kind: 'cancelled', why: 'the automatic restart is off (refresh.autoRestart in the team config)' };
    await logRestart(runtime, log, { session: id, at, endedAt: new Date(runtime.clock.now()).toISOString(), result: off });
    runtime.out.stdout(resultLineOf(off, name));
    return EXIT.ok;
  }
  const result = await runRestart(
    {
      store,
      files: runtime.files,
      reader: transcriptsOf(runtime),
      processes: runtime.sessionProcesses,
      clock: runtime.clock,
      sleep: runtime.sleep,
      platform: runtime.platform,
      hostPrograms: hostProgramsOf(runtime),
      asks: new ClearAsks(runtime.files, clearAskDir(kit.paths.kitHome)),
      restore: new RestoreRegistry(runtime.files, restoreSessionsDir(kit.paths.kitHome)),
      isSessionProcess: sessionProcessCheckOf(runtime),
      openTab: async () => {
        const place = hostPlaceOf(await hostPanesOf(runtime, kit.paths).read(), config, id);
        if (place !== undefined) {
          return { kind: 'none', reasons: [`its place is ${place}, where a restart opens no new pane yet`] };
        }
        // A restart is never typed by a person: its tab keeps the focus where the owner left it (T2510).
        const tab: SessionTab = { team, id, name, project, prompt: refreshPrompt(team, id, store.handoverPath(id)), terminal: terminalOf(config, id), teamWindow: config.open.teamWindow, focus: 'keep' };
        const { outcome } = await openSessionTab(runtime, tab);
        if (outcome.kind !== 'opened') {
          return outcome;
        }
        return outcome.focusLost === true ? { kind: 'opened', focusLost: true } : { kind: 'opened' };
      },
      launchEffort: async () => {
        // Read afresh: a typed /effort writes its level back to the config while the restart waits.
        const load = await reloadTeamConfig(runtime, kit);
        return load.status === 'loaded' ? launchOf(load.config, id, leadLaunchOf(runtime)).effort : undefined;
      },
      tellLeader: (hold) => tellHeld(runtime, { kit, config, id, name }, hold),
      wake: async (prompt) => {
        // The ask only makes a line wake its receiver: the line is the record, and reaches a team with wakes off at its next prompt.
        const now = runtime.clock.now();
        const secrets = new SecretScanner(config.register.secretPatterns);
        // The refresh is already taken here: a line that cannot be written is said, never thrown, so the run still logs its clear.
        const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, secrets, { to: id, from: KIT_NAME, text: prompt, now: new Date(now) }).catch(errorMessage);
        if (problem !== undefined) {
          runtime.out.stderr(`WARN the wake line to ${name} was not written: ${problem}`);
          return;
        }
        if (config.wake.enabled) {
          await new WakeAsks(runtime.files, kit.paths.wakeAsks).post(id, { from: KIT_NAME, text: prompt, at: now });
        }
      },
      lateNote: (ready, fresh) => refreshNoteLinesOf(runtime, kit, config, store, id, ready, { start: 'cleared', transcript: fresh }),
    },
    {
      team,
      id,
      at,
      delayMs: config.refresh.restartDelaySeconds * 1000,
      endCommand: config.refresh.endCommand,
      endEnv: withoutCredentials(runtime.env, config.delivery.passEnv, await hiddenVariablesOf(runtime, config)),
      fallbackCwd: project,
      hold: personHoldOf(config.refresh),
      helperCap: helperCapOf(config.refresh),
      refresh: config.refresh,
      readBeforeEdit: fileRoutesOf(runtime)?.readBeforeEdit,
    },
  );
  const line = inboxLineOf(result);
  if (line !== undefined) {
    const secrets = new SecretScanner(config.register.secretPatterns);
    const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, secrets, { to: id, from: KIT_NAME, text: line, now: new Date(runtime.clock.now()) });
    if (problem !== undefined) {
      runtime.out.stderr(`WARN the inbox line to ${name} was not written: ${problem}`);
    }
  }
  await logRestart(runtime, log, { session: id, at, endedAt: new Date(runtime.clock.now()).toISOString(), result });
  runtime.out.stdout(resultLineOf(result, name));
  return result.kind === 'failed' ? EXIT.failed : EXIT.ok;
}

/** A log it cannot write is said, but is no reason to fail a restart that already happened. */
async function logRestart(runtime: CliRuntime, log: RestartLog, entry: RestartRecord): Promise<void> {
  try {
    await log.record(entry);
  } catch (error) {
    runtime.out.stderr(`WARN the restart log was not written: ${errorMessage(error)}`);
  }
}
