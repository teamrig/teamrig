/**
 * What a resident teamrig (`teamrig serve`) and one of its hook threads (hook-worker.ts) say to each other (T7567).
 * Both sides import this module, so it imports nothing at run time: a thread that fails to load it ends before it
 * says loaded, and the pool starts another.
 */

/** One hook call the server hands a thread: the call as the route took it, and the CLI's entry script. */
export interface HookThreadRun {
  readonly argv: readonly string[];
  readonly stdin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly callerPid: number;
  readonly parentPid: number;
  readonly script: string;
}

/**
 * What a thread tells the server: loaded or load-failed once, then per run its whole output, that the hook handed the
 * call back for its client to run (`NodeEntry.handBack`, T8057), or that it crashed.
 */
export type HookThreadMessage =
  | { readonly kind: 'loaded' }
  | { readonly kind: 'load-failed'; readonly message: string }
  | { readonly kind: 'answered'; readonly stdout: string; readonly stderr: string; readonly exitCode: number }
  | { readonly kind: 'handed-back' }
  | { readonly kind: 'crashed'; readonly message: string };

function isFields(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextRecord(value: unknown): value is Readonly<Record<string, string>> {
  return isFields(value) && Object.values(value).every((entry) => typeof entry === 'string');
}

export function isHookThreadMessage(value: unknown): value is HookThreadMessage {
  if (!isFields(value)) {
    return false;
  }
  switch (value['kind']) {
    case 'loaded':
    case 'handed-back':
      return true;
    case 'load-failed':
    case 'crashed':
      return typeof value['message'] === 'string';
    case 'answered':
      return typeof value['stdout'] === 'string' && typeof value['stderr'] === 'string' && typeof value['exitCode'] === 'number';
    default:
      return false;
  }
}

export function isHookThreadRun(value: unknown): value is HookThreadRun {
  if (!isFields(value)) {
    return false;
  }
  const argv = value['argv'];
  return (
    Array.isArray(argv) &&
    argv.every((arg) => typeof arg === 'string') &&
    typeof value['stdin'] === 'string' &&
    typeof value['cwd'] === 'string' &&
    isTextRecord(value['env']) &&
    typeof value['callerPid'] === 'number' &&
    typeof value['parentPid'] === 'number' &&
    typeof value['script'] === 'string'
  );
}
