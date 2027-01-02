import { terminalOf } from '../../config/launch.ts';
import { stringField } from '../../core/guards.ts';
import { sessionDisplay } from '../../core/ids.ts';
import { LockBusyError } from '../../core/lock.ts';
import { showNotice } from '../../meeting/notify.ts';
import { MeetingStore, phaseOf } from '../../meeting/state.ts';
import { focusTab, sessionTabTitles, type FocusOutcome } from '../../open/focus.ts';
import { AskWatchStore, nextAskWatch, provenAsks, type AskWatch, type ProvenAsks } from '../../tabs/ask-watch.ts';
import type { NeedKind } from '../../tabs/need-kind.ts';
import { TabNeedStore } from '../../tabs/need.ts';
import { asksFor, NeedsYouSent, offersFocus, type AskingTab } from '../../tabs/needs-you.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { flushChatOutbox, raiseChatNotice } from '../chat-raise.ts';
import { fileLockOf } from '../file-locks.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hostSessionRunOf } from '../session-process.ts';
import { teamRegister } from '../team-register.ts';
import { readHookInput, readModRequest, type HookOrigin } from './hook-input.ts';
import { wakeScopeOf, type WakeScope } from './hook-wake-scope.ts';

/** A team tab found for this hook's caller. */
type Found = Extract<WakeScope, { kind: 'found' }>;

/** One tab's ask as the band shows it: the tab's title (`[team] name`, as its terminal tab reads) and whether Focus shows. */
export interface ShownAsk {
  readonly session: string;
  readonly tab: string;
  readonly kind: NeedKind;
  readonly text: string;
  readonly task: string | null;
  readonly since: string;
  readonly focus: boolean;
}

/**
 * When the mod asks again (#2305): once a file or folder in `watch` changed, or at `recheckAt` (epoch ms; null: no
 * time set), else at the hand's own recheck. The watch names every file the answer read that can turn no ask into
 * one: the asks stamp, written after every ask that begins, changes or ends (never the tabs folder, which changes at
 * each turn's start and end in any tab and so started a CLI in every other tab, #4017),
 * the team config (`needsYou`, the roster), the renames and the inbox marks that bind a tab to its session, and the
 * meeting, which holds the Focus. What no file shows is an asking tab's process ending: while asks are shown one tab of
 * the team looks for it every ASKS_RECHECK_MS and writes the stamp, and the others' `recheckAt` comes only once that
 * tab's watch would have run out (src/tabs/ask-watch.ts, T8455). With `needsYou.enabled` off only the config can turn
 * the band on, so that answer names the config alone.
 */
export interface NeedsYouLook {
  readonly watch: readonly string[];
  readonly recheckAt: number | null;
}

/** What `hook needs-you` answers the plugin's mod, one JSON line: the other tabs' asks now, newest first; or why none. */
export type NeedsYouAnswer = ({ readonly kind: 'asks'; readonly asks: readonly ShownAsk[] } | { readonly kind: 'off'; readonly why: string }) & NeedsYouLook;

/** What `hook needs-you-focus` answers: how bringing the asking tab to the front went, or why it was not tried. */
export type NeedsYouFocusAnswer =
  | { readonly kind: FocusOutcome['kind']; readonly text: string }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'off'; readonly why: string };

/** The files a found tab's answer read: see NeedsYouLook. */
function watchOf(scope: Found): readonly string[] {
  const { paths } = scope.kit;
  return [paths.tabAsks, paths.config, paths.renames, paths.inboxMarks, paths.meeting];
}

function answer(runtime: CliRuntime, value: NeedsYouAnswer | NeedsYouFocusAnswer): ExitCode {
  runtime.out.stdout(JSON.stringify(value));
  return EXIT.ok;
}

/** The scope of a needs-you hook: a team tab whose team has needsYou on. */
async function scopeOf(runtime: CliRuntime, origin: HookOrigin | undefined): Promise<WakeScope> {
  const scope = await wakeScopeOf(runtime, origin, false);
  if (scope.kind === 'found' && !scope.config.needsYou.enabled) {
    return { kind: 'off', why: 'needsYou.enabled is false' };
  }
  return scope;
}

/** The team's asks at one look: every tab's as its file says, the watch they were looked at by, and which still run. */
interface AsksNow {
  readonly asking: readonly AskingTab[];
  readonly watch: AskWatch;
  readonly proven: ProvenAsks;
}

/**
 * The team's asks now, the caller's own too, of the kinds the config names. A file whose AI CLI process no longer runs
 * is a tab that ended without its SessionEnd (a crash, a killed window): it asks nobody. Sessions off the roster are
 * left out. Writes nothing.
 */
async function asksNow(runtime: CliRuntime, scope: Found): Promise<AsksNow> {
  const [tabs, watch] = await Promise.all([new TabNeedStore(runtime.files, scope.kit.paths).readAll(), new AskWatchStore(runtime.files, scope.kit.paths.needsYouWatch).read()]);
  const members = new Set(scope.roster.ids);
  const asking = asksFor(tabs, null, scope.config.needsYou.kinds).filter((need) => members.has(need.session));
  const processes = {
    alive: (pid: number) => runtime.sessionProcesses.alive(pid),
    runsSession: async (pid: number) => (await hostSessionRunOf(runtime, pid)) !== 'other',
  };
  return { asking, watch, proven: await provenAsks(asking, watch, scope.id, processes, runtime.clock.now()) };
}

/** The asks of the tabs other than the caller's. */
function othersOf(scope: Found, now: AsksNow): readonly AskingTab[] {
  return now.proven.live.filter((need) => need.session !== scope.id);
}

/** Keeps the team's watch after this look, tells the other tabs of each ask that ended, and says when to look again. */
async function keepWatch(runtime: CliRuntime, scope: Found, now: AsksNow, shows: boolean): Promise<number | null> {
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

async function meetingOpen(runtime: CliRuntime, scope: Found): Promise<boolean> {
  return phaseOf(await new MeetingStore(runtime.files, scope.kit.paths.meeting).read(), runtime.clock.now()).kind === 'open';
}

/** Whether each ask offers its Focus; the register is read only during an open meeting with an ask naming a task. */
async function focusGateOf(runtime: CliRuntime, scope: Found, asks: readonly AskingTab[]): Promise<(need: AskingTab) => boolean> {
  if (!(await meetingOpen(runtime, scope))) {
    return () => true;
  }
  if (asks.every((need) => need.task === null)) {
    return () => false;
  }
  const { tasks } = (await teamRegister(runtime, scope.kit.paths, scope.config).snapshot()).state;
  return (need) => offersFocus(true, need.task === null ? undefined : tasks.get(need.task)?.priority);
}

function tabOf(scope: Found, session: string): string {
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
async function notifyNew(runtime: CliRuntime, scope: Found, all: readonly AskingTab[]): Promise<void> {
  const sent = new NeedsYouSent(runtime.files, scope.kit.paths.needsYouSent);
  let fresh: AskingTab[];
  try {
    fresh = await fileLockOf(runtime, scope.kit.paths.needsYouLock, scope.config.lock).run(() => sent.markNew(all));
  } catch (error) {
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
export async function needsYou(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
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
function focusText(outcome: FocusOutcome, title: string): string {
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
export async function needsYouFocus(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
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
