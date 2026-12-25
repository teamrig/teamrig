import type { Roster } from '../../config/roster.ts';
import type { FollowWaiter } from '../../delivery/follow-waits.ts';
import type { LockWaiter, Withdrawal } from '../../delivery/host-lock.ts';
import { deliveryPlaces } from '../../delivery/places.ts';
import { ENV } from '../../core/home.ts';
import type { TimeZone } from '../../core/zone.ts';
import type { KitConfig } from '../../config/types.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { followWaitsOf, hostLockOf } from '../delivery-ports.ts';
import { lineAdmissionOf } from '../line-admission.ts';
import { openTeamKit, requireConfig, rosterOf, teamZone, type Kit } from '../kit.ts';
import { identityOf } from '../host.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { postUrgentLine } from '../urgent-line.ts';
import { tabSessionOf } from './tab-session.ts';

/**
 * The session whose steps are withdrawn: `--session` or `$TEAMRIG_SESSION`, else the session this Claude Code tab is
 * bound to. A tab bound to a session withdraws only that session's steps, so naming another one there is refused.
 */
async function ownSessionOf(args: ParsedArgs, runtime: CliRuntime, kit: Kit, roster: Roster): Promise<string> {
  const session = await tabSessionOf(args, runtime, kit, roster, 'withdraws only its own steps');
  if (session === undefined) {
    throw new UsageError(`--session (or $${ENV.session}) is required outside a tab bound to a session`);
  }
  return session;
}

/** Which of the session's waiting steps to withdraw: `--all`, or those whose purpose holds `--what`; undefined for neither. */
function chosenOf(args: ParsedArgs): { readonly picks: (waiter: Pick<LockWaiter, 'purpose'>) => boolean; readonly text: string | undefined } | undefined {
  const what = args.flags.get('what');
  const all = args.switches.has('all');
  if (what !== undefined && all) {
    throw new UsageError('give --what <text> or --all, not both');
  }
  if (all) {
    return { picks: () => true, text: undefined };
  }
  if (what === undefined) {
    return undefined;
  }
  if (what.trim() === '') {
    throw new UsageError("--what names text in the step's purpose, such as a queued step's label or a merge's repository");
  }
  return { picks: (waiter) => waiter.purpose.includes(what), text: what };
}

function sinceText(waiter: Pick<LockWaiter, 'arrivedAt'>, zone: TimeZone): string {
  return `waiting since ${zone.minute(new Date(waiter.arrivedAt))}`;
}

/** A step still waiting on the tasks it follows (T3461), before it joins the host lock's line: `on T12, T15, waiting since ...`. */
function followText(waiter: FollowWaiter, zone: TimeZone): string {
  return `on ${waiter.follows.join(', ')}, ${sinceText(waiter, zone)}`;
}

function noneText(session: string, what: string | undefined): string {
  return `NONE no step of ${session} waits for the host lock or on the tasks it follows${what === undefined ? '' : ` with "${what}" in its purpose`}`;
}

/**
 * The line printed for one ticket: withdrawn, or why it was not (its step went first, or an older teamrig queued it),
 * its wait on the zone's clock.
 */
export function withdrawalText(withdrawal: Withdrawal, zone: TimeZone): string {
  const { waiter } = withdrawal;
  switch (withdrawal.kind) {
    case 'withdrawn':
      return `WITHDRAWN ${waiter.purpose}, ${sinceText(waiter, zone)}: it stops at its next look`;
    case 'running':
      return `RUNNING ${waiter.purpose}: it took its turn first and runs (pid ${waiter.pid})`;
    case 'left':
      return `LEFT ${waiter.purpose}: it left the line first, having run or given up`;
    case 'kept':
      return `KEPT ${waiter.purpose}, ${sinceText(waiter, zone)}: an older teamrig queued it and runs it anyway (pid ${waiter.pid})`;
  }
}

/**
 * Wakes `session` with the steps withdrawn for it from outside its tab: a shell whose host tells no session id, the
 * owner's own, given `--session`. A withdrawn detached step's end line wakes no one (detached-run.ts), so without this
 * the session would wait on a step that never runs. A session that withdrew its own steps read them here: no line.
 */
async function tellFromOutside(args: ParsedArgs, runtime: CliRuntime, kit: Kit, config: KitConfig, session: string, purposes: readonly string[]): Promise<void> {
  if (purposes.length === 0 || args.flags.get('session') === undefined || identityOf(runtime).sessionId !== undefined) {
    return;
  }
  const text = `teamrig withdraw, run outside your tab, took these waiting steps of yours out, so none of them runs: ${purposes.join('; ')}`;
  const problem = await postUrgentLine(runtime, kit, config, { to: session, from: config.register.ownerSource, text });
  if (problem !== undefined) {
    runtime.out.stderr(`${session} was not told of the withdrawal: ${problem}`);
  }
}

/**
 * `teamrig withdraw (--what <text> | --all)`: takes this session's steps that wait for the host lock (queue, merge,
 * deploy) out of its line, and those still waiting on the tasks they follow (`--after`, T3461) out of that wait, so a
 * re-ordered or abandoned step leaves it; each stops at its next look and runs nothing.
 * From a shell outside the session's tab it wakes the session with what it withdrew. With neither flag it lists them and is refused. Exit 0 when each chosen step was withdrawn or none waits, 1 when
 * one went first or was queued by an older teamrig, 2 refused.
 */
export async function withdraw(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const chosen = chosenOf(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const session = await ownSessionOf(args, runtime, kit, await rosterOf(runtime, kit, config));
  const zone = teamZone(config, runtime);
  const lock = hostLockOf(runtime, deliveryPlaces(config.delivery, kit.paths).hostLock, config.delivery.queue, config.open.headroom, lineAdmissionOf(runtime, kit, config), zone);
  const follows = followWaitsOf(runtime, deliveryPlaces(config.delivery, kit.paths).hostLock);
  if (chosen === undefined) {
    const waiting = (await lock.line()).filter((waiter) => waiter.session === session);
    const following = (await follows.list()).filter((waiter) => waiter.session === session);
    if (waiting.length === 0 && following.length === 0) {
      runtime.out.stdout(noneText(session, undefined));
      return EXIT.ok;
    }
    for (const waiter of waiting) {
      runtime.out.stdout(`WAITING ${waiter.purpose}, ${sinceText(waiter, zone)} (pid ${waiter.pid})`);
    }
    for (const waiter of following) {
      runtime.out.stdout(`WAITING ${waiter.purpose}, ${followText(waiter, zone)} (pid ${waiter.pid})`);
    }
    throw new RefusedError('name the steps to withdraw: --what <text in their purpose> or --all');
  }
  const done = await lock.withdraw(session, chosen.picks);
  const unfollowed = await follows.withdraw(session, chosen.picks);
  if (done.length === 0 && unfollowed.length === 0) {
    runtime.out.stdout(noneText(session, chosen.text));
    return EXIT.ok;
  }
  for (const withdrawal of done) {
    runtime.out.stdout(withdrawalText(withdrawal, zone));
  }
  for (const waiter of unfollowed) {
    runtime.out.stdout(`WITHDRAWN ${waiter.purpose}, ${followText(waiter, zone)}: it stops at its next look`);
  }
  const withdrawn = [...done.filter(({ kind }) => kind === 'withdrawn').map(({ waiter }) => waiter), ...unfollowed];
  await tellFromOutside(args, runtime, kit, config, session, withdrawn.map(({ purpose }) => purpose));
  return done.every((withdrawal) => withdrawal.kind === 'withdrawn') ? EXIT.ok : EXIT.failed;
}
