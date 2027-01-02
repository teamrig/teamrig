import { execFile, spawnSync } from 'node:child_process';

/** The git commands the repo tooling needs. Implemented by `createGit`, faked in tests. */
export interface Git {
  /** Runs git and returns stdout as UTF-8 text. Rejects with `GitError` on a non-zero exit. */
  text(args: readonly string[]): Promise<string>;
  /** Runs git and returns raw stdout, for blobs that may be binary. */
  bytes(args: readonly string[]): Promise<Buffer>;
}

/**
 * How many of a failed git's last stdout lines its error names. Git passes a hook's stdout through as its own, and
 * the pre-push hook's local gate ends there with its reason: the failing check's lines, then `local checks: REFUSED`.
 */
export const STDOUT_TAIL_LINES = 40;

/** The last `count` lines of `text` once its trailing blank space is dropped, or '' when nothing else is left. */
function lastLines(text: string, count: number): string {
  const kept = text.trimEnd();
  return kept === '' ? '' : kept.split(/\r?\n/).slice(-count).join('\n');
}

export class GitError extends Error {
  readonly args: readonly string[];
  readonly stderr: string;
  /** The last STDOUT_TAIL_LINES lines git printed on stdout before it failed, where a hook's reason lands. */
  readonly stdoutTail: string;

  constructor(args: readonly string[], stderr: string, cause: unknown, stdout = '') {
    const stdoutTail = lastLines(stdout, STDOUT_TAIL_LINES);
    super(`git ${args.join(' ')} failed: ${stderr.trim() || String(cause)}${stdoutTail === '' ? '' : `\n${stdoutTail}`}`, { cause });
    this.name = 'GitError';
    this.args = args;
    this.stderr = stderr;
    this.stdoutTail = stdoutTail;
  }
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** An async git in `cwd`, run with `env` when given (a spec's isolated config), else this process's environment. */
export function createGit(cwd: string, env?: Readonly<Record<string, string>>): Git {
  const run = (args: readonly string[]): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      execFile(
        'git',
        [...args],
        { cwd, encoding: 'buffer', maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, ...(env === undefined ? {} : { env }) },
        (error, stdout, stderr) => {
          if (error) {
            reject(new GitError(args, stderr.toString('utf8'), error, stdout.toString('utf8')));
            return;
          }
          resolve(stdout);
        },
      );
    });
  return {
    text: async (args) => (await run(args)).toString('utf8'),
    bytes: run,
  };
}

/**
 * A synchronous git in `cwd` that returns stdout as UTF-8 text and throws when git fails, for the ship and merge
 * tools. Its buffer is bounded as `createGit`'s: a push runs the pre-push hook, whose local gate prints far past
 * Node's default 1 MiB, and git ended with ENOBUFS (T3012). A failure throws a `GitError` that names the tail of
 * that stdout, since the gate's reason prints there and Node's own error names only stderr (T4130).
 *
 * Run by `spawnSync`, not `execFileSync`: the latter copies git's stderr to this process's stderr even when git fails,
 * so a caller that handles a failure (a probe for origin/HEAD in a checkout with none) still printed git's fatal line
 * (T7253). A success passes git's stderr on as before; a failure carries it only on the `GitError`, whose message
 * names it.
 */
export function gitSyncIn(cwd: string, env?: Readonly<Record<string, string>>): (args: readonly string[], input?: string) => string {
  return (args, input) => runSync(cwd, env, args, 'pipe', input).toString('utf8');
}

/**
 * `gitSyncIn` for a diff that is hashed or compared: it returns stdout byte for byte. Read as UTF-8, every byte outside
 * it turns into the same U+FFFD, so two contents that differ only there read alike (T8325).
 */
export function gitBytesIn(cwd: string, env?: Readonly<Record<string, string>>): (args: readonly string[], input?: string) => Buffer {
  return (args, input) => runSync(cwd, env, args, 'pipe', input);
}

/**
 * `gitSyncIn` for the tools whose pushes run a long pre-push gate: a push writes its stdout, which is the hook's,
 * straight to this process's as it is printed, and returns ''. Held until git exits, a slow gate read as a hang and a
 * merge killed at its cap lost every line of it (T7856). A refused push's `GitError` so carries no stdout tail: the
 * gate's reason stands in the output right above it. Every other command is captured, as its caller reads it.
 */
export function gitWithLivePushIn(cwd: string, env?: Readonly<Record<string, string>>): (args: readonly string[], input?: string) => string {
  return (args, input) => runSync(cwd, env, args, args[0] === 'push' ? 'inherit' : 'pipe', input).toString('utf8');
}

/** Runs git to its end with its stdout captured ('pipe') or shown as it comes ('inherit', which returns no byte), and `input` as its stdin. */
function runSync(cwd: string, env: Readonly<Record<string, string>> | undefined, args: readonly string[], stdout: 'pipe' | 'inherit', input?: string): Buffer {
  const run = spawnSync('git', [...args], {
    cwd,
    encoding: 'buffer',
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
    stdio: ['pipe', stdout, 'pipe'],
    // As bytes: Node would encode a string by `encoding`, and 'buffer' names no text encoding, so it throws.
    ...(input === undefined ? {} : { input: Buffer.from(input, 'utf8') }),
    ...(env === undefined ? {} : { env }),
  });
  // Node types an inherited stdout, and both of a git that never started, as bytes, yet answers null for them.
  const printed = run.stdout ?? Buffer.alloc(0);
  const stderr = (run.stderr ?? Buffer.alloc(0)).toString('utf8');
  if (run.error !== undefined) throw new GitError(args, stderr, run.error, printed.toString('utf8'));
  if (run.status !== 0) {
    const ended = run.status === null ? `signal ${String(run.signal)}` : `exit code ${run.status}`;
    throw new GitError(args, stderr, new Error(`git ${args.join(' ')} ended with ${ended}`), printed.toString('utf8'));
  }
  if (stderr !== '') process.stderr.write(stderr);
  return printed;
}
