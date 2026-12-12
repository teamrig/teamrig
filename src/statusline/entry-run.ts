import type { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { errorMessage } from '../core/guards.ts';
import { statusLineFromContext, type EntryAnswer, type EntryDeps } from './entry.ts';

/**
 * What the status line's entry script runs on (T6808): its stdin, the lean entry's dependencies, its stdout and stderr,
 * and the full `teamrig statusline` command, run in the same process when the lean entry cannot answer.
 */
export interface EntryIo {
  readonly readStdin: () => Promise<string>;
  /** Built only once the arguments are ones the lean entry answers, so a run that goes to the full command loads no host twice. */
  readonly deps: () => Promise<EntryDeps>;
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  /** Runs `teamrig <argv>` with `input` for its stdin. */
  readonly runFull: (argv: readonly string[], input: string) => Promise<void>;
}

/** A stream the entry writes to, as Node's process.stdout and process.stderr are. */
export interface EntryWritable {
  write(text: string): unknown;
}

/** The entry's stdin, stdout and stderr: all of stdin read as text, and each output written as given. */
export function streamEntryIo(stdin: Readable, stdout: EntryWritable, stderr: EntryWritable): Pick<EntryIo, 'readStdin' | 'write' | 'writeError'> {
  return {
    readStdin: () => text(stdin),
    write: (line) => {
      stdout.write(line);
    },
    writeError: (line) => {
      stderr.write(line);
    },
  };
}

const SLOW: EntryAnswer = { kind: 'slow' };

/** The lean entry's answer, or `slow` when it throws: the full command then answers, and words any failure it meets. */
async function leanAnswer(io: EntryIo, input: string, pass: boolean): Promise<EntryAnswer> {
  try {
    return await statusLineFromContext(await io.deps(), input, pass);
  } catch {
    return SLOW;
  }
}

/**
 * Runs the status line for `argv`, the arguments after the entry script: the lean entry answers a bare run or
 * `--pass` from the session's kept context, and the full command answers everything else, any other argument
 * included, so its usage error stays the command's own. It never rejects: a failure is a line on stderr, as the
 * launcher reads a failed entry as one it lacks and would run the full command a second time.
 */
export async function runStatusLineEntry(argv: readonly string[], io: EntryIo): Promise<void> {
  try {
    await answerEntry(argv, io);
  } catch (error) {
    io.writeError(`teamrig statusline: ${errorMessage(error)}\n`);
  }
}

async function answerEntry(argv: readonly string[], io: EntryIo): Promise<void> {
  const input = await io.readStdin();
  const pass = argv.length === 1 && argv[0] === '--pass';
  const answer = argv.length === 0 || pass ? await leanAnswer(io, input, pass) : SLOW;
  if (answer.kind === 'slow') {
    await io.runFull(['statusline', ...argv], input);
    return;
  }
  io.write(`${answer.stdout}\n`);
  for (const line of answer.stderr) {
    io.writeError(`${line}\n`);
  }
}
