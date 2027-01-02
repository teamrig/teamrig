import type { KitConfig } from '../config/types.ts';
import { errorMessage } from '../core/guards.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import type { FollowTold, ToldKind } from '../delivery/follow-told.ts';
import type { FollowWaiter, FollowWaits } from '../delivery/follow-waits.ts';
import type { PendingFollow } from '../delivery/follows.ts';
import { minutesText } from '../delivery/schedule.ts';
import type { RegisterState } from '../register/fold.ts';
import type { JsonlEventLog } from '../register/store.ts';
import type { Say } from './delivery-ports.ts';
import { postInboxLine } from './holder-team.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import { postUrgentLine } from './urgent-line.ts';

/** What the alert of a step waiting on the tasks it follows reads and writes, and the session whose step it is. */
export interface FollowAlertContext {
  readonly runtime: CliRuntime;
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly say: Say;
  readonly session: string;
  readonly waits: Pick<FollowWaits, 'list'>;
  readonly told: FollowTold;
  readonly register: Pick<JsonlEventLog, 'read'>;
}

/** The task's id now: a followed id that moved is the new one, which the marks are kept under. */
function currentId(state: RegisterState, id: string): string {
  return state.tasks.get(id)?.id ?? id;
}

/**
 * Whether the waiting step is this team's: every team on the host keeps its records beside the one host lock, and
 * session and task ids repeat between teams. A record an older teamrig wrote names no team, so its session decides.
 */
function isOurs({ kit, config }: FollowAlertContext, waiter: FollowWaiter): boolean {
  return waiter.team === undefined ? config.sessions.includes(waiter.session) : waiter.team === kit.paths.team;
}

/** How many of the waiting steps each session queued, the most first: `alpha 2, beta 1`. */
function sessionCounts(waiters: readonly FollowWaiter[]): string {
  const counts = new Map<string, number>();
  for (const { session } of waiters) {
    counts.set(session, (counts.get(session) ?? 0) + 1);
  }
  return [...counts].sort(([, a], [, b]) => b - a).map(([session, count]) => `${session} ${count}`).join(', ');
}

/** `<n> queued step(s) wait(s) on <task>`, as the lead's line and the step's own log both begin. */
function waitingText(waiters: readonly FollowWaiter[], task: PendingFollow): string {
  const steps = waiters.length === 1 ? '1 queued step waits' : `${waiters.length} queued steps wait`;
  return `${steps} on ${task.id}`;
}

function alertText(waiters: readonly FollowWaiter[], task: PendingFollow, kind: ToldKind, now: number): string {
  const since = Math.min(...waiters.map(({ arrivedAt }) => Date.parse(arrivedAt)));
  const waited = minutesText(Math.round((now - since) / MS_PER_MINUTE));
  const held = waiters.length === 1 ? 'it waits on, holding' : 'they wait on, holding';
  const unowned = kind === 'urgent' ? `; no session on the team owns ${task.id}, so nobody lands it: teamrig update ${task.id} --owner <session> gives it one` : '';
  return `${waitingText(waiters, task)} (${task.status}, owner ${task.owner}), the longest for ${waited}: ${sessionCounts(waiters)}; ${held} no place in line; teamrig pipeline lists them${unowned}`;
}

/** Posts the one line about `task`, its claim given back when it was not posted; why not, else undefined. */
async function postClaimed(context: FollowAlertContext, task: PendingFollow, kind: ToldKind, text: string): Promise<string | undefined> {
  const { runtime, kit, config, session, told } = context;
  const post = kind === 'urgent' ? postUrgentLine : postInboxLine;
  let problem: string | undefined;
  try {
    problem = await post(runtime, kit, config, { to: config.roles.lead, from: session, text });
  } catch (error) {
    problem = errorMessage(error);
  }
  if (problem !== undefined) {
    await told.giveBack(task.id, kind);
  }
  return problem;
}

async function alertOfTask(context: FollowAlertContext, ours: readonly FollowWaiter[], state: RegisterState, task: PendingFollow): Promise<void> {
  const { runtime, config, say, session, told } = context;
  const waiters = ours.filter(({ follows }) => follows.some((id) => currentId(state, id) === task.id));
  const kind: ToldKind = config.sessions.includes(task.owner) ? 'plain' : 'urgent';
  // No record left: each was withdrawn since the look, so nothing waits and a later step's claim stays free.
  if (waiters.length === 0 || !(await told.claim(task.id, kind, session))) {
    return;
  }
  const lead = config.roles.lead;
  const problem = await postClaimed(context, task, kind, alertText(waiters, task, kind, runtime.clock.now()));
  say(problem === undefined ? `told ${lead}: ${waitingText(waiters, task)}` : `its alert was not posted to ${lead}'s inbox: ${problem}`);
}

/**
 * Tells the lead of the tasks queued steps have waited `delivery.queue.afterAlertMinutes` on (T8255): one line per
 * task, however many steps wait on it, until it lands. The line wakes the lead only when no session on the team owns
 * the task, since its owner lands it otherwise. A failure is said in the step's log and never ends the step.
 */
export async function alertFollowWaits(context: FollowAlertContext, pending: readonly PendingFollow[]): Promise<void> {
  try {
    const ours = (await context.waits.list()).filter((waiter) => isOurs(context, waiter));
    const { state } = await context.register.read();
    for (const task of pending) {
      await alertOfTask(context, ours, state, task);
    }
  } catch (error) {
    context.say(`its alert was not posted to ${context.config.roles.lead}'s inbox: ${errorMessage(error)}`);
  }
}

/** Forgets that the lead was told of `follows`, which have all landed, so one set back to work is told of again; a failure is only said. */
export async function forgetLandedFollows({ register, told, say }: Pick<FollowAlertContext, 'register' | 'told' | 'say'>, follows: readonly string[]): Promise<void> {
  try {
    const { state } = await register.read();
    for (const id of follows) {
      await told.landed(currentId(state, id));
    }
  } catch (error) {
    say(`the lead may not be told of a later wait on ${follows.join(', ')}: ${errorMessage(error)}`);
  }
}
