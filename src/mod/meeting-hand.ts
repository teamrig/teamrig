/**
 * The tab's side of a scheduled meeting's notification (T1358). Nothing runs at a meeting's time unless something
 * looks, so the plugin's mod (`hooks/register.ts`) runs a `MeetingHand` in every interactive tab. Every
 * MEETING_TICK_MS, a turn running or not, the hand asks the CLI (`hook meeting-due`) when the meetings file the CLI
 * named changed, when the time the CLI named came, or MEETING_RECHECK_MS after its last ask. The CLI marks each
 * meeting's notice stage due (before, at the slot, missed; T2405) as sent under the meetings lock, so one tab of the
 * team sends it, and starts its OS notification; the hand shows each notice it sent in the tab as a toast as well, a
 * missed one staying the longest the engine shows a toast. Nothing is typed into the terminal.
 *
 * The same answer names the clash of a booked meeting whose slot came while another meeting is on in the tree
 * (T6141): the owner meets one at a time, so the band above the prompt names both, with Remind in N (`meeting move
 * <id> --in <N>`) where the tab's session may move the meeting and End X, start Y (`meeting start <id> --switch`)
 * where a switch from this tab ends every live one. A press runs its line through `/teamrig` as the person's own
 * (origin `band`), shows what it printed as a toast and asks the CLI again at the next look; the band goes once the
 * CLI names no clash.
 *
 * The mod runs inside Claude Code without Node, so this file imports nothing at run time but look-schedule.ts.
 */

import { LookSchedule } from './look-schedule.ts';

/** How often the hand looks; a look runs the CLI only when something may have changed. */
export const MEETING_TICK_MS = 30_000;
/** The longest the hand goes without asking the CLI, so a change the file does not show (a tab now a team's) is seen. */
export const MEETING_RECHECK_MS = 10 * 60_000;
/** How long one CLI run may take before it is stopped. */
export const MEETING_TIMEOUT_MS = 30_000;

/** The longest Claude Code shows a toast: its `ui.toast` drops one whose timeoutMs is over this (the engine's host check). */
export const TOAST_MAX_MS = 60_000;

/** The command line that runs the plugin's CLI as `hook meeting-due`, given the plugin's folder. */
export function meetingCliArgv(pluginRoot: string): readonly string[] {
  return ['node', `${pluginRoot}/dist/cli/main.js`, 'hook', 'meeting-due'];
}

/**
 * A notification the CLI sent (src/meeting/notify.ts MeetingNotice): its stage (before, start or missed, T2405) and
 * how long the tab's toast stays, null for Claude Code's default. The stage is plain text here, so the mod imports
 * nothing of the CLI's at run time.
 */
export interface MeetingNotice {
  readonly id: string;
  readonly stage: string;
  readonly title: string;
  readonly text: string;
  readonly stayMs: number | null;
}

/**
 * A meeting at its slot while another is on (src/meeting/clash.ts MeetingClash): the meeting, the live ones, the tab's
 * session the band's lines name, whether it may move the meeting, whether a switch from it ends every live one, and
 * who ends those it cannot (null when it can).
 */
export interface MeetingClash {
  readonly id: string;
  readonly about: string;
  readonly onNow: readonly string[];
  readonly session: string;
  readonly canMove: boolean;
  readonly switchable: boolean;
  readonly held: string | null;
}

/** What `hook meeting-due` answers (src/cli/commands/hook-meeting-due.ts); a CLI older than T6141 names no clash. */
export type MeetingDueAnswer =
  | {
      readonly kind: 'due';
      readonly notices: readonly MeetingNotice[];
      readonly clash: MeetingClash | null;
      readonly watch: readonly string[];
      readonly recheckAt: number | null;
    }
  | { readonly kind: 'off'; readonly why: string };

/** The minutes the band's Remind buttons move a meeting by. */
export const REMIND_MINUTES: readonly number[] = [5, 15, 30];

/** One of the clash band's buttons: its key, its label and the `/teamrig` line a press runs. */
export interface ClashButton {
  readonly key: string;
  readonly label: string;
  readonly args: string;
}

/** What a press of a clash band's button did. */
export type ClashAction =
  /** No clash is shown, or a press still runs. */
  | { readonly kind: 'idle' }
  /** The line ran; `text` is what the tab showed. */
  | { readonly kind: 'ran'; readonly args: string; readonly text: string }
  | { readonly kind: 'failed'; readonly error: string };

/** What a finished CLI run gave back. */
export interface MeetingRun {
  readonly exitCode: number;
  readonly stdout: string;
}

/** What the mod gives the hand: Claude Code's own calls, so the hand itself is plain code. */
export interface MeetingHandHost {
  /** The tab's Claude Code session id now (a /clear changes it). */
  sessionId(): Promise<string>;
  /** The folder the tab works in now. */
  cwd(): Promise<string>;
  /** The project root the tab started in. */
  root(): Promise<string>;
  /** Runs `hook meeting-due` in `cwd`, `env` set over Claude Code's own; rejects when it cannot start. */
  cli(stdin: string, env: Readonly<Record<string, string>>, cwd: string): Promise<MeetingRun>;
  /** When the file last changed, epoch ms; undefined when it is missing. */
  changedAt(path: string): Promise<number | undefined>;
  /** Shows the person a toast for stayMs, or Claude Code's default time when null. */
  toast(text: string, stayMs: number | null): void;
  /** Redraws the band: what view() gives changed. */
  changed(): void;
  /** Runs a `/teamrig` line as the person's press in the band; resolves to what the tab shows of it. */
  act(args: string): Promise<string>;
  now(): number;
}

/** What one tick did. */
export type MeetingTick =
  /** The tick before still runs. */
  | { readonly kind: 'overlap' }
  /** Nothing changed since the last ask, and nothing falls due. */
  | { readonly kind: 'quiet' }
  /** The CLI sent nothing now; it names when to ask again, if it knows. */
  | { readonly kind: 'waiting'; readonly recheckAt: number | null }
  | { readonly kind: 'off'; readonly why: string }
  /** The CLI sent these meetings' notifications, and the tab showed each. */
  | { readonly kind: 'notified'; readonly ids: readonly string[] }
  | { readonly kind: 'failed'; readonly error: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function noticeOf(value: unknown): MeetingNotice | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { id, title, text } = value;
  if (typeof id !== 'string' || typeof title !== 'string' || typeof text !== 'string') {
    return undefined;
  }
  const stage = stageOf(value['stage']);
  const stayMs = stayOf(value['stayMs']);
  return stage === undefined || stayMs === undefined ? undefined : { id, stage, title, text, stayMs };
}

/** A notice's stage; a CLI older than the stages (T2405) sends none, and its only notice was the one at the slot. */
function stageOf(value: unknown): string | undefined {
  if (value === undefined) {
    return 'start';
  }
  return typeof value === 'string' ? value : undefined;
}

/** How long a toast stays; an older CLI sends none, so the toast keeps Claude Code's default. */
function stayOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function noticesOf(value: unknown): readonly MeetingNotice[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const notices = value.flatMap((item) => {
    const notice = noticeOf(item);
    return notice === undefined ? [] : [notice];
  });
  return notices.length === value.length ? notices : undefined;
}

/** An answer's clash: null for none, and for a CLI older than T6141 that names none; undefined when malformed. */
function clashAnswerOf(value: unknown): MeetingClash | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { id, about, onNow, session, canMove, switchable, held } = value;
  return typeof id === 'string' &&
    typeof about === 'string' &&
    isTextList(onNow) &&
    typeof session === 'string' &&
    typeof canMove === 'boolean' &&
    typeof switchable === 'boolean' &&
    (held === null || typeof held === 'string')
    ? { id, about, onNow, session, canMove, switchable, held }
    : undefined;
}

/** The live meetings a clash names, as one phrase. */
function onNowOf(clash: MeetingClash): string {
  return clash.onNow.join(', ');
}

/**
 * The clash band's line: the meeting due and what is on; with no button, who acts instead; with Remind but no
 * switch, who ends the live meetings this tab cannot.
 */
export function clashLine(clash: MeetingClash): string {
  const due = `Meeting ${clash.id} (${clash.about}) is due, but ${onNowOf(clash)} is on.`;
  if (clash.switchable) {
    return due;
  }
  const held = clash.held === null ? '' : ` Ends only by: ${clash.held}.`;
  return clash.canMove ? `${due}${held}` : `${due} The lead's tab, or the tab of the session it meets, moves or switches it.${held}`;
}

/** The clash band's buttons: Remind in N where the tab's session may move the meeting, then the switch where it ends every live one. */
export function clashButtons(clash: MeetingClash): readonly ClashButton[] {
  const remind = clash.canMove
    ? REMIND_MINUTES.map((minutes) => ({
        key: `meeting-remind-${minutes}`,
        label: `Remind in ${minutes}m`,
        args: `meeting move ${clash.id} --in ${minutes} --session ${clash.session}`,
      }))
    : [];
  const ended = clash.onNow.length === 1 ? clash.onNow.join('') : 'the meetings on';
  const switchTo = clash.switchable
    ? [{ key: 'meeting-switch', label: `End ${ended}, start ${clash.id}`, args: `meeting start ${clash.id} --switch --session ${clash.session}` }]
    : [];
  return [...remind, ...switchTo];
}

/** Whether two clashes draw the same band. */
export function sameClash(a: MeetingClash | null, b: MeetingClash | null | undefined): boolean {
  if (a === null || b === null || b === undefined) {
    return a === b;
  }
  const buttons = (clash: MeetingClash): string => clashButtons(clash).map((button) => button.args).join('\n');
  return clashLine(a) === clashLine(b) && buttons(a) === buttons(b);
}

/** The CLI's answer; undefined for anything else. */
export function parseMeetingDueAnswer(stdout: string): MeetingDueAnswer | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { kind, watch, recheckAt, why } = value;
  const notices = noticesOf(value['notices']);
  const clash = clashAnswerOf(value['clash']);
  if (
    kind === 'due' &&
    notices !== undefined &&
    clash !== undefined &&
    isTextList(watch) &&
    (recheckAt === null || (typeof recheckAt === 'number' && Number.isFinite(recheckAt)))
  ) {
    return { kind, notices, clash, watch, recheckAt };
  }
  if (kind === 'off' && typeof why === 'string') {
    return { kind, why };
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class MeetingHand {
  private readonly host: MeetingHandHost;
  private readonly looks: LookSchedule;
  private checking = false;
  /** The clash the CLI named last; a failed ask keeps it, an answer of none or `off` ends it. */
  private clash: MeetingClash | null = null;
  private pressing = false;

  constructor(host: MeetingHandHost) {
    this.host = host;
    this.looks = new LookSchedule(MEETING_RECHECK_MS, (path) => host.changedAt(path));
  }

  /** What the clash band shows, or undefined. */
  view(): MeetingClash | undefined {
    return this.clash ?? undefined;
  }

  /**
   * A press of a clash band's button: runs its line as the person's own, toasts what it printed and asks the CLI at
   * the next look, so the band follows the meeting's new state; never rejects. A button no longer on the band, or a
   * press while one runs, does nothing.
   */
  async press(key: string): Promise<ClashAction> {
    const button = this.clash === null ? undefined : clashButtons(this.clash).find((each) => each.key === key);
    if (this.pressing || button === undefined) {
      return { kind: 'idle' };
    }
    this.pressing = true;
    try {
      const text = await this.host.act(button.args);
      this.host.toast(text, TOAST_MAX_MS);
      return { kind: 'ran', args: button.args, text };
    } catch (error) {
      const failed = messageOf(error);
      this.host.toast(`teamrig ${button.args} did not run: ${failed}`, TOAST_MAX_MS);
      return { kind: 'failed', error: failed };
    } finally {
      this.looks.askAgain();
      this.pressing = false;
    }
  }

  /** Keeps the clash the CLI named, redrawing the band when it changed. */
  private show(clash: MeetingClash | null): void {
    if (sameClash(clash, this.clash)) {
      return;
    }
    this.clash = clash;
    this.host.changed();
  }

  /** One look; never rejects. A running turn does not hold it: the owner hears of a meeting at its time. */
  async tick(): Promise<MeetingTick> {
    if (this.checking) {
      return { kind: 'overlap' };
    }
    this.checking = true;
    try {
      return await this.step();
    } catch (error) {
      return { kind: 'failed', error: messageOf(error) };
    } finally {
      this.checking = false;
    }
  }

  private async step(): Promise<MeetingTick> {
    if (!(await this.looks.due(this.host.now()))) {
      return { kind: 'quiet' };
    }
    const [sessionId, cwd, root] = await Promise.all([this.host.sessionId(), this.host.cwd(), this.host.root()]);
    const env = { CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_PROJECT_DIR: root };
    const run = await this.host.cli(JSON.stringify({ session_id: sessionId, cwd }), env, cwd);
    const answer = run.exitCode === 0 ? parseMeetingDueAnswer(run.stdout) : undefined;
    if (answer === undefined) {
      return { kind: 'failed', error: `hook meeting-due exited ${run.exitCode}: ${run.stdout.trim().slice(0, 200)}` };
    }
    if (answer.kind === 'off') {
      this.show(null);
      return answer;
    }
    this.show(answer.clash);
    this.looks.waitFor(answer.watch, answer.recheckAt);
    if (answer.notices.length === 0) {
      return { kind: 'waiting', recheckAt: answer.recheckAt };
    }
    for (const notice of answer.notices) {
      // A CLI asking a longer stay than the engine allows still gets its toast, for the longest the engine shows one.
      this.host.toast(`${notice.title}: ${notice.text}`, notice.stayMs === null ? null : Math.min(notice.stayMs, TOAST_MAX_MS));
    }
    return { kind: 'notified', ids: answer.notices.map((notice) => notice.id) };
  }
}
