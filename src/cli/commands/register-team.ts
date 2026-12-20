import { isRightNow } from '../../config/priorities.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import type { SessionAddress } from '../../core/address.ts';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME, type TeamPaths } from '../../core/home.ts';
import type { TimeZone } from '../../core/zone.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { postLine, type Inboxes, type PostInput } from '../../inbox/inbox.ts';
import type { Task } from '../../register/fold.ts';
import { priorityText } from '../../register/model.ts';
import type { Verdict } from '../../register/policy.ts';
import type { Register, WriteResult } from '../../register/register.ts';
import { TaskTree } from '../../register/tree.ts';
import { assignedNotice, cut, dueTime, waitingOnYouText } from '../../register/views.ts';
import { sameWait } from '../../register/waits.ts';
import { WakeAsks } from '../../wake/asks.ts';
import { HELD_PRIORITY } from '../../wake/decide.ts';
import { rushWakeNote, wakeForRush } from '../../wake/rush-asks.ts';
import { closedByTeamrig, closedWakeLine, wakeClosedSession } from '../closed-wake.ts';
import { openTeamKit, requireConfig, rosterOf, teamZone, type Access, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { leadAboveOf } from '../tree.ts';
import { teamRegister } from '../team-register.ts';
import { askWake } from '../urgent-line.ts';
import { inboxDepsOf } from '../inbox-deps.ts';

/** A team a register command reads or writes: its config, register and roster, and the zone its people read times in. */
export interface Team {
  readonly config: KitConfig;
  readonly paths: TeamPaths;
  readonly register: Register;
  readonly roster: Roster;
  /** The zone the team's people read and type times in. */
  readonly zone: TimeZone;
  /** The parent team's lead, who approves the lead's own work (T1140); undefined on a root team. */
  readonly above: SessionAddress | undefined;
}

export async function teamOf(runtime: CliRuntime, kit: Kit, access: Access): Promise<Team> {
  const config = requireConfig(kit, runtime, access);
  const above = await leadAboveOf(runtime, kit.paths.team, config);
  return { config, paths: kit.paths, register: teamRegister(runtime, kit.paths, config, above), roster: await rosterOf(runtime, kit, config), zone: teamZone(config, runtime), above };
}

export async function openTeam(runtime: CliRuntime, access: Access): Promise<Team> {
  return teamOf(runtime, await openTeamKit(runtime), access);
}

/**
 * One inbox line telling a task's owner the task is its own, true when posted; `shown` names the owner in the NOTE
 * (another team's by address). A p0 or blocker task also says the owner is woken: its team's wake check wakes an idle owner for
 * it (src/wake/decide.ts: p0 and blocker wake even past the budget and in blocking quiet hours), so the asker needs no
 * `inbox add --wake now` (T2686). Any other task that is goal work of the team's rush in force wakes the owner at
 * once (T2839). `mayWake`: whether `by` may wake the owner as `inbox add --wake now` gates it
 * (wakeRefusal); a session of the owner's own team always may, so only an ask from another team passes it.
 */
export async function tellAssigned(runtime: CliRuntime, team: Team, by: string, task: Task, shown = task.owner, mayWake = true): Promise<boolean> {
  const text = assignedNotice(task, team.zone);
  const posted = await tellLine(runtime, team, by, task.owner, text, `${shown} was not told of ${task.id}`, shown);
  if (!posted) {
    return false;
  }
  if (await reopenForUrgent(runtime, team, { by, mayWake }, task, text, shown)) {
    return true;
  }
  if (task.priority <= HELD_PRIORITY && team.config.wake.enabled) {
    runtime.out.stderr(`NOTE ${shown} is woken at its idle prompt for ${task.id}, a ${priorityText(task.priority)}, so no --wake now is needed`);
    return true;
  }
  // A rush wake spends the owner's turn like `inbox add --wake now`, so it takes the same gate.
  if (!mayWake) {
    return true;
  }
  const target = { wakeAsks: team.paths.wakeAsks, wakeEnabled: team.config.wake.enabled };
  const wake = await wakeForRush({ files: runtime.files, bursts: team.paths.bursts }, target, task, { to: task.owner, from: by, text, at: runtime.clock.now() });
  const note = rushWakeNote(wake, shown, task.id);
  if (note !== undefined) {
    runtime.out.stderr(note);
  }
  return true;
}

/**
 * Why a task handed to a closed owner reopens it now, or undefined when it waits for the idle pass: right-now work
 * (p0 or above, T4414), which the idle pass would reopen for only at its next minute, or with
 * `open.idle.reopenForDueToday` on, a task due today (or overdue), for which a closed session reopens only within
 * `wake.priority` or at its next day start, so a p2 due this afternoon waited for tomorrow (#1581).
 */
function urgentWhy(team: Team, task: Task, now: number): string | undefined {
  if (isRightNow(task.priority)) {
    return `is a ${priorityText(task.priority)}`;
  }
  const due = dueTime(task, team.zone);
  const today = due !== undefined && (due <= now || team.zone.day(new Date(due)) === team.zone.day(new Date(now)));
  return today && team.config.open.idle.reopenForDueToday ? 'is due today' : undefined;
}

/**
 * Right-now work or a task due today handed to a session teamrig closed ({@link urgentWhy}): its line gets a wake
 * ask, as `inbox add --wake now` does, and its reopen starts at once through the idle pass's own act
 * (src/cli/closed-wake.ts), the line saying REOPENS or CLOSED with why; true when the owner is closed. Only from an
 * adder that may wake the owner (`inbox add --wake now`'s gate): a wake spends the owner's turn and its team's budget
 * line, so an add from a session that may not wake it posts the line alone and says why. Nothing for an open
 * session, other work, or with the team's wakes off.
 */
async function reopenForUrgent(runtime: CliRuntime, team: Team, adder: { readonly by: string; readonly mayWake: boolean }, task: Task, text: string, shown: string): Promise<boolean> {
  const now = runtime.clock.now();
  const why = urgentWhy(team, task, now);
  if (why === undefined || !team.config.wake.enabled || !(await closedByTeamrig(runtime, team, task.owner))) {
    return false;
  }
  const { by } = adder;
  if (!adder.mayWake) {
    runtime.out.stderr(
      `NOTE ${shown} is closed and ${task.id} ${why}: its line is posted with no wake ask and no reopen, since ${by} may not wake it (a wake reaches another team only from a team lead); the idle pass reopens it for the line, or ask your lead to wake it`,
    );
    return true;
  }
  try {
    await new WakeAsks(runtime.files, team.paths.wakeAsks).post(task.owner, { from: by, text, at: now });
  } catch (error) {
    runtime.out.stderr(`WARN ${shown} is closed and its line has no wake ask (${errorMessage(error)}): ${KIT_NAME} open ${task.owner}`);
    return true;
  }
  const said = closedWakeLine(await wakeClosedSession(runtime, team, team.config, team.roster, task.owner), shown, task.owner, isRightNow(task.priority));
  if (said !== undefined) {
    runtime.out.stderr(`${said} (${task.id} ${why})`);
  }
  return true;
}

/**
 * The owners of the tasks a waiting status raised (T6896, `register.raiseWaitedOn`): each hears, in one line per task,
 * which of its tasks rose and which wait raised it, as the note on the raise says. No wake ask is posted: a raised
 * review or approval ask is p1 or more urgent, which the idle pass wakes an idle owner for like any such task, a peer's
 * task wakes as its new priority does, and a right-now waiter's ask comes from {@link wakeWaitedOn}. Never the writer, nor a session `told` already heard of the task (an asked
 * session hears of its new task, at its raised priority). The sessions told.
 */
export async function tellRaised(runtime: CliRuntime, team: Team, by: string, verdict: Verdict<WriteResult>, told: readonly string[]): Promise<readonly string[]> {
  if (!verdict.ok) {
    return [];
  }
  const { task, events, state } = verdict.value;
  const reached: string[] = [];
  for (const event of events) {
    if (event.type !== 'update' || event.id === task.id || event.changes.priority === undefined) {
      continue;
    }
    const raised = state.tasks.get(event.id);
    if (raised === undefined || raised.owner === by || told.includes(raised.owner)) {
      continue;
    }
    const text = `your ${raised.id} "${raised.title}": ${event.note ?? `raised to ${priorityText(raised.priority)}`}`;
    if (await tellLine(runtime, team, by, raised.owner, text, `${raised.owner} was not told its ${raised.id} rose`)) {
      reached.push(raised.owner);
    }
  }
  return reached;
}

/**
 * Right-now work (p0 or above, T4414) a write left waiting on other sessions of the team ({@link TaskTree.waitsOn}):
 * each it newly waits on, by its add, a raised priority, a new owner or a new wait or need, gets a line saying what
 * (`T12 (p0, owner bravo) waits on your T7`) and a wake ask, and one teamrig closed reopens now, as `inbox add --wake
 * now` does: else the work waits for the receiver's next prompt, or for a closed one the idle pass's next minute. One
 * this write already told (`told`) gets the ask alone. Never the writer, nor a session of another team, whose wake
 * goes through its lead; nothing with the team's wakes off. The sessions it reached.
 */
export async function wakeWaitedOn(runtime: CliRuntime, team: Team, by: string, verdict: Verdict<WriteResult>, told: readonly string[]): Promise<readonly string[]> {
  if (!verdict.ok || !team.config.wake.enabled || !isRightNow(verdict.value.task.priority)) {
    return [];
  }
  const { task, before, state, elsewhere } = verdict.value;
  const now = runtime.clock.now();
  const tree = new TaskTree(state.tasks, new Date(now), team.zone, undefined, elsewhere);
  const earlier = new Set(before !== null && isRightNow(before.priority) ? tree.waitsOn(before).map((entry) => entry.session) : []);
  const place = { paths: team.paths, config: team.config, roster: async () => team.roster };
  const reached: string[] = [];
  for (const entry of tree.waitsOn(task)) {
    const { session } = entry;
    if (earlier.has(session) || session === by || !team.config.sessions.includes(session)) {
      continue;
    }
    const text = waitingOnYouText(entry);
    if (!told.includes(session) && !(await tellLine(runtime, team, by, session, text, `${session} was not told that ${task.id} waits on it`))) {
      continue;
    }
    runtime.out.stderr(`NOTE ${session} gets a wake ask: ${task.id} is a ${priorityText(task.priority)} waiting on it`);
    const problem = await askWake(runtime, place, { to: session, from: by, text }, now, true);
    if (problem !== undefined) {
      runtime.out.stderr(`WARN ${session} has the line, but ${problem}: ${KIT_NAME} inbox add --to ${session} --text "..." --wake now`);
    }
    reached.push(session);
  }
  return reached;
}

/** The most of a `set`'s note the line to a waited-on task's owner quotes ({@link tellWaitedOnOwners}). */
export const WAIT_NOTE_CHARS = 200;

/**
 * The owners of the tasks a `set` left its task waiting or verifying on anew (#2994): each hears `set T5 waiting on
 * your T7: <note, cut>` and is woken as `inbox add --wake now` wakes it (`tellAndWake`, its gate and its NOTE when
 * refused included), since a wait on a task is news to that task's owner only once the task finishes: a review handed
 * back by a wait on the author's task sat unread for hours. Any priority; a wait on another team's task goes to its
 * owner there. Never the writer, a finished task, nor a wait the task held before (a re-set that changes only the note);
 * a session right-now work already woke (`woken`, {@link wakeWaitedOn}) gets nothing more, one this write already told
 * (`told`) the wake alone. Not called for `set --ask`: the asked task is new work, which wakes its owner as its priority
 * does, as any handed task. The sessions of the writer's team it reached.
 */
export async function tellWaitedOnOwners(
  runtime: CliRuntime,
  team: Team,
  by: string,
  note: string | undefined,
  verdict: Verdict<WriteResult>,
  told: readonly string[],
  woken: readonly string[],
): Promise<readonly string[]> {
  if (!verdict.ok || (verdict.value.task.status !== 'waiting' && verdict.value.task.status !== 'verifying')) {
    return [];
  }
  const { task, before, state, elsewhere } = verdict.value;
  const own = team.paths.team;
  const earlier = before?.waits ?? [];
  const owners: { readonly team: string; readonly waited: Task }[] = [];
  for (const reason of task.waits) {
    if (reason.kind !== 'task' || earlier.some((held) => sameWait(held, reason))) {
      continue;
    }
    const local = state.tasks.get(reason.id);
    const owner = local === undefined ? elsewhere.get(reason.id) : { team: own, task: local };
    if (owner === undefined || owner.task.owner === by || owner.task.status === 'done' || owner.task.status === 'dropped') {
      continue;
    }
    if (owner.team === own && woken.includes(owner.task.owner)) {
      continue;
    }
    owners.push({ team: owner.team, waited: owner.task });
  }
  if (owners.length === 0) {
    return [];
  }
  // Loaded only when a line goes out: the inbox command is a lazy part of the CLI.
  const { tellAndWake } = await import('./inbox.ts');
  const sender = { from: { team: own, id: by }, paths: team.paths, config: team.config, roster: team.roster };
  // An inbox item is one line, and a verdict handed back often spans several: each run of whitespace becomes a space.
  const flat = (note ?? '').replace(/\s+/g, ' ').trim();
  const said = flat === '' ? '' : `: ${cut(flat, WAIT_NOTE_CHARS)}`;
  const reached: string[] = [];
  for (const { team: holder, waited } of owners) {
    const named = holder === own ? task.id : `${own}/${task.id}`;
    const text = `set ${named} waiting on your ${waited.id}${said}`;
    const inTeam = holder === own;
    if (await tellAndWake(runtime, sender, { team: holder, id: waited.owner }, text, inTeam && told.includes(waited.owner))) {
      if (inTeam) {
        reached.push(waited.owner);
      }
    }
  }
  return reached;
}

/**
 * The answer to a task's approval wait, told to its owner (T1422): the inbox line, and with the team's wakes on a wake
 * ask too (src/wake/asks.ts), as an `inbox add --wake now` line gets, so an idle tab wakes on it and the idle pass's
 * reopen of a closed one quotes it. A plain line is read only at the owner's next prompt, and an idle owner has none:
 * approved work sat 14 h. An ask that cannot be posted is a WARN, the line already told. True when the line was posted.
 */
export async function tellAnswer(runtime: CliRuntime, team: Team, by: string, to: string, text: string, unsent: string, shown = to): Promise<boolean> {
  const posted = await tellLine(runtime, team, by, to, text, unsent, shown);
  if (!posted || !team.config.wake.enabled) {
    return posted;
  }
  try {
    await new WakeAsks(runtime.files, team.paths.wakeAsks).post(to, { from: by, text, at: runtime.clock.now() });
  } catch (error) {
    runtime.out.stderr(`WARN ${shown} has the line, but its idle tab is not woken for it (${errorMessage(error)}): ${KIT_NAME} inbox add --to ${shown} --text "..." --wake now`);
  }
  return true;
}

/** Posts one inbox line, naming it on stderr, or naming `unsent` and why: a line that cannot be posted is never thrown. */
export async function tellLine(runtime: CliRuntime, team: Team, by: string, to: string, text: string, unsent: string, shown = to): Promise<boolean> {
  return postNamed(runtime, team.paths, new SecretScanner(team.config.register.secretPatterns), { to, from: by, text }, unsent, shown);
}

/** Posts one line to an inbox of the team at `paths`, naming it on stderr as `shown`, or naming `unsent` and why; true when posted. */
export async function postNamed(
  runtime: CliRuntime,
  paths: TeamPaths,
  secrets: SecretScanner,
  line: { readonly to: string; readonly from: string; readonly text: string },
  unsent: string,
  shown: string,
): Promise<boolean> {
  const { inboxes } = inboxDepsOf(runtime, paths);
  const problem = await postNotice(inboxes, secrets, { ...line, now: new Date(runtime.clock.now()) });
  runtime.out.stderr(problem === undefined ? `NOTE ${shown} has an inbox line: ${line.text}` : `WARN ${unsent}: ${problem}`);
  return problem === undefined;
}

/**
 * Posts a notice line that follows a register write: why it was not posted, else undefined. postLine names a line it
 * refuses but throws the inbox file's own write error (a full disk, a file another program holds); that becomes the
 * reason here, so the command whose register write already landed warns and exits 0, never FAILED, and its other
 * lines still post (#745).
 */
export async function postNotice(inboxes: Inboxes, secrets: SecretScanner, input: PostInput): Promise<string | undefined> {
  try {
    return await postLine(inboxes, secrets, input);
  } catch (error) {
    return `the inbox write failed (${errorMessage(error)})`;
  }
}
