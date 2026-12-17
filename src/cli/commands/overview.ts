import { formatEndTime, formatPct } from '../../budget/format.ts';
import { DOCUMENT_CONNECTORS } from '../../composition/document-connectors.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import type { KitConfig } from '../../config/types.ts';
import { parseTypedInstant, typedTimeHint } from '../../core/time.ts';
import type { TimeZone } from '../../core/zone.ts';
import type { DecisionsBody, ServedCall, ServedHold } from '../../interface/index.ts';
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
  for (const line of groupLines(config)) {
    runtime.out.stdout(line);
  }
  for (const line of overviewLines(read.body, `${zone.weekdayMinute(new Date(read.body.since))} (${window.label(meetingEnded)})`, zone)) {
    runtime.out.stdout(line);
  }
  for (const problem of read.problems) {
    runtime.out.stdout(`PROBLEM ${problem}`);
  }
  return EXIT.ok;
}

/**
 * The team's groups, which the text opens with (T7252): one line per leader in tree order, indented by its level,
 * naming the sessions it leads directly, so the owner reads who answers to whom before the calls they made. None on a
 * team with no sub-leads, where the lead leads everyone and the line would say nothing `who` does not.
 */
export function groupLines(config: Pick<KitConfig, 'sessions' | 'roles' | 'leads'>): string[] {
  if (Object.keys(config.leads).length === 0) {
    return [];
  }
  const tree = new LeadTree(config);
  const leaders = tree.rows().filter(({ id }) => tree.isLeader(id));
  if (leaders.length === 0) {
    return [];
  }
  return [
    `GROUPS ${leaders.length} under lead ${tree.lead}:`,
    ...leaders.map(({ id, depth }) => {
      const members = tree.membersOf(id);
      return `${'  '.repeat(depth + 1)}${id} leads ${members.length}: ${members.join(', ')}`;
    }),
  ];
}

/**
 * The text the owner reads: the owner's decisions, then the leaders' calls with those on what the owner set first and
 * their budget cuts, stops and lifts last.
 */
export function overviewLines(body: Pick<DecisionsBody, 'calls' | 'holds'>, since: string, zone: TimeZone): string[] {
  const { calls, holds } = body;
  const approvals = calls.filter((call) => call.category === 'approval');
  const owner = calls.filter((call) => call.category !== 'approval' && call.kind === 'owner');
  const leaders = leaderRows(calls, holds, zone);
  if (calls.length === 0 && holds.length === 0) {
    return [`NO DECISIONS since ${since}: neither the owner nor a leader made a call`];
  }
  const lines = [`DECISIONS since ${since}: ${owner.length} by the owner, ${leaders.rows.length} by leaders, ${approvals.length} approvals`];
  if (owner.length > 0) {
    lines.push(`OWNER'S DECISIONS ${owner.length}:`, ...owner.map((call) => `  ${callText(call, zone)}`));
  }
  if (leaders.rows.length > 0) {
    lines.push(`LEADERS' CALLS ${leaders.rows.length}, ${leaders.onOwners} on what the owner set (!):`, ...leaders.rows);
  }
  if (approvals.length > 0) {
    lines.push(`APPROVALS ${approvals.length}: ${[...new Set(approvals.map((call) => call.task))].join(', ')}`);
  }
  return lines;
}

/**
 * The daily meeting agenda's LEADERS' CALLS block (T5682): each leader's call in the agenda's window, those on what the
 * owner set first, marked `!`, so the owner hears them in the meeting. The owner's own decisions and the approvals stay
 * out: the owner made the first, and an approval is a leader's job. The budget cuts, stops and lifts come last. No
 * block when no leader made a call.
 */
export function agendaCallLines(body: Pick<DecisionsBody, 'calls' | 'holds'>, zone: TimeZone, command: string): string[] {
  const leaders = leaderRows(body.calls, body.holds, zone);
  if (leaders.rows.length === 0) {
    return [];
  }
  return listed(`LEADERS' CALLS ${leaders.rows.length} since the meeting before, ${leaders.onOwners} on what the owner set (!)`, leaders.rows, `${command} overview`);
}

/** The leaders' calls as rows, those on what the owner set first and marked `!`, then the rest, then the holds. */
function leaderRows(calls: readonly ServedCall[], holds: readonly ServedHold[], zone: TimeZone): { readonly rows: readonly string[]; readonly onOwners: number } {
  const leaders = calls.filter((call) => call.category !== 'approval' && call.kind === 'lead');
  const onOwners = leaders.filter((call) => call.ownerSet);
  const rest = leaders.filter((call) => !call.ownerSet);
  const rows = [...onOwners.map((call) => `! ${callText(call, zone)}`), ...rest.map((call) => `  ${callText(call, zone)}`), ...holds.map((hold) => `  ${holdText(hold, zone)}`)];
  return { rows, onOwners: onOwners.length };
}

/**
 * One budget call as a line: `Tue 01-08 09:00 UTC alpha budget stop until 18:00 UTC by lead, why: "owner order"`. It
 * names a session, as a hold is on one and no task; a lift says its part and the week's use it stops at.
 */
function holdText(hold: ServedHold, zone: TimeZone): string {
  const who = hold.group ? `${hold.session}'s group` : hold.session;
  const until = formatEndTime(Date.parse(hold.endsAt), zone);
  const lift = hold.partPct === null || hold.stopPct === null ? '' : ` to ${formatPct(hold.partPct)} of its parent's daily budget, stopping at ${formatPct(hold.stopPct)} of the week,`;
  const why = hold.why === null ? 'none given' : `"${hold.why}"`;
  return `${zone.weekdayMinute(new Date(hold.at))} ${who} budget ${hold.kind}${lift} until ${until} by ${hold.by}, why: ${why}`;
}

/**
 * One call as a line. The title is JSON-quoted, as `replies` writes a thread's (security T6901 C2): an imported title is
 * its author's text, and a `"` in it would otherwise close the quote and pass what follows for the line's own fields.
 */
function callText(call: ServedCall, zone: TimeZone): string {
  const title = call.title === null ? '' : ` ${JSON.stringify(call.title.text)}`;
  const changes = call.changes.map((change) => `${change.field} ${change.from ?? 'none'} -> ${change.to ?? 'none'}`).join(', ');
  const why = call.why === null ? 'none given' : `"${call.why}"`;
  const outcome = call.outcome === null ? 'no longer in the working set' : call.outcome;
  // A change names its field, which says more than its category (`due` over `dates`); an order or a decision has none.
  return `${zone.weekdayMinute(new Date(call.at))} ${call.task}${title} ${changes === '' ? call.category : changes} by ${call.by}, why: ${why} -> ${outcome}`;
}
