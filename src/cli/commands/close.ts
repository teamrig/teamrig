import { KIT_NAME } from '../../core/home.ts';
import { onePositional, type ParsedArgs } from '../args.ts';
import { closeSession } from '../close-session.ts';
import { recordHostNameOf } from '../host.ts';
import { closableText, idleFactsOf, idleVerdictOf } from '../idle-check.ts';
import { restCapOf } from '../idle-pass.ts';
import type { LaunchedRun } from '../../open/launched-runs.ts';
import { endSecondTab, secondTabsOf, secondTabText } from '../second-tabs.ts';
import { callerOf } from '../inputs.ts';
import { findTeam, openKit, requireConfig, rosterOf, sessionIdOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { tabCapExcessOf, tabCapHoldOf } from '../tab-cap.ts';
import { sessionProjectOf } from './setup.ts';

/**
 * `close <id|name> --session <lead> [--project <dir>] [--yes]`: (the lead only) ends an idle session's Claude Code
 * and its tab to free the host, and logs the close (`state/session-log.jsonl`); `teamrig open` then resumes its
 * last Claude Code session. It refuses what `idleVerdictOf` keeps open (src/cli/idle-check.ts): the lead and the
 * delivery owner, a session not running, one with an urgent line waiting to wake it or work its budget lets it start (p0 only while its budget holds
 * or a short day pauses it, p1 and p0 in the budget's quiet hours, p0 alone when they block, plus the work another session waits on unless a stop holds it: `restCapOf`) or a time wait of its own
 * ending soon, one quiet under `open.headroom.closeIdleMinutes` (the line, the work and the quiet minutes skipped once
 * its refresh is ready: its context is in its handover, and `open` starts it fresh on it, which takes them: T6535,
 * T6550), one in a turn, at a tool call or waiting on a
 * decision it put to the person, one running background work or shells, and one whose last session is too big or old
 * to resume. A team past `open.headroom.maxTabs` lets its lowest-ranked sessions close with work they could start
 * (`tabCapExcessOf`); every other check still holds them.
 * Without --yes it shows the close and ends nothing. A session running in a second tab, beside its own (`secondTabsOf`),
 * has that second tab closed first, with no idle check, and its own tab kept (T7569).
 */
export async function close(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = onePositional(args, 'id|name');
  const found = await findTeam(runtime);
  const kit = await openKit(runtime, found.team);
  const config = requireConfig(kit, runtime, 'read');
  const roster = await rosterOf(runtime, kit, config);
  const by = sessionIdOf(roster, callerOf(args.flags, runtime.env));
  if (by !== roster.holderOf('lead')) {
    throw new RefusedError('only the lead closes a session');
  }
  const id = sessionIdOf(roster, target);
  const name = roster.nameOf(id) ?? id;
  const seconds = await secondTabsOf(runtime, kit.paths, roster.ids, id);
  if (seconds !== undefined && seconds.length > 0) {
    return closeSecondTabs(runtime, `${name} (session ${id})`, seconds, args.switches.has('yes'));
  }
  const project = await sessionProjectOf(runtime, config, id, args.flags.get('project'), found.from);
  const facts = await idleFactsOf(runtime, kit, config, roster);
  const cap = await restCapOf(runtime, kit, config, roster, { id, tasks: facts.tasks, elsewhere: facts.elsewhere }, Number.POSITIVE_INFINITY);
  const heldByCap = tabCapHoldOf(await tabCapExcessOf(runtime, kit, config, roster, facts), id);
  const verdict = await idleVerdictOf(runtime, config, roster, facts, id, { ...cap, project, heldByCap, readyClosesAtOnce: true });
  if (verdict.kind !== 'close') {
    throw new RefusedError(verdict.why);
  }
  const { closable } = verdict;
  const held = heldByCap === undefined ? '' : `, its work held: ${heldByCap}`;
  const what = `${name} (session ${id}): ${closableText(closable)}${held}`;
  // A ready refresh reopens fresh on its handover (open.ts, T2354), not in its last host session.
  const ready = facts.readyHandovers.has(id);
  if (!args.switches.has('yes')) {
    const reopen = ready ? 'starts it fresh on its handover' : `resumes ${recordHostNameOf(runtime, closable.record)} session ${closable.record.hostSession}`;
    runtime.out.stdout(`CLOSE ${what}; ${KIT_NAME} open ${name} ${reopen}. Run again with --yes to close it`);
    return EXIT.ok;
  }
  const problem = await closeSession(runtime, kit, config, roster, { id, by, closable });
  if (problem !== undefined) {
    throw new RefusedError(`${name} (session ${id}) was not closed: ${problem}`);
  }
  runtime.out.stdout(`CLOSED ${what}, now free; ${KIT_NAME} open ${name} ${ready ? 'starts it fresh on its handover' : 'resumes it'}`);
  return EXIT.ok;
}

/**
 * Ends each second tab of `who` (`secondTabsOf`), whatever its quiet: it works beside the session's own tab on the same
 * tasks, so no idle check keeps it (T7569). The session's own tab runs on; a later close closes it. Without `yes` it
 * only lists them. Exit 0, or failed when one would not end.
 */
async function closeSecondTabs(runtime: CliRuntime, who: string, seconds: readonly LaunchedRun[], yes: boolean): Promise<ExitCode> {
  if (!yes) {
    for (const tab of seconds) {
      runtime.out.stdout(`CLOSE second tab of ${who}: ${secondTabText(tab)}; its own tab runs on. Run again with --yes to close it`);
    }
    return EXIT.ok;
  }
  let failed = false;
  for (const tab of seconds) {
    const problem = await endSecondTab(runtime, tab);
    failed ||= problem !== undefined;
    runtime.out.stdout(problem === undefined ? `CLOSED second tab of ${who}: ${secondTabText(tab)}; its own tab runs on` : `FAILED second tab of ${who}: ${secondTabText(tab)} was not closed: ${problem}`);
  }
  return failed ? EXIT.failed : EXIT.ok;
}
