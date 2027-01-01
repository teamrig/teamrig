import { mayWeekStopHold } from "../budget/team-week-file.js";
import { KIT_NAME } from "../core/home.js";
import { isRightNow } from "../config/priorities.js";
import { BLOCKER_PRIORITY_ID } from "../register/model.js";
import { parkRulesOf } from "../register/park.js";
import { isActive } from "../register/stats.js";
import { TaskTree } from "../register/tree.js";
import { waitingOnYouText } from "../register/views.js";
import { noRoomText } from "../sessions/headroom.js";
import { awayVerdict, reopenVerdict } from "../sessions/idle.js";
import { closedOf, SessionLog } from "../sessions/log.js";
import { urgentLinesText } from "../wake/asks.js";
import { byUrgency, clearedWaitWakes, COLD_WAKE_W, effectivePriority, HELD_PRIORITY, isAwake, wakeRestOf } from "../wake/decide.js";
import { restExemptionOf } from "../wake/exempt.js";
import { budgetFactsOf } from "./commands/hook-budget.js";
import { dayStartFor } from "./day-schedule.js";
import { headroomOf } from "./headroom.js";
import { closableText, idleFactsOf, idleVerdictOf } from "./idle-check.js";
import { RefusedError } from "./runtime.js";
import { installStateOf, settleWaitText } from "./settled-install.js";
import { unseenLinesOf } from "../inbox/inbox.js";
import { inboxDepsOf } from "./inbox-deps.js";
import { LeadTree } from "../config/lead-tree.js";
import { holdClause, HoldLog, holdOver } from "../sessions/hold.js";
/** A session the budget neither holds nor puts in quiet hours. */
const AWAKE = { held: false, quiet: false };
/**
 * How many sessions a pass judges at once (#2901): each quiet one with a shell waits `SHELL_RECHECK_MS` for its second
 * look, and in sequence those waits added up past the wake check's time limit. A cap keeps the process listings few.
 */
export const JUDGED_AT_ONCE = 8;
/** `each` of `items`, at most `limit` running at once, the results in the order of `items`. */
export async function mapAtMost(items, limit, each) {
    const results = new Array(items.length);
    // One iterator shared by every worker: each takes the next item when its last one ends.
    const entries = items.entries();
    const worker = async () => {
        for (const [index, item] of entries) {
            results[index] = await each(item);
        }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
    return results;
}
/** The session's folder; one refused holds only its own session, so the pass goes on for the rest. */
async function folderOrRefusalOf(folderOf, id) {
    try {
        return { kind: 'folder', project: await folderOf(id) };
    }
    catch (error) {
        if (error instanceof RefusedError) {
            return { kind: 'refused', why: error.message };
        }
        throw error;
    }
}
/**
 * The most urgent right-now task (`isRightNow`) a closed session's urgent lines may be for: its own active one, or
 * another session's that waits on it (`TaskTree.waitingOn`); undefined when none is. A right-now task's line wakes its
 * session with a wake ask (`wakeWaitedOn`, `reopenForUrgent`), so the session's wish is an asked one, and without this
 * top it would lose the place right-now work has first in the pass's line (T4414).
 */
export function rightNowTopOf(facts, id) {
    const own = [...facts.tasks.values()].filter((task) => task.owner === id && isActive(task.status));
    const waiting = new TaskTree(facts.tasks, new Date(facts.now), facts.zone, null, facts.elsewhere).waitingOn(id).map((entry) => entry.task);
    return [...own, ...waiting].filter((task) => isRightNow(task.priority)).sort(byUrgency)[0];
}
/**
 * True for a wish whose top task is right-now work (`isRightNow`, T4414) or exempted work no hold may keep waiting
 * (T7188), which goes first in the pass's line.
 */
function isRightNowWish(wish) {
    return wish.reopening.kind === 'exempted' || (wish.top !== undefined && isRightNow(wish.top.priority));
}
/**
 * The pass's pick: right-now and exempted work first, the most urgent first, then urgent lines, the oldest first, then
 * the most urgent top task, then a pile of unseen lines.
 */
export function byReopenOrder(a, b) {
    const rightNow = Number(isRightNowWish(b)) - Number(isRightNowWish(a));
    if (rightNow !== 0) {
        return rightNow;
    }
    if (a.reopening.kind === 'asked') {
        return b.reopening.kind === 'asked' ? a.reopening.at - b.reopening.at : -1;
    }
    if (b.reopening.kind === 'asked') {
        return 1;
    }
    if (a.top === undefined || b.top === undefined) {
        return Number(a.top === undefined) - Number(b.top === undefined);
    }
    return byUrgency(a.top, b.top);
}
/**
 * The session's rest and the least urgent priority up to `configured` that wakes it now, as `hook wake-check` weighs
 * them: a session its budget holds or a short day pauses wakes, and so stays open, for p0 only, one in the budget's
 * quiet hours for p1 and p0, p0 alone when they block (`effectivePriority`). The wake it weighs is counted cold: a closed session reopens cold,
 * and a running one the pass would close has been quiet `open.headroom.closeIdleMinutes`. A rest that yields lets
 * the work another session waits on past that cap (`restExemptionOf`, T4948).
 */
async function wakeWeightOf(runtime, kit, config, roster, work, configured) {
    const { id } = work;
    const rest = config.budget.enabled ? wakeRestOf(await budgetFactsOf(runtime, { kit, config, roster, id }, undefined), config.budget, runtime.clock.now(), COLD_WAKE_W) : AWAKE;
    return { rest, maxPriority: effectivePriority(configured, rest, config.budget.quietHours), exemption: restExemptionOf(rest, configured, work.tasks, work.elsewhere), awake: isAwake(rest) };
}
/**
 * True when the session has an unfinished task past `floor` within `configured`: the only tasks a rest can take out of
 * a running session's verdict. A daily rest caps that priority at p0 or p1 (floor `HELD_PRIORITY`), the week's stop at
 * blockers (floor `BLOCKER_PRIORITY_ID`, T5393).
 */
function hasWorkARestCuts(tasks, id, configured, floor) {
    // A task past `configured` with a time or task wait counts too: awake, that wait wakes it once cleared, a rest not.
    const capped = (task) => task.priority <= configured || clearedWaitWakes(task, true, () => true);
    return [...tasks.values()].some((task) => task.owner === id && task.priority > floor && capped(task) && task.status !== 'done' && task.status !== 'dropped');
}
/**
 * The least urgent priority up to `configured` whose work keeps the running session open, and the waited-on work past
 * it, weighed as `hook wake-check` weighs them ({@link wakeWeightOf}). Its budget takes thousands of file reads, so it
 * counts as awake unless its rest can change the verdict: when it has work a rest cuts ({@link hasWorkARestCuts}); p0
 * work only while the week's stop may hold, by its one-file check (`mayWeekStopHold`).
 */
export async function restCapOf(runtime, kit, config, roster, work, configured) {
    const awake = { maxPriority: configured, exemption: undefined, awake: true };
    if (!hasWorkARestCuts(work.tasks, work.id, configured, BLOCKER_PRIORITY_ID)) {
        return awake;
    }
    if (!hasWorkARestCuts(work.tasks, work.id, configured, HELD_PRIORITY) && !(await mayWeekStopHold(runtime.files, kit.paths.teamWeek, config.budget.targetPct, runtime.clock.now()))) {
        return awake;
    }
    const { maxPriority, exemption, awake: unheld } = await wakeWeightOf(runtime, kit, config, roster, work, configured);
    return { maxPriority, exemption, awake: unheld };
}
/** Whether the running session `id` closes, its work weighed as `hook wake-check` weighs it: work that would wake it keeps it open. */
export async function runningVerdictOf(runtime, kit, config, roster, facts, id, project) {
    const cap = await restCapOf(runtime, kit, config, roster, { id, tasks: facts.tasks, elsewhere: facts.elsewhere }, config.wake.priority);
    return idleVerdictOf(runtime, config, roster, facts, id, { ...cap, project });
}
/**
 * One session's step, or its wish to reopen: a running one by {@link runningVerdictOf}, a closed one counted awake
 * unless it would reopen awake for work (a rest only holds such a reopen back, never one for urgent lines), since its
 * budget takes thousands of file reads, and one teamrig did not close by `awayVerdict`: only exempted work opens it.
 * One whose folder is refused stays as it is, its refusal the why: kept open, or its reopen left for later.
 */
export async function judgeSession(runtime, kit, config, roster, facts, id, folderOf, closes) {
    const { tasks, elsewhere, now, zone } = facts;
    if (facts.places.find((place) => place.id === id)?.state === 'running') {
        const folder = await folderOrRefusalOf(folderOf, id);
        if (folder.kind === 'refused') {
            return { kind: 'keep', id, why: `${roster.nameOf(id) ?? id} (session ${id}): ${folder.why}` };
        }
        const verdict = await runningVerdictOf(runtime, kit, config, roster, facts, id, folder.project);
        switch (verdict.kind) {
            case 'close':
                return { kind: 'close', id, closable: verdict.closable, project: folder.project };
            case 'wake':
                return { kind: 'wake', id, ids: verdict.ids, why: verdict.why };
            case 'keep':
                return { kind: 'keep', id, why: verdict.why };
        }
    }
    const awake = { rest: AWAKE, maxPriority: config.wake.priority };
    const closed = closedOf(closes, id);
    if (closed === undefined) {
        const away = awayVerdict({ tasks, elsewhere, session: id, parking: parkRulesOf(config), startGate: facts.startGate, now, zone });
        return away.kind === 'stay' ? { kind: 'away', id } : wishOf(folderOf, id, away, away.tasks[0]);
    }
    const asks = facts.asks.get(id) ?? [];
    const { reopenUnreadLines } = config.open.idle;
    // The inbox is read only when a pile can reopen it.
    const unseenLines = reopenUnreadLines === 0 ? 0 : (await unseenLinesOf(inboxDepsOf(runtime, kit.paths), id)).size;
    const dayStart = (await dayStartFor(runtime, { kit, config }, id, now)).at;
    const input = { tasks, elsewhere, session: id, asks, closedAt: Date.parse(closed.at), ...awake, parking: parkRulesOf(config), startGate: facts.startGate, dayStart, unseenLines, reopenUnreadLines, now, zone };
    const asAwake = reopenVerdict(input);
    if (asAwake.kind === 'asked') {
        return wishOf(folderOf, id, asAwake, rightNowTopOf(facts, id));
    }
    // Right-now work wakes past every rest, so its reopen needs no weighing.
    if (asAwake.kind === 'needed') {
        return wishOf(folderOf, id, asAwake, asAwake.waiting[0]?.task);
    }
    const reopening = asAwake.kind === 'stay' ? asAwake : reopenVerdict({ ...input, ...(await wakeWeightOf(runtime, kit, config, roster, { id, tasks, elsewhere }, config.wake.priority)) });
    // Never asked or needed here: a session with either reopened for it above.
    if (reopening.kind === 'stay' || reopening.kind === 'asked' || reopening.kind === 'needed') {
        return { kind: 'closed', id };
    }
    if (reopening.kind === 'piled') {
        return wishOf(folderOf, id, reopening, undefined);
    }
    const [top] = reopening.tasks;
    return top === undefined ? { kind: 'closed', id } : wishOf(folderOf, id, reopening, top);
}
/** The closed session's wish to reopen in its folder, or, its folder refused, its reopen left for later. */
async function wishOf(folderOf, id, reopening, top) {
    const folder = await folderOrRefusalOf(folderOf, id);
    return folder.kind === 'refused' ? { kind: 'later', id, reopening, why: folder.why } : { kind: 'wish', id, reopening, top, project: folder.project };
}
/**
 * What one pass over the team's sessions does, in the roster's order, changing nothing (T1100): each running session
 * closes when `idleVerdictOf` finds it idle, is woken when it finds it quiet with work it can start, else stays;
 * each one teamrig closed reopens when the wake check would wake it, and one not running that teamrig did not close
 * opens only for exempted work it can start (`awayVerdict`, T7188). One reopen a pass, urgent lines first, the
 * oldest first, then the most urgent top task, and only on a settled plugin install for its folder with room on the
 * host (`reopenHoldOf`), which the open itself reads again (`admitTab`); the rest wait for the next pass, so reopens
 * never outrun what the host can hold. A running session's transcript is read in the folder `folderOf` names for it
 * when its record names none, and each close and reopen acts in that folder; a session whose folder is refused holds
 * only itself (`judgeSession`).
 * A session under a leader's hold is neither woken nor reopened for work while it lasts ({@link heldStepOf}).
 */
export async function idlePassOf(runtime, kit, config, roster, folderOf) {
    const facts = await idleFactsOf(runtime, kit, config, roster);
    const closes = (await new SessionLog(runtime.files, kit.paths.sessionLog).read()).records;
    const { holds } = await new HoldLog(runtime.files, kit.paths.holds).read();
    const tree = new LeadTree(config);
    const nameOf = (id) => roster.nameOf(id) ?? id;
    const judged = await mapAtMost(roster.ids, JUDGED_AT_ONCE, async (id) => {
        const step = await judgeSession(runtime, kit, config, roster, facts, id, folderOf, closes);
        const hold = holdOver(holds, tree, id, facts.now);
        return hold === undefined ? step : heldStepOf(step, `${nameOf(id)} (session ${id})`, holdClause(hold, nameOf, facts.zone));
    });
    const [first] = judged.filter((step) => step.kind === 'wish').sort(byReopenOrder);
    const hold = first === undefined ? undefined : await reopenHoldOf(runtime, kit, config, roster, first.project, first.id);
    return judged.map((step) => {
        if (step.kind !== 'wish') {
            return step;
        }
        const { id, reopening, project } = step;
        if (first !== undefined && id !== first.id) {
            return { kind: 'later', id, reopening, why: `${roster.nameOf(first.id) ?? first.id} reopens first, one a pass` };
        }
        return hold === undefined ? { kind: 'reopen', id, reopening, project } : { kind: 'later', id, reopening, why: hold };
    });
}
/**
 * The step of a session under a leader's hold (T6838): a wake for work becomes a keep, a reopen for work waits, both
 * saying the hold (`clause`), and a held wish never takes the pass's one reopen from a session that may go. A reopen
 * for urgent lines still goes: it is someone's ask, not work the pass starts.
 */
export function heldStepOf(step, label, clause) {
    if (step.kind === 'wake') {
        return { kind: 'keep', id: step.id, why: `${label}: ${clause}; not woken for ${step.ids.join(', ')}` };
    }
    if (step.kind === 'wish' && step.reopening.kind !== 'asked') {
        return { kind: 'later', id: step.id, reopening: step.reopening, why: clause };
    }
    return step;
}
/**
 * Why the pass's one reopen, of `id`, waits for a later pass; undefined when it goes. A tab opened while an install
 * is copied runs without teamrig's hooks, so an unsettled install holds it first (`installStateOf`, the host's room
 * then unread), else a host without room for it.
 */
export async function reopenHoldOf(runtime, kit, config, roster, project, id) {
    const install = await installStateOf(runtime, project);
    if (install.kind === 'unsettled') {
        return settleWaitText(install.why);
    }
    const room = await headroomOf(runtime, kit.paths, config, roster.ids);
    return room.short.length === 0 ? undefined : noRoomText(`reopen ${roster.nameOf(id) ?? id}`, room);
}
function idsText(tasks) {
    return tasks.map((task) => task.id).join(', ');
}
/** Why a closed session reopens, as the pass's lines say it. */
export function reopeningText(reopening, zone) {
    switch (reopening.kind) {
        case 'asked':
            return urgentLinesText(reopening.asks);
        case 'needed':
            return `right-now work of others waiting on it: ${reopening.waiting.map(waitingOnYouText).join('; ')}`;
        case 'handed':
            return `work handed to it since its close: ${idsText(reopening.tasks)}`;
        case 'piled':
            return `${reopening.lines} inbox lines it has not seen, open.idle.reopenUnreadLines being ${reopening.threshold}`;
        case 'day-start':
            return `the day's start at ${zone.clock(new Date(reopening.at))}, with work it can start: ${idsText(reopening.tasks)}`;
        case 'exempted':
            return `exempted work no hold may keep waiting, such as an outside pull request's: ${idsText(reopening.tasks)}`;
    }
}
/** The step's line, as `teamrig sessions --pass` prints it. */
export function passLineOf(step, roster, zone) {
    const label = `${roster.nameOf(step.id) ?? step.id} (session ${step.id})`;
    switch (step.kind) {
        case 'close':
            return `CLOSE ${label}: ${closableText(step.closable)}`;
        case 'keep':
            return `KEEP ${step.why}`;
        case 'wake':
            return `WAKE ${step.why}`;
        case 'reopen':
            return `REOPEN ${label}: ${reopeningText(step.reopening, zone)}`;
        case 'later':
            return `LATER ${label}: ${reopeningText(step.reopening, zone)}; ${step.why}`;
        case 'closed':
            return `CLOSED ${label}: nothing it can start`;
        case 'away':
            return `AWAY ${label}: not running, and ${KIT_NAME} did not close it`;
    }
}
/** The pass's total line. */
export function passTotalOf(steps) {
    const count = (kind) => steps.filter((step) => step.kind === kind).length;
    return `PASS ${steps.length} session(s): ${count('close')} to close, ${count('wake')} to wake, ${count('reopen')} to reopen, ${count('later')} to reopen later, ${count('keep')} kept open, ${count('closed')} closed, ${count('away')} away; nothing changed`;
}
