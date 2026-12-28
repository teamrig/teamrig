import { KIT_NAME } from '../../core/home.ts';
import { LockBusyError } from '../../core/lock.ts';
import { injectionFor } from '../../inbox/inject.ts';
import { seenLinesOf, unseenLinesOf } from '../../inbox/inbox.ts';
import type { HookEvent } from '../../ports/host/index.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { readModRequest } from './hook-input.ts';
import { askLineOf, asksNowOf, WakeAsks, type AsksNow, type WakeAsk } from '../../wake/asks.ts';
import { WakeStore } from '../../wake/store.ts';
import { teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { wakeScopeOf } from './hook-wake-scope.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { fileLockOf } from '../file-locks.ts';

/**
 * A busy session's side of a wake ask (src/wake/asks.ts): at a tool's end on its main thread, once an ask waits for
 * it, the session's new inbox lines (src/inbox/inject.ts), recorded as shown so the prompt hook never repeats them.
 * Every ask is also an inbox line (src/cli/urgent-line.ts posts the line first), so the lines show each ask read; those
 * asks go, with the spent ones (damaged, or timed with their line seen), and the wake check does not wake the tab
 * after its turn for lines it already saw. A timed ask (`inbox add --wake-by`) counts only from its time. It runs
 * under the session's wake lock, so a wake check never quotes an ask this takes; with the lock busy (a check deciding)
 * the next tool end looks again. A put-back ask whose line a dropped prompt marked as shown is left to the wake check,
 * whose prompt quotes it: the lines here would leave it out. `deliver` hands the lines to the host, and only then are
 * they recorded as shown and their asks taken: a run the host cuts before that shows its lines again and never loses
 * them (#4003). It is not called when no ask is due, at a helper's tool end, outside a
 * team session or with `wake.enabled` false, which posts no asks. Nor is it in a run a resident teamrig answers, where
 * no hand-over is seen: with an ask due, that run records and takes nothing and hands the hook back to its client
 * (`runtime.handBack`), whose own run shows the lines.
 */
export async function deliverAskedLines(runtime: CliRuntime, event: HookEvent, deliver: (text: string) => void): Promise<void> {
  // A helper's tool call carries the helper's id; its context is not the session's.
  if (event.helper?.id !== undefined) {
    return;
  }
  const scope = await wakeScopeOf(runtime, event, true);
  if (scope.kind === 'off') {
    return;
  }
  const { kit, config, id, tab } = scope;
  const { files, clock } = runtime;
  const inbox = inboxDepsOf(runtime, kit.paths);
  const asks = new WakeAsks(files, kit.paths.wakeAsks);
  const unseen = (): Promise<ReadonlySet<string>> => unseenLinesOf(inbox, id);
  const seen = (notShownBy?: number): Promise<ReadonlySet<string>> => seenLinesOf(inbox, id, notShownBy);
  const look = async (): Promise<AsksNow> => {
    const found = await asksNowOf(await asks.read(id), clock.now(), unseen, seen);
    if (found.asks.every((ask) => ask.putBack === undefined)) {
      return found;
    }
    const showable = await unseen();
    const shows = (ask: WakeAsk): boolean => ask.putBack === undefined || showable.has(askLineOf(ask));
    const taken = found.taken.filter((each) => found.spent.includes(each) || (each.ask !== undefined && shows(each.ask)));
    return { ...found, asks: found.asks.filter(shows), taken };
  };
  // Read first without the lock: at nearly every tool end none is due, and the lock is a file write.
  const first = await look();
  if (first.asks.length === 0 && first.spent.length === 0) {
    return;
  }
  const lock = fileLockOf(runtime, new WakeStore(files, kit.paths.wake).lockOf(id), { ...config.lock, waitMs: 0 });
  try {
    await lock.run(async (): Promise<void> => {
      const found = await look();
      if (found.asks.length === 0) {
        await asks.remove(id, found.spent);
        return;
      }
      // Asked here, not at the first look: an ask that falls due between the two looks is handed back too.
      if (runtime.handBack !== undefined) {
        runtime.handBack();
        return;
      }
      const injection = await injectionFor(inbox, { area: id, hostSession: tab, now: new Date(clock.now()), zone: teamZone(config, runtime), command: KIT_NAME });
      if (injection === undefined) {
        await asks.remove(id, found.taken);
        return;
      }
      deliver(injection.text);
      // The asks go even when the record fails, so the lines show once more at the next prompt, not at every tool end.
      await inbox.shown.append(injection.shown).finally(() => asks.remove(id, found.taken));
    });
  } catch (error) {
    if (!(error instanceof LockBusyError)) {
      throw error;
    }
  }
}

/**
 * Run by the plugin's mod while its tab is in a turn and the session's asks folder changed (#2768): the lines
 * deliverAskedLines would show at the next tool end, recorded as shown and their asks spent the same way, as one JSON
 * line `{"text": ...}`, or nothing. The mod hands them to the model with the main loop's next tool result, or as a
 * prompt once the turn ends without one, so a line no longer waits on a tool-end hook process that a loaded host can
 * time out (the host drops its output, and the line waited for the turn's end). The lines are recorded as shown once
 * printed, not once the model has them, so a mod reload while it holds them loses them: no later look quotes them
 * again.
 */
export async function wakeLines(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const request = await readModRequest(runtime);
  if (request === undefined) {
    return EXIT.ok;
  }
  await deliverAskedLines(runtime, request.event, (text) => {
    runtime.out.stdout(JSON.stringify({ text }));
  });
  return EXIT.ok;
}
