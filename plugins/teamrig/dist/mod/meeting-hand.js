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
import { LookSchedule } from "./look-schedule.js";
/** How often the hand looks; a look runs the CLI only when something may have changed. */
export const MEETING_TICK_MS = 30_000;
/** The longest the hand goes without asking the CLI, so a change the file does not show (a tab now a team's) is seen. */
export const MEETING_RECHECK_MS = 10 * 60_000;
/** How long one CLI run may take before it is stopped. */
export const MEETING_TIMEOUT_MS = 30_000;
/** The longest Claude Code shows a toast: its `ui.toast` drops one whose timeoutMs is over this (the engine's host check). */
export const TOAST_MAX_MS = 60_000;
/** The command line that runs the plugin's CLI as `hook meeting-due`, given the plugin's folder. */
export function meetingCliArgv(pluginRoot) {
    return ['node', `${pluginRoot}/dist/cli/main.js`, 'hook', 'meeting-due'];
}
/** The minutes the band's Remind buttons move a meeting by. */
export const REMIND_MINUTES = [5, 15, 30];
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isTextList(value) {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
function noticeOf(value) {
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
function stageOf(value) {
    if (value === undefined) {
        return 'start';
    }
    return typeof value === 'string' ? value : undefined;
}
/** How long a toast stays; an older CLI sends none, so the toast keeps Claude Code's default. */
function stayOf(value) {
    if (value === undefined || value === null) {
        return null;
    }
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
function noticesOf(value) {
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
function clashAnswerOf(value) {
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
function onNowOf(clash) {
    return clash.onNow.join(', ');
}
/**
 * The clash band's line: the meeting due and what is on; with no button, who acts instead; with Remind but no
 * switch, who ends the live meetings this tab cannot.
 */
export function clashLine(clash) {
    const due = `Meeting ${clash.id} (${clash.about}) is due, but ${onNowOf(clash)} is on.`;
    if (clash.switchable) {
        return due;
    }
    const held = clash.held === null ? '' : ` Ends only by: ${clash.held}.`;
    return clash.canMove ? `${due}${held}` : `${due} The lead's tab, or the tab of the session it meets, moves or switches it.${held}`;
}
/** The clash band's buttons: Remind in N where the tab's session may move the meeting, then the switch where it ends every live one. */
export function clashButtons(clash) {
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
export function sameClash(a, b) {
    if (a === null || b === null || b === undefined) {
        return a === b;
    }
    const buttons = (clash) => clashButtons(clash).map((button) => button.args).join('\n');
    return clashLine(a) === clashLine(b) && buttons(a) === buttons(b);
}
/** The CLI's answer; undefined for anything else. */
export function parseMeetingDueAnswer(stdout) {
    let value;
    try {
        value = JSON.parse(stdout.trim());
    }
    catch {
        return undefined;
    }
    if (!isRecord(value)) {
        return undefined;
    }
    const { kind, watch, recheckAt, why } = value;
    const notices = noticesOf(value['notices']);
    const clash = clashAnswerOf(value['clash']);
    if (kind === 'due' &&
        notices !== undefined &&
        clash !== undefined &&
        isTextList(watch) &&
        (recheckAt === null || (typeof recheckAt === 'number' && Number.isFinite(recheckAt)))) {
        return { kind, notices, clash, watch, recheckAt };
    }
    if (kind === 'off' && typeof why === 'string') {
        return { kind, why };
    }
    return undefined;
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
export class MeetingHand {
    host;
    looks;
    checking = false;
    /** The clash the CLI named last; a failed ask keeps it, an answer of none or `off` ends it. */
    clash = null;
    pressing = false;
    constructor(host) {
        this.host = host;
        this.looks = new LookSchedule(MEETING_RECHECK_MS, (path) => host.changedAt(path));
    }
    /** What the clash band shows, or undefined. */
    view() {
        return this.clash ?? undefined;
    }
    /**
     * A press of a clash band's button: runs its line as the person's own, toasts what it printed and asks the CLI at
     * the next look, so the band follows the meeting's new state; never rejects. A button no longer on the band, or a
     * press while one runs, does nothing.
     */
    async press(key) {
        const button = this.clash === null ? undefined : clashButtons(this.clash).find((each) => each.key === key);
        if (this.pressing || button === undefined) {
            return { kind: 'idle' };
        }
        this.pressing = true;
        try {
            const text = await this.host.act(button.args);
            this.host.toast(text, TOAST_MAX_MS);
            return { kind: 'ran', args: button.args, text };
        }
        catch (error) {
            const failed = messageOf(error);
            this.host.toast(`teamrig ${button.args} did not run: ${failed}`, TOAST_MAX_MS);
            return { kind: 'failed', error: failed };
        }
        finally {
            this.looks.askAgain();
            this.pressing = false;
        }
    }
    /** Keeps the clash the CLI named, redrawing the band when it changed. */
    show(clash) {
        if (sameClash(clash, this.clash)) {
            return;
        }
        this.clash = clash;
        this.host.changed();
    }
    /** One look; never rejects. A running turn does not hold it: the owner hears of a meeting at its time. */
    async tick() {
        if (this.checking) {
            return { kind: 'overlap' };
        }
        this.checking = true;
        try {
            return await this.step();
        }
        catch (error) {
            return { kind: 'failed', error: messageOf(error) };
        }
        finally {
            this.checking = false;
        }
    }
    async step() {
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
