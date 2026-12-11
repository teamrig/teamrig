import { DOCUMENT_CONNECTORS } from '../../composition/document-connectors.ts';
import { parseTypedInstant, typedTimeHint } from '../../core/time.ts';
import type { TimeZone } from '../../core/zone.ts';
import type { ServedCall } from '../../interface/index.ts';
import { listed } from '../../meeting/agenda.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { openTeamKit, requireConfig, teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { DECISIONS_WINDOW_MS, readDecisions } from './read-decisions.ts';

const DAY_MS = 24 * 3_600_000;

/** Where the listed calls start, and the words the header names it by. */
interface Window {
  readonly sinceOf: (meetingEnded: number | null, now: number) => number;
  readonly label: (meetingEnded: number | null) => string;
}

/**
 * The window `--since` names: `meeting` (the default) from the owner's last finished meeting, else the last 7 days
 * when none has ended; `24h` or `7d` back from now; or a typed time on the team's clock. Anything else is refused.
 */
export function windowOf(since: string | undefined, now: number, zone: TimeZone): Window {
  const text = since ?? 'meeting';
  if (text === 'meeting') {
    return {
      sinceOf: (meetingEnded, at) => meetingEnded ?? at - DECISIONS_WINDOW_MS,
      label: (meetingEnded) => (meetingEnded === null ? 'no meeting has ended, so the last 7 days' : 'since the last meeting'),
    };
  }
  if (text === '24h' || text === '7d') {
    const back = text === '24h' ? DAY_MS : DECISIONS_WINDOW_MS;
    return { sinceOf: (_meetingEnded, at) => at - back, label: () => (text === '24h' ? 'the last 24 hours' : 'the last 7 days') };
  }
  const at = parseTypedInstant(text, now, zone);
  if (at === undefined || at.getTime() > now) {
    throw new UsageError(`--since takes meeting, 24h, 7d or a past time (${typedTimeHint(zone, now)}), not "${text}"`, 'overview');
  }
  return { sinceOf: () => at.getTime(), label: () => 'since the time given' };
}

/**
 * `overview [--since meeting|24h|7d|<time>] [--json]` (T5682): the owner's decisions and the leaders' calls on this
 * team's register in the window, each with what it changed, why and what came of it; a leader's call on what the
 * owner set first, approvals folded to one count line. `--json` prints the `decisions` document's body for the same
 * window. Reads the register, the meeting file and the config; writes nothing.
 */
export async function overview(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const zone = teamZone(config, runtime);
  const window = windowOf(args.flags.get('since'), runtime.clock.now(), zone);
  const read = await readDecisions({ runtime, kit, config }, DOCUMENT_CONNECTORS, window.sinceOf);
  if (args.switches.has('json')) {
    runtime.out.stdout(JSON.stringify({ ...read.body, problems: read.problems }));
    return EXIT.ok;
  }
  const meetingEnded = read.body.meetingEnded === null ? null : Date.parse(read.body.meetingEnded);
  for (const line of overviewLines(read.body.calls, `${zone.weekdayMinute(new Date(read.body.since))} (${window.label(meetingEnded)})`, zone)) {
    runtime.out.stdout(line);
  }
  for (const problem of read.problems) {
    runtime.out.stdout(`PROBLEM ${problem}`);
  }
  return EXIT.ok;
}

/** The text the owner reads: the owner's decisions, then the leaders' calls with those on what the owner set first. */
export function overviewLines(calls: readonly ServedCall[], since: string, zone: TimeZone): string[] {
  const approvals = calls.filter((call) => call.category === 'approval');
  const owner = calls.filter((call) => call.category !== 'approval' && call.kind === 'owner');
  const leaders = calls.filter((call) => call.category !== 'approval' && call.kind === 'lead');
  if (calls.length === 0) {
    return [`NO DECISIONS since ${since}: neither the owner nor a leader made a call`];
  }
  const lines = [`DECISIONS since ${since}: ${owner.length} by the owner, ${leaders.length} by leaders, ${approvals.length} approvals`];
  if (owner.length > 0) {
    lines.push(`OWNER'S DECISIONS ${owner.length}:`, ...owner.map((call) => `  ${callText(call, zone)}`));
  }
  if (leaders.length > 0) {
    const onOwners = leaders.filter((call) => call.ownerSet);
    const rest = leaders.filter((call) => !call.ownerSet);
    lines.push(`LEADERS' CALLS ${leaders.length}, ${onOwners.length} on what the owner set (!):`, ...onOwners.map((call) => `! ${callText(call, zone)}`), ...rest.map((call) => `  ${callText(call, zone)}`));
  }
  if (approvals.length > 0) {
    lines.push(`APPROVALS ${approvals.length}: ${[...new Set(approvals.map((call) => call.task))].join(', ')}`);
  }
  return lines;
}

/**
 * The daily meeting agenda's LEADERS' CALLS block (T5682): each leader's call in the agenda's window, those on what the
 * owner set first, marked `!`, so the owner hears them in the meeting. The owner's own decisions and the approvals stay
 * out: the owner made the first, and an approval is a leader's job. No block when no leader made a call.
 */
export function agendaCallLines(calls: readonly ServedCall[], zone: TimeZone, command: string): string[] {
  const leaders = calls.filter((call) => call.category !== 'approval' && call.kind === 'lead');
  if (leaders.length === 0) {
    return [];
  }
  const onOwners = leaders.filter((call) => call.ownerSet);
  const rows = [...onOwners.map((call) => `! ${callText(call, zone)}`), ...leaders.filter((call) => !call.ownerSet).map((call) => `  ${callText(call, zone)}`)];
  return listed(`LEADERS' CALLS ${leaders.length} since the meeting before, ${onOwners.length} on what the owner set (!)`, rows, `${command} overview`);
}

function callText(call: ServedCall, zone: TimeZone): string {
  const title = call.title === null ? '' : ` "${call.title.text}"`;
  const changes = call.changes.map((change) => `${change.field} ${change.from ?? 'none'} -> ${change.to ?? 'none'}`).join(', ');
  const why = call.why === null ? 'none given' : `"${call.why}"`;
  const outcome = call.outcome === null ? 'no longer in the working set' : call.outcome;
  // A change names its field, which says more than its category (`due` over `dates`); an order or a decision has none.
  return `${zone.weekdayMinute(new Date(call.at))} ${call.task}${title} ${changes === '' ? call.category : changes} by ${call.by}, why: ${why} -> ${outcome}`;
}
