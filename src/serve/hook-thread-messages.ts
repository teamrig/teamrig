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
  /** When the run's client stops waiting, in milliseconds since the epoch (`HookCall.waitsUntil`). */
  readonly waitsUntil: number;
  readonly script: string;
  /** The run's own flag from {@link clientLeftFlag}, which the server raises while the thread is busy with the run. */
  readonly clientLeft: SharedArrayBuffer;
}

/**
 * A fresh flag, down, that says a run's client is gone. Memory both threads share and no message: a thread handles a
 * message only once the code it is running gives way, which may be after its write.
 */
export function clientLeftFlag(): SharedArrayBuffer {
  return new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
}

/** Raises a run's flag; it never goes down again, as the next run gets its own. */
export function raiseClientLeft(flag: SharedArrayBuffer): void {
  Atomics.store(new Int32Array(flag), 0, 1);
}

export function hasClientLeft(flag: SharedArrayBuffer): boolean {
  return Atomics.load(new Int32Array(flag), 0) !== 0;
}

/**
 * What a thread tells the server: loaded or load-failed once, then per run its whole output, that it handed the run
 * back to its caller (before an act that happens only once, or as the caller no longer waits), or that it crashed.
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

function isClientLeftFlag(value: unknown): value is SharedArrayBuffer {
  return value instanceof SharedArrayBuffer && value.byteLength === Int32Array.BYTES_PER_ELEMENT;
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
    typeof value['waitsUntil'] === 'number' &&
    typeof value['script'] === 'string' &&
    isClientLeftFlag(value['clientLeft'])
  );
}
