import { wakePromptOf } from '../../refresh/decide.ts';
import { takeLate } from '../../refresh/late-take.ts';
import { RefreshStore } from '../../refresh/store.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { fileRoutesOf } from '../host.ts';
import { openKit, rosterOf } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readHookInput, sessionTeam, teamSessionOf } from './hook-input.ts';
import { refreshNoteLinesOf } from './hook.ts';

/**
 * How long the wake waits for the SessionStart hook beside it to bind the tab and take the refresh: past that hook's
 * 60 s time limit (hooks.json), so a take still running is never raced, and inside this hook's own 90 s, with time left
 * to wait for a lock. A refresh that hook did take is seen within WAKE_POLL_MS: only one it did not waits this long.
 */
export const WAKE_WAIT_MS = 65_000;
/** How often it looks in that time. */
export const WAKE_POLL_MS = 500;

/**
 * SessionStart after a /clear, run in the background (`asyncRewake`): wakes the session that /clear just
 * started from its refresh, which would otherwise sit idle until the user typed, with its handover's
 * next steps never taken. Claude Code runs it beside `hook session-start`, which binds the tab and marks
 * the refresh taken, so it looks again until that is done or WAKE_WAIT_MS has passed. A refresh still `ready` then was
 * not taken because that hook ran past its time limit on a loaded host: this /clear of the session ran, so the wake
 * takes it itself (`takeLate`, which the restart's runner shares, so only one of them wakes) and wakes (#2999). Any
 * other start, or a /clear with no refresh to take, exits 0 and wakes nothing.
 */
export async function refreshWake(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  const hostSession = event?.session;
  if (event === undefined || event.start !== 'cleared' || hostSession === undefined) {
    return EXIT.ok;
  }
  const found = await sessionTeam(event.cwd, runtime);
  if (found.kind !== 'team') {
    return EXIT.ok;
  }
  const kit = await openKit(runtime, found.team);
  if (kit.load.status !== 'loaded' || !kit.load.config.refresh.enabled) {
    return EXIT.ok;
  }
  const config = kit.load.config;
  const roster = await rosterOf(runtime, kit, config);
  const store = new RefreshStore(runtime.files, kit.paths);
  const until = runtime.clock.now() + WAKE_WAIT_MS;
  for (;;) {
    const id = await teamSessionOf(runtime, kit, roster, hostSession);
    const now = new Date(runtime.clock.now()).toISOString();
    const late = runtime.clock.now() >= until;
    const lateWake = (of: string): Promise<string | undefined> =>
      takeLate(store, of, now, config.refresh, (ready) => refreshNoteLinesOf(runtime, kit, config, store, of, ready, event), fileRoutesOf(runtime)?.readBeforeEdit);
    const prompt = id === undefined ? undefined : (wakePromptOf(await store.state(id), store.handoverPath(id), now) ?? (late ? await lateWake(id) : undefined));
    if (prompt !== undefined) {
      runtime.out.stderr(prompt);
      return EXIT.wake;
    }
    if (late) {
      return EXIT.ok;
    }
    await runtime.sleep(WAKE_POLL_MS);
  }
}
