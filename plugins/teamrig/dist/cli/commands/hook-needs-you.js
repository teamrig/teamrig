import { terminalOf } from "../../config/launch.js";
import { stringField } from "../../core/guards.js";
import { sessionDisplay } from "../../core/ids.js";
import { LockBusyError } from "../../core/lock.js";
import { showNotice } from "../../meeting/notify.js";
import { MeetingStore, phaseOf } from "../../meeting/state.js";
import { focusTab, sessionTabTitles } from "../../open/focus.js";
import { AskWatchStore, nextAskWatch, provenAsks } from "../../tabs/ask-watch.js";
import { TabNeedStore } from "../../tabs/need.js";
import { asksFor, NeedsYouSent, offersFocus } from "../../tabs/needs-you.js";
import { noPositionals } from "../args.js";
import { flushChatOutbox, raiseChatNotice } from "../chat-raise.js";
import { fileLockOf } from "../file-locks.js";
import { EXIT } from "../runtime.js";
import { hostSessionRunOf } from "../session-process.js";
import { teamRegister } from "../team-register.js";
import { readHookInput, readModRequest } from "./hook-input.js";
import { wakeScopeOf } from "./hook-wake-scope.js";
/** The files a found tab's answer read: see NeedsYouLook. */
function watchOf(scope) {
    const { paths } = scope.kit;
    return [paths.tabAsks, paths.config, paths.renames, paths.inboxMarks, paths.meeting];
}
function answer(runtime, value) {
    runtime.out.stdout(JSON.stringify(value));
    return EXIT.ok;
}
/** The scope of a needs-you hook: a team tab whose team has needsYou on. */
async function scopeOf(runtime, origin) {
    const scope = await wakeScopeOf(runtime, origin, false);
    if (scope.kind === 'found' && !scope.config.needsYou.enabled) {
        return { kind: 'off', why: 'needsYou.enabled is false' };
    }
    return scope;
}
/**
 * The team's asks now, the caller's own too, of the kinds the config names. A file whose AI CLI process no longer runs
 * is a tab that ended without its SessionEnd (a crash, a killed window): it asks nobody. Sessions off the roster are
 * left out. Writes nothing.
 */
async function asksNow(runtime, scope) {
    const [tabs, watch] = await Promise.all([new TabNeedStore(runtime.files, scope.kit.paths).readAll(), new AskWatchStore(runtime.files, scope.kit.paths.needsYouWatch).read()]);
    const members = new Set(scope.roster.ids);
    const asking = asksFor(tabs, null, scope.config.needsYou.kinds).filter((need) => members.has(need.session));
    const processes = {
        alive: (pid) => runtime.sessionProcesses.alive(pid),
        runsSession: async (pid) => (await hostSessionRunOf(runtime, pid)) !== 'other',
    };
    return { asking, watch, proven: await provenAsks(asking, watch, scope.id, processes, runtime.clock.now()) };
}
/** The asks of the tabs other than the caller's. */
function othersOf(scope, now) {
    return now.proven.live.filter((need) => need.session !== scope.id);
}
/** Keeps the team's watch after this look, tells the other tabs of each ask that ended, and says when to look again. */
async function keepWatch(runtime, scope, now, shows) {
    const step = nextAskWatch(now.watch, now.asking, now.proven, scope.id, shows, runtime.clock.now());
    if (step.write !== undefined) {
        await new AskWatchStore(runtime.files, scope.kit.paths.needsYouWatch).write(step.write);
    }
    const [ended] = step.ended;
    if (ended !== undefined) {
        // One mark tells of them all, as each tab reads every ask again.
        await new TabNeedStore(runtime.files, scope.kit.paths).stampAsks(ended);
    }
    return step.recheckAt;
}
async function meetingOpen(runtime, scope) {
    return phaseOf(await new MeetingStore(runtime.files, scope.kit.paths.meeting).read(), runtime.clock.now()).kind === 'open';
}
/** Whether each ask offers its Focus; the register is read only during an open meeting with an ask naming a task. */
async function focusGateOf(runtime, scope, asks) {
    if (!(await meetingOpen(runtime, scope))) {
        return () => true;
    }
    if (asks.every((need) => need.task === null)) {
        return () => false;
    }
    const { tasks } = (await teamRegister(runtime, scope.kit.paths, scope.config).snapshot()).state;
    return (need) => offersFocus(true, need.task === null ? undefined : tasks.get(need.task)?.priority);
}
function tabOf(scope, session) {
    return sessionDisplay(scope.kit.paths.team, scope.roster.nameOf(session) ?? session);
}
/** A register task id a chat notice may carry: the team's own `T<n>`, never a path to another register's. */
const OWN_TASK = /^T\d{1,9}$/;
/**
 * The OS notification of each team ask not told of yet, when `needsYou.osToast` is on, and a chat notice of it beside
 * (#2806): marked under the lock first, so one tab of the team sends each. A busy lock leaves them to the next look
 * of any tab. The chat notice is the host's alert job's (D1) and carries the tab and the ask's kind alone, never the
 * ask's own words: those are the asking session's, and a worker reaches the user through its leader.
 */
async function notifyNew(runtime, scope, all) {
    const sent = new NeedsYouSent(runtime.files, scope.kit.paths.needsYouSent);
    let fresh;
    try {
        fresh = await fileLockOf(runtime, scope.kit.paths.needsYouLock, scope.config.lock).run(() => sent.markNew(all));
    }
    catch (error) {
        if (error instanceof LockBusyError) {
            return;
        }
        throw error;
    }
    const team = { paths: scope.kit.paths, config: scope.config, roster: scope.roster };
    for (const need of fresh) {
        if (scope.config.needsYou.osToast) {
            const tab = tabOf(scope, need.session);
            await showNotice(runtime.processes, runtime.platform, { title: `${tab} needs you`, text: need.text }, runtime.env, runtime.cwd);
        }
        const task = need.task !== null && OWN_TASK.test(need.task) ? { task: need.task } : {};
        await raiseChatNotice(runtime, team, { kind: 'ask', ...task, fields: { tab: scope.roster.nameOf(need.session) ?? need.session, ask: need.kind } });
    }
}
/**
 * `hook needs-you`, run by the mod's NeedsYouHand in every open tab of the team as its last answer said (T2511): the asks of
 * the team's other tabs (a permission prompt, a question, a form, a decision line), newest first, for the tab's toast
 * and its band with Focus and Dismiss. During the owner's open meeting the band offers Focus only for a p0 task's ask.
 * With `needsYou.osToast` on it also sends one OS notification per ask across the team.
 */
export async function needsYou(args, runtime) {
    noPositionals(args);
    const found = await wakeScopeOf(runtime, (await readHookInput(runtime)).event, false);
    if (found.kind === 'off') {
        // No team or no session: nothing names a file, so the hand waits for its own recheck.
        return answer(runtime, { ...found, watch: [], recheckAt: null });
    }
    const scope = found;
    if (!scope.config.needsYou.enabled) {
        return answer(runtime, { kind: 'off', why: 'needsYou.enabled is false', watch: [scope.kit.paths.config], recheckAt: null });
    }
    const now = await asksNow(runtime, scope);
    // Declarations alone, not the adapters: a team whose connectors are a tracker and a code host loads no chat code.
    const chats = (await runtime.chats.ids(scope.config)).length > 0;
    if (scope.config.needsYou.osToast || chats) {
        await notifyNew(runtime, scope, now.proven.live);
    }
    if (chats) {
        // This hook ticks in every tab, so it is where a digest held past its window goes out (#2806).
        await flushChatOutbox(runtime, { paths: scope.kit.paths, config: scope.config, roster: scope.roster });
    }
    const asks = othersOf(scope, now);
    const focus = await focusGateOf(runtime, scope, asks);
    const shown = asks.map((need) => ({
        session: need.session,
        tab: tabOf(scope, need.session),
        kind: need.kind,
        text: need.text,
        task: need.task,
        since: need.since,
        focus: focus(need),
    }));
    const recheckAt = await keepWatch(runtime, scope, now, shown.length > 0);
    return answer(runtime, { kind: 'asks', asks: shown, watch: watchOf(scope), recheckAt });
}
/** The text of a focus outcome, as `meeting start` words its own. */
function focusText(outcome, title) {
    switch (outcome.kind) {
        case 'focused':
            return `focused ${title}`;
        case 'behind':
            return `selected ${title} in its window; Windows kept another app's window in front`;
        case 'none':
            return `could not focus ${title}: ${outcome.reasons.join('; ')}`;
    }
}
/**
 * `hook needs-you-focus`, stdin `{"session_id", "cwd", "session"}`: the band's Focus, which brings the asking tab of
 * `session` to the front as `meeting start` does (open/focus.ts). Refused unless that tab asks now and its ask offers
 * Focus (the meeting gate), so a stale band moves nothing.
 */
export async function needsYouFocus(args, runtime) {
    noPositionals(args);
    const request = await readModRequest(runtime);
    const scope = await scopeOf(runtime, request?.event);
    if (scope.kind === 'off') {
        return answer(runtime, scope);
    }
    const target = request === undefined ? undefined : stringField(request.fields, 'session');
    if (target === undefined) {
        return answer(runtime, { kind: 'refused', why: 'stdin names no session' });
    }
    const need = othersOf(scope, await asksNow(runtime, scope)).find((each) => each.session === target);
    if (need === undefined) {
        return answer(runtime, { kind: 'refused', why: `${target} asks nothing now` });
    }
    if (!(await focusGateOf(runtime, scope, [need]))(need)) {
        return answer(runtime, { kind: 'refused', why: `the owner's meeting is open and ${target}'s ask is no p0 task's` });
    }
    const title = tabOf(scope, target);
    const outcome = await focusTab(runtime, terminalOf(scope.config, target), sessionTabTitles(scope.kit.paths.team, scope.roster.nameOf(target) ?? target));
    return answer(runtime, { kind: outcome.kind, text: focusText(outcome, title) });
}
