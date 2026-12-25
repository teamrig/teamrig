/**
 * Starts a hidden program's launcher under a limit. On Windows a launcher was found suspended since its creation (one
 * thread, no processor time): it never ran, so its close never came and its caller waited for good (T7981). A launcher
 * therefore writes a word on its stdout before it does anything else, and one that has not within the limit is ended
 * and started once more.
 */

/** One of a launcher's output pipes. */
export interface LauncherPipe {
  setEncoding(encoding: 'utf8'): unknown;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  destroy(): unknown;
}

/** What is used of a launcher's child process. */
export interface HiddenLauncher {
  readonly stdout: LauncherPipe;
  readonly stderr: LauncherPipe;
  kill(signal: 'SIGKILL'): boolean;
  unref(): void;
  once(event: 'error', listener: (error: Error) => void): unknown;
  once(event: 'close', listener: (code: number | null) => void): unknown;
}

/** How a launcher ended: by itself, with its exit code and error output, or not, with why in words. */
export type HiddenLaunchEnd =
  | { readonly kind: 'closed'; readonly code: number | null; readonly stderr: string }
  | { readonly kind: 'failed'; readonly error: string };

/** One try's end; `silent`: it was ended before its first word, so it did nothing and may be tried again. */
type TryEnd = HiddenLaunchEnd | { readonly kind: 'silent' };

/**
 * How long a launcher may take to its first word, before `scaledLimitMs`: past the 10.8 s a loaded host once took for
 * `node -e ''` (T7287), and short enough that two tries end within the 60 s most hooks have.
 */
export const HIDDEN_BEGIN_MS = 15_000;

/** A silent launcher is started this many times in all. */
const TRIES = 2;
/** The most of a launcher's error output that is kept. */
const STDERR_MAX = 600;
const MS_PER_SECOND = 1000;

/** One launcher, from its start to its end. The limit is off from its first word on. */
function launchOnce(start: () => HiddenLauncher, beginMs: number): Promise<TryEnd> {
  return new Promise((resolve, reject) => {
    const launcher = start();
    const limit = `${beginMs / MS_PER_SECOND} s`;
    let began = false;
    let ended = false;
    let stderr = '';
    let timer = setTimeout(() => {
      ended = true;
      // A launcher that cannot be ended may still run its program, so it is left alone and never tried again.
      timer = setTimeout(() => {
        launcher.stdout.destroy();
        launcher.stderr.destroy();
        launcher.unref();
        resolve({ kind: 'failed', error: `its launcher did not begin within ${limit} and could not be ended` });
      }, beginMs);
      launcher.kill('SIGKILL');
    }, beginMs);
    launcher.stdout.setEncoding('utf8');
    launcher.stdout.on('data', () => {
      began = true;
      if (!ended) {
        clearTimeout(timer);
      }
    });
    launcher.stderr.setEncoding('utf8');
    launcher.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(0, STDERR_MAX);
    });
    launcher.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    launcher.once('close', (code) => {
      clearTimeout(timer);
      if (!ended || code === 0) {
        resolve({ kind: 'closed', code, stderr });
      } else if (began) {
        // Its word came as it was being ended: the program may run, and a second try could run it twice.
        resolve({ kind: 'failed', error: `its launcher began only after ${limit}, as it was being ended, so the program may or may not run` });
      } else {
        resolve({ kind: 'silent' });
      }
    });
  });
}

/**
 * Runs the launcher `start` starts until it ends, a second one when the first never began. Rejects with the error of a
 * launcher that could not be started at all.
 */
export async function launchHidden(start: () => HiddenLauncher, beginMs: number): Promise<HiddenLaunchEnd> {
  for (let tries = 0; tries < TRIES; tries += 1) {
    const end = await launchOnce(start, beginMs);
    if (end.kind !== 'silent') {
      return end;
    }
  }
  return { kind: 'failed', error: `its launcher did not begin within ${beginMs / MS_PER_SECOND} s, ${TRIES} times, and was ended each time` };
}
