import { parentPort, type MessagePort } from 'node:worker_threads';
import type { NodeEntry, NodeProcessContext } from '../cli/node-main.ts';
import type { ProcessExit } from '../cli/runtime.ts';
import { callerEnv } from './caller-env.ts';
import { hasClientLeft, isHookThreadRun, type HookThreadMessage, type HookThreadRun } from './hook-thread-messages.ts';

/** Runs the CLI once with a run's arguments, the output and stdin it is handed, and its caller's process context. */
export type HookMain = (argv: readonly string[], entry: NodeEntry, context: NodeProcessContext) => Promise<ProcessExit>;

/**
 * How long before its client stops waiting a run no longer writes state: the time one small file write is given to land
 * before the client's own run starts.
 */
export const HOOK_WRITE_MARGIN_MS = 500;

/** What a thrown value says, to carry across the thread as text. */
function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * One run on this thread: the CLI with the call's arguments, stdin, folder, caller's process and environment, never
 * the server's. Its lines are kept and sent whole, as the client prints them at once, each ending with a newline as
 * the process's stdio wrote it. A run that reached an act that happens only once is handed back whatever it then
 * printed, returned or threw: its caller runs the hook itself, and it alone acts. So is a run that may no longer write
 * state, as its client left or is about to (T8481), and one whose client is gone before it starts does not start.
 */
async function answer(main: HookMain, run: HookThreadRun, platform: NodeJS.Platform, now: () => number): Promise<HookThreadMessage> {
  let stdout = '';
  let stderr = '';
  let handedBack = false;
  let clientWaits = true;
  // A no stays a no to the run's end, also when the clock is set back: no part is written after the run was handed back.
  const mayWriteState = (): boolean => {
    if (clientWaits && (hasClientLeft(run.clientLeft) || now() >= run.waitsUntil - HOOK_WRITE_MARGIN_MS)) {
      clientWaits = false;
      handedBack = true;
    }
    return clientWaits;
  };
  if (!mayWriteState()) {
    return { kind: 'handed-back' };
  }
  const entry: NodeEntry = {
    out: {
      stdout: (line) => {
        stdout += `${line}\n`;
      },
      stderr: (line) => {
        stderr += `${line}\n`;
      },
    },
    script: run.script,
    readStdin: () => Promise.resolve(run.stdin),
  };
  const context: NodeProcessContext = {
    env: callerEnv(run.env, platform),
    cwd: run.cwd,
    callerPid: run.callerPid,
    parentPid: run.parentPid,
    mayActOnce: () => {
      handedBack = true;
      return false;
    },
    mayWriteState,
  };
  let message: HookThreadMessage;
  try {
    const exitCode = await main(run.argv, entry, context);
    message = { kind: 'answered', stdout, stderr, exitCode };
  } catch (cause) {
    message = { kind: 'crashed', message: messageOf(cause) };
  }
  return handedBack ? { kind: 'handed-back' } : message;
}

/**
 * Serves hook runs on `port` (T7567): loads the CLI with `load`, says loaded or load-failed, then answers each run the
 * server sends, one at a time, as the pool sends a thread one run at a time. The CLI's modules stay loaded between
 * runs, which is what a resident teamrig saves; every value a run reads of its caller comes from the run. `now` is the
 * wall clock its client reads too. Exported so a spec drives it on a MessageChannel, where the coverage run sees it.
 */
export async function serveHookRuns(port: MessagePort, load: () => Promise<HookMain>, platform: NodeJS.Platform, now: () => number): Promise<void> {
  const post = (message: HookThreadMessage): void => port.postMessage(message);
  let main: HookMain;
  try {
    main = await load();
  } catch (cause) {
    post({ kind: 'load-failed', message: messageOf(cause) });
    return;
  }
  port.on('message', (value: unknown) => {
    if (isHookThreadRun(value)) {
      void answer(main, value, platform, now).then(post);
    } else {
      post({ kind: 'crashed', message: 'the hook thread got a run it cannot read' });
    }
  });
  post({ kind: 'loaded' });
}

// Outside a worker there is no server to answer; the pool takes a thread that ends without loading as a failed one.
if (parentPort !== null) {
  void serveHookRuns(parentPort, async () => (await import('../cli/node-main.ts')).runWithNode, process.platform, Date.now);
}
