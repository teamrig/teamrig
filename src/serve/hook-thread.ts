import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { HookThread, HookThreadAnswer } from './hook-pool.ts';
import { isHookThreadMessage, type HookThreadRun } from './hook-thread-messages.ts';

interface PendingRun {
  readonly resolve: (answer: HookThreadAnswer) => void;
  readonly reject: (cause: unknown) => void;
}

/**
 * hook-worker in the serve folder beside the CLI's entry script (cli/main.ts from source, cli/main.js from the built
 * plugin), with the entry's own extension. Found from the entry, not from this module: once the build bundles the
 * entries (T8033), this module's code sits in the entry or a shared chunk, so a path beside it names no worker.
 */
export function hookWorkerUrl(script: string): URL {
  return new URL(`../serve/hook-worker${extname(script)}`, pathToFileURL(script));
}

/**
 * A hook thread on node (T7567): hook-worker.ts in a worker thread. A run waits for the thread's loaded message; the
 * first failure (load-failed, a message it cannot read, a crash, an error, an exit) spends the thread, rejecting the
 * run in hand and every later one, so the pool replaces it. As with the guard thread, an error only notes its cause
 * and the exit fails with it, since Node delivers every message the thread posted before its exit.
 */
export function nodeHookThread(workerScript: URL): HookThread {
  const worker = new Worker(workerScript);
  let failure: { readonly cause: unknown } | undefined;
  let pending: PendingRun | undefined;
  // The listeners sit in the executor so they settle the load directly; a reject after the load settled does nothing.
  const loaded = new Promise<void>((markLoaded, markLoadFailed) => {
    const fail = (cause: unknown): void => {
      failure ??= { cause };
      markLoadFailed(failure.cause);
      pending?.reject(failure.cause);
      pending = undefined;
    };
    const settle = (answer: HookThreadAnswer): void => {
      const answered = pending;
      pending = undefined;
      answered?.resolve(answer);
    };
    worker.on('message', (value: unknown) => {
      if (!isHookThreadMessage(value)) {
        fail(new Error('the hook thread sent a message the server cannot read'));
        return;
      }
      switch (value.kind) {
        case 'loaded':
          markLoaded();
          return;
        case 'load-failed':
        case 'crashed':
          fail(new Error(value.message));
          return;
        case 'answered':
          settle({ kind: 'ran', stdout: value.stdout, stderr: value.stderr, exitCode: value.exitCode });
          return;
        case 'handed-back':
          settle({ kind: 'handed-back' });
          return;
      }
    });
    let thrown: { readonly cause: unknown } | undefined;
    worker.on('error', (cause: unknown) => {
      thrown = { cause };
    });
    worker.on('exit', (code: number) => fail(thrown === undefined ? new Error(`the hook thread ended with exit ${code}`) : thrown.cause));
  });
  // A thread that fails before any run asks for it must not leave an unhandled rejection.
  loaded.catch(() => undefined);
  return {
    loaded,
    run: async (run: HookThreadRun) => {
      await loaded;
      return new Promise<HookThreadAnswer>((resolve, reject) => {
        if (failure !== undefined) {
          reject(failure.cause);
          return;
        }
        pending = { resolve, reject };
        worker.postMessage(run);
      });
    },
    terminate: () => {
      void worker.terminate();
    },
  };
}
