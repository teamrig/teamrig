import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveKitHome, type Env } from '../core/home.ts';

/** How long a hook's process runs before it is recorded: a hook under it writes nothing, so a quick one costs no write. */
export const SLOW_HOOK_MARK_MS = 3_000;

/** The size past which the record moves to its `.old` file, over the one before it, so the two never grow past twice this. */
export const SLOW_HOOK_LOG_BYTES = 256 * 1024;

export const SLOW_HOOK_VERSION = 1;

/** A word a hook line may name its hook or host by; anything else is left out of the record. */
const PLAIN_WORD = /^[a-z][a-z0-9-]{0,63}$/;

/** The kit home's record of the hooks that ran past the mark, and the file it moves to when it is full. */
export function slowHookLogs(kitHome: string): { readonly live: string; readonly old: string } {
  const live = join(kitHome, 'hooks', 'slow.jsonl');
  return { live, old: `${live}.old` };
}

/** The synchronous file calls the record is written with: an `exit` listener's asynchronous work never runs. */
export interface SlowHookFiles {
  append(path: string, text: string): void;
  makeFolder(path: string): void;
  /** The file's size in bytes; 0 when it does not exist. */
  size(path: string): number;
  rename(from: string, to: string): void;
}

export const nodeSlowHookFiles: SlowHookFiles = {
  append: (path, text) => appendFileSync(path, text),
  makeFolder: (path) => mkdirSync(path),
  size: (path) => statSync(path, { throwIfNoEntry: false })?.size ?? 0,
  rename: (from, to) => renameSync(from, to),
};

/** What the record needs of the hook's own process. */
export interface SlowHookDeps {
  readonly process: {
    on(event: 'exit', listener: () => void): unknown;
    readonly pid: number;
    readonly env: Env;
  };
  /** Node.js's `performance`: `now` counts from the process's start, so the time Node.js took to start counts too. */
  readonly clock: { readonly timeOrigin: number; now(): number };
  readonly setTimeout: (fire: () => void, ms: number) => { unref(): unknown };
  readonly homedir: () => string;
}

function plainWord(word: string | undefined): string | undefined {
  return word !== undefined && PLAIN_WORD.test(word) ? word : undefined;
}

function hostOf(argv: readonly string[]): string | undefined {
  const flag = argv.indexOf('--host');
  return flag === -1 ? undefined : plainWord(argv[flag + 1]);
}

/**
 * Records a hook run that takes long (T8047), for `check` and `doctor` to name (hook-slow-check.ts): one line once the
 * process is SLOW_HOOK_MARK_MS old, a second when it ends. The AI CLI kills a hook at its time limit and drops what it
 * printed, and a killed process writes no end, so a first line with no second is a run that never finished. It is
 * armed by the entry scripts and not by the hook command, as most of a slow hook's time is the load of the CLI, which a
 * hook cut early never gets past. Work that holds the event loop delays the first line: the end writes both, and a run
 * killed during such work goes unrecorded.
 *
 * It is a diagnostic: no failure of it reaches the hook, its answer or its exit code.
 */
export function watchSlowHook(argv: readonly string[], deps: SlowHookDeps, files: SlowHookFiles = nodeSlowHookFiles): void {
  const hook = argv[0] === 'hook' ? plainWord(argv[1]) : undefined;
  if (hook === undefined) {
    return;
  }
  const { process: own, clock } = deps;
  const startedAt = Math.round(clock.timeOrigin);
  const id = `${own.pid}-${startedAt}`;
  let begun = false;
  const begin = (): void => {
    if (!begun) {
      begun = true;
      const host = hostOf(argv);
      record({ v: SLOW_HOOK_VERSION, id, hook, ...(host === undefined ? {} : { host }), at: new Date(startedAt).toISOString() });
    }
  };
  const record = (line: Readonly<Record<string, string | number>>): void => {
    try {
      appendBounded(files, slowHookLogs(resolveKitHome(own.env, deps.homedir())), `${JSON.stringify(line)}\n`);
    } catch {
      // A record that cannot be written is lost, never the hook's answer.
    }
  };
  own.on('exit', () => {
    const ms = Math.round(clock.now());
    if (begun || ms >= SLOW_HOOK_MARK_MS) {
      begin();
      record({ v: SLOW_HOOK_VERSION, id, end: new Date(startedAt + ms).toISOString(), ms });
    }
  });
  deps.setTimeout(begin, Math.max(0, SLOW_HOOK_MARK_MS - clock.now())).unref();
}

/** Appends one line, the full file first moved aside. Two hooks moving it at once may lose the older one's lines. */
function appendBounded(files: SlowHookFiles, logs: { readonly live: string; readonly old: string }, text: string): void {
  if (files.size(logs.live) >= SLOW_HOOK_LOG_BYTES) {
    files.rename(logs.live, logs.old);
  }
  try {
    files.append(logs.live, text);
  } catch {
    // The first record makes the folder, but never the kit home: without one, teamrig is not set up here.
    files.makeFolder(dirname(logs.live));
    files.append(logs.live, text);
  }
}
