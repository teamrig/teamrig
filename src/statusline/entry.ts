import { storeSnapshot } from '../budget/snapshot-save.ts';
import { effortOfStatus, snapshotOfStatus, statusLineText } from '../budget/snapshot.ts';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { StatusLine } from '../ports/host/status-line.ts';
import { isUnsupported, type Unsupported } from '../ports/host/unsupported.ts';
import type { UsageMeter } from '../ports/host/usage-meter.ts';
import { contextPathOf, isContextFresh, parseContext, type StatusLineContext } from './context.ts';
import type { Checkout } from './head-file.ts';
import { pacePctOf, statusLineView } from './view.ts';

/**
 * The status line's lean entry (T6808): a refresh shown from the context the full `teamrig statusline` kept, without
 * opening the team, so most refreshes load a fraction of the CLI. It answers `slow` whenever only the full command can
 * answer the same (an unsupported host, an input it cannot read, no context or a stale one), and its caller then runs
 * that command; otherwise it saves the snapshot and prints the line exactly as the command does.
 */

/** The host ports the entry reads the status input with, and the host's name for a line with no model. */
export interface EntryHost {
  readonly name: string | undefined;
  readonly statusLine: StatusLine | Unsupported;
  readonly usage: UsageMeter | undefined;
}

/** What the entry runs on: the files, the clock, the kit home, the folder it runs in, the checkout reader and the host. */
export interface EntryDeps {
  readonly files: Files;
  readonly now: () => number;
  readonly kitHome: string;
  /** The folder the status line runs in, for an input whose `cwd` is empty, as the command's `runtime.cwd`. */
  readonly cwd: string;
  readonly checkout: Checkout;
  readonly host: EntryHost;
}

/** The entry's answer: the line it printed and its warnings, or `slow` for the full command to answer instead. */
export type EntryAnswer = { readonly kind: 'shown'; readonly stdout: string; readonly stderr: readonly string[] } | { readonly kind: 'slow' };

const SLOW: EntryAnswer = { kind: 'slow' };

/** The command name the entry's warnings go under, the same as the full command's so a reader sees one status line. */
const WHO = 'teamrig statusline';

/** The session's kept context when it still holds for a refresh in `cwd` at `now`; undefined for none, a broken one, a stale one or a failed read. */
async function freshContext(deps: EntryDeps, sessionId: string, cwd: string, now: number): Promise<StatusLineContext | undefined> {
  try {
    const text = await deps.files.read(contextPathOf(deps.kitHome, sessionId));
    const context = text === undefined ? undefined : parseContext(text);
    return context !== undefined && (await isContextFresh(deps.files, context, cwd, now)) ? context : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Shows the status line for status input `input` from the session's kept context, `--pass` printing the input again
 * instead, as `statusline` in cli/commands/budget.ts does; `slow` when that context is missing or no longer holds.
 */
export async function statusLineFromContext(deps: EntryDeps, input: string, pass: boolean): Promise<EntryAnswer> {
  const { statusLine, usage } = deps.host;
  if (isUnsupported(statusLine)) {
    return SLOW;
  }
  const now = deps.now();
  const snapshot = snapshotOfStatus({ statusLine, usage }, input, now);
  if (snapshot === undefined) {
    return SLOW;
  }
  const context = await freshContext(deps, snapshot.sessionId, snapshot.cwd, now);
  if (context === undefined) {
    return SLOW;
  }
  const stderr: string[] = [];
  const warn = (line: string): void => {
    stderr.push(line);
  };
  try {
    await storeSnapshot({ files: deps.files, now: deps.now, warn }, context.snapshotDir, snapshot, WHO);
  } catch (error) {
    warn(`${WHO}: the snapshot was not saved: ${errorMessage(error)}`);
  }
  if (pass) {
    return { kind: 'shown', stdout: input.replace(/\r?\n$/, ''), stderr };
  }
  const dir = snapshot.cwd === '' ? deps.cwd : snapshot.cwd;
  const pacePct = await pacePctOf(deps.files, warn, deps.now(), snapshot, context.show, context.pace);
  const reading = { host: deps.host.name, effort: effortOfStatus(statusLine, input), pacePct, meeting: context.meeting, rush: context.rush };
  return { kind: 'shown', stdout: statusLineText(snapshot, statusLineView(deps.checkout, dir, context.show, reading)), stderr };
}
