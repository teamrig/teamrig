/**
 * The tab's side of waking an idle session when work is handed to it. An idle session sees new work only at its
 * next prompt, so the plugin's mod (`hooks/register.ts`) runs a `WakeHand` in every interactive tab. Every
 * WAKE_TICK_MS while no turn runs, the hand asks the CLI (`hook wake-check`) when a file the CLI named changed (the
 * register's, for handed work, and the session's asks folder, for urgent and `inbox add --wake now` lines), when
 * the time the CLI named falls due (a batch of handed tasks), or RECHECK_MS after its last ask. The CLI decides,
 * under the session's own lock, and logs each wake with its cost (src/wake/decide.ts); the hand submits the prompt
 * it answers with `$.prompt.submit`, Claude Code's own call for a prompt, which starts a turn under the plugin's
 * name once the session is idle, and shows the cost in a toast. Nothing is typed into the terminal: the prompt box
 * and any draft in it stay as they were. A wake a prompt hook drops is logged through `hook wake-dropped`.
 *
 * The mod runs inside Claude Code without Node, so this file imports nothing at run time but look-schedule.ts, which
 * imports nothing: each compiles to a module the mod imports as it is.
 */

import { LookSchedule } from './look-schedule.ts';

/** How often the hand looks, while no turn runs; a look runs the CLI only when something may have changed. */
export const WAKE_TICK_MS = 15_000;
/** The longest the hand goes without asking the CLI, so a change of config or of the budget's quiet hours is seen. */
export const RECHECK_MS = 10 * 60_000;
/** How long one CLI run may take before it is stopped. */
export const WAKE_TIMEOUT_MS = 30_000;

/** The CLI's wake commands. */
export type WakeCommand = 'wake-check' | 'wake-dropped' | 'wake-lines';

/** The command line that runs the plugin's CLI for one wake command, given the plugin's folder. */
export function wakeCliArgv(pluginRoot: string, command: WakeCommand): readonly string[] {
  return ['node', `${pluginRoot}/dist/cli/main.js`, 'hook', command];
}

/** What a finished CLI run gave back. */
export interface WakeRun {
  readonly exitCode: number;
  readonly stdout: string;
}

/** What the mod gives the hand: Claude Code's own calls, so the hand itself is plain code. */
export interface WakeHandHost {
  /** The tab's Claude Code session id now (a /clear changes it). */
  sessionId(): Promise<string>;
  /** The folder the tab works in now. */
  cwd(): Promise<string>;
  /** The project root the tab started in. */
  root(): Promise<string>;
  /** Runs the plugin's CLI as `hook <command>` in `cwd`, `env` set over Claude Code's own; rejects when it cannot start. */
  cli(command: WakeCommand, stdin: string, env: Readonly<Record<string, string>>, cwd: string): Promise<WakeRun>;
  /**
   * When the file or folder last changed, in milliseconds since the epoch; undefined when it is missing. A folder
   * changes when a file is added to it or removed from it.
   */
  changedAt(path: string): Promise<number | undefined>;
  /** Submits a prompt as the plugin; resolves to the reason when Claude Code dropped it, else undefined. */
  submit(text: string): Promise<string | undefined>;
  /** Shows the person a toast. */
  toast(text: string): void;
  now(): number;
}

/** What `hook wake-check` answers (src/cli/commands/hook-wake.ts). */
export type WakeAnswer =
  | { readonly kind: 'wake'; readonly ids: readonly string[]; readonly text: string; readonly toast: string }
  | { readonly kind: 'wait'; readonly watch: readonly string[]; readonly asks?: string; readonly recheckAt: number | null }
  | { readonly kind: 'off'; readonly why: string };

/** What one tick did. */
export type WakeTick =
  /** The tick before still runs. */
  | { readonly kind: 'overlap' }
  /** A turn runs: the session is not idle. */
  | { readonly kind: 'busy' }
  /** A turn runs, and the CLI handed the lines of asks posted during it, held for the next tool call or the turn's end. */
  | { readonly kind: 'held' }
  /** Nothing changed since the last ask, and nothing falls due. */
  | { readonly kind: 'quiet' }
  /** The CLI saw nothing to wake for now; it names when to ask again, if it knows. */
  | { readonly kind: 'waiting'; readonly recheckAt: number | null }
  | { readonly kind: 'off'; readonly why: string }
  /** The wake prompt was submitted. */
  | { readonly kind: 'woke'; readonly ids: readonly string[] }
  /** Claude Code dropped the wake prompt; the drop was logged. */
  | { readonly kind: 'dropped'; readonly ids: readonly string[]; readonly reason: string }
  | { readonly kind: 'failed'; readonly error: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The CLI's answer; undefined for anything else. */
export function parseWakeAnswer(stdout: string): WakeAnswer | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { kind, ids, text, toast, watch, asks, recheckAt, why } = value;
  if (kind === 'wake' && isTextList(ids) && typeof text === 'string' && typeof toast === 'string') {
    return { kind, ids, text, toast };
  }
  if (kind === 'wait' && isTextList(watch) && (recheckAt === null || (typeof recheckAt === 'number' && Number.isFinite(recheckAt)))) {
    return typeof asks === 'string' ? { kind, watch, asks, recheckAt } : { kind, watch, recheckAt };
  }
  if (kind === 'off' && typeof why === 'string') {
    return { kind, why };
  }
  return undefined;
}

/** The lines `hook wake-lines` answers; undefined for none or anything else. */
export function parseWakeLines(stdout: string): string | undefined {
  try {
    const value: unknown = JSON.parse(stdout.trim());
    return isRecord(value) && typeof value['text'] === 'string' && value['text'] !== '' ? value['text'] : undefined;
  } catch {
    return undefined;
  }
}

/** The env a wake command's CLI run gets over the host's own: the session and project folder the hooks read. */
function wakeEnv(sessionId: string, root: string): Readonly<Record<string, string>> {
  return { CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_PROJECT_DIR: root };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class WakeHand {
  private readonly host: WakeHandHost;
  /** The turns running now, the main loop's and subagents' alike, by turn id. */
  private readonly turns = new Set<string>();
  private checking = false;
  private readonly looks: LookSchedule;
  /** The session's asks folder, as the CLI's last wait answer named it, with when it last changed as the hand saw it. */
  private asks: { readonly path: string; seenAt: number | undefined } | undefined;
  /** Lines of asks posted during a turn, already recorded as shown, for the main loop's next tool call (#2768). */
  private pending: string | undefined;

  constructor(host: WakeHandHost) {
    this.host = host;
    this.looks = new LookSchedule(RECHECK_MS, (path) => host.changedAt(path));
  }

  turnStarted(turnId: string): void {
    this.turns.add(turnId);
  }

  /** Whether the session is idle now that the turn ended; the mod then calls `flush`. */
  turnEnded(turnId: string): boolean {
    this.turns.delete(turnId);
    return this.turns.size === 0;
  }

  /**
   * The held lines, for the main loop's tool call that just ended, to hand the model with its result; they are taken,
   * so each goes once. Undefined when none is held.
   */
  takeLines(): string | undefined {
    const lines = this.pending;
    this.pending = undefined;
    return lines;
  }

  /**
   * Once the turn ended with lines still held (no tool call came after they were handed), submits them as the plugin's
   * prompt: they are recorded as shown, so no wake check would quote them. A dropped prompt keeps them held.
   */
  async flush(): Promise<WakeTick> {
    if (this.turns.size > 0 || this.pending === undefined) {
      return { kind: 'quiet' };
    }
    const lines = this.pending;
    this.pending = undefined;
    const reason = await this.host.submit(lines).catch((error: unknown) => messageOf(error));
    if (reason !== undefined) {
      this.pending = this.pending === undefined ? lines : `${lines}\n\n${this.pending}`;
      return { kind: 'dropped', ids: [], reason };
    }
    return { kind: 'woke', ids: [] };
  }

  /**
   * One look; never rejects. An idle tab with lines still held submits them first: a dropped prompt kept them, or a
   * busy look handed them after the turn's end had flushed; either way no tool call or turn end may come to take them.
   */
  async tick(): Promise<WakeTick> {
    if (this.checking) {
      return { kind: 'overlap' };
    }
    this.checking = true;
    try {
      if (this.turns.size > 0) {
        return await this.busyLook();
      }
      return this.pending === undefined ? await this.step() : await this.flush();
    } catch (error) {
      return { kind: 'failed', error: messageOf(error) };
    } finally {
      this.checking = false;
    }
  }

  /**
   * A look while a turn runs (#2768): only when the asks folder changed since the hand last saw it, the CLI hands the
   * lines a tool-end hook would show, and the hand holds them for the main loop's next tool call. A tool-end hook is a
   * process per tool end that a loaded host can time out and drop; this run has the hand's own budget and runs beside
   * the turn. While nothing is posted a busy look is one stat of one folder, no process.
   */
  private async busyLook(): Promise<WakeTick> {
    const asks = this.asks;
    if (asks === undefined) {
      return { kind: 'busy' };
    }
    const changedAt = await this.host.changedAt(asks.path);
    if (changedAt === undefined || (asks.seenAt !== undefined && changedAt <= asks.seenAt)) {
      return { kind: 'busy' };
    }
    asks.seenAt = changedAt;
    const [sessionId, cwd, root] = await Promise.all([this.host.sessionId(), this.host.cwd(), this.host.root()]);
    const env = wakeEnv(sessionId, root);
    const run = await this.host.cli('wake-lines', JSON.stringify({ session_id: sessionId, cwd }), env, cwd);
    if (run.exitCode !== 0) {
      return { kind: 'failed', error: `hook wake-lines exited ${run.exitCode}: ${run.stdout.trim().slice(0, 200)}` };
    }
    const lines = parseWakeLines(run.stdout);
    if (lines === undefined) {
      return { kind: 'busy' };
    }
    this.pending = this.pending === undefined ? lines : `${this.pending}\n\n${lines}`;
    return { kind: 'held' };
  }

  private async step(): Promise<WakeTick> {
    if (!(await this.looks.due(this.host.now()))) {
      return { kind: 'quiet' };
    }
    const [sessionId, cwd, root] = await Promise.all([this.host.sessionId(), this.host.cwd(), this.host.root()]);
    const env = wakeEnv(sessionId, root);
    const run = await this.host.cli('wake-check', JSON.stringify({ session_id: sessionId, cwd }), env, cwd);
    const answer = run.exitCode === 0 ? parseWakeAnswer(run.stdout) : undefined;
    if (answer === undefined) {
      return { kind: 'failed', error: `hook wake-check exited ${run.exitCode}: ${run.stdout.trim().slice(0, 200)}` };
    }
    if (answer.kind === 'off') {
      return answer;
    }
    if (answer.kind === 'wait') {
      this.looks.waitFor(answer.watch, answer.recheckAt);
      // Seen as of this answer: an ask posted from here on, while a turn runs, is handed at its next tool call.
      this.asks = answer.asks === undefined ? undefined : { path: answer.asks, seenAt: await this.host.changedAt(answer.asks) };
      return { kind: 'waiting', recheckAt: answer.recheckAt };
    }
    if (!this.looks.watching) {
      // Woken before the CLI named its file (a reload kept the tab's state): ask again at the next idle look.
      this.looks.askAgain();
    }
    const reason = await this.host.submit(answer.text);
    if (reason !== undefined) {
      await this.host.cli('wake-dropped', JSON.stringify({ session_id: sessionId, cwd, reason }), env, cwd);
      return { kind: 'dropped', ids: answer.ids, reason };
    }
    this.host.toast(answer.toast);
    return { kind: 'woke', ids: answer.ids };
  }
}
