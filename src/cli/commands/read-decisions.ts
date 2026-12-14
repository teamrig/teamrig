import { CutLog } from '../../budget/cut.ts';
import { LiftLog } from '../../budget/lift.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import type { KitConfig } from '../../config/types.ts';
import { splitAddress } from '../../core/address.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { decisionsBody, type Connector, type DecisionsBody } from '../../interface/index.ts';
import { MeetingStore, phaseOf, stoppedAt, type Meeting } from '../../meeting/state.ts';
import { callRows } from '../../register/calls.ts';
import { layoutPaths } from '../../register/layout.ts';
import type { Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { eventsSinceOf, servedPathOf, stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';

/** How far back the calls reach when the last meeting ended later than this, so a reader can show the last week. */
export const DECISIONS_WINDOW_MS = 7 * 24 * 3_600_000;

/**
 * When the owner's last finished meeting stopped: its end or lapse, or while one is open, the end of the one before
 * it; null when none has. What the owner heard in it is what "since the meeting" leaves out.
 */
export function meetingEndOf(meeting: Meeting | undefined, now: number): number | null {
  const phase = phaseOf(meeting, now);
  const stopped = stoppedAt(phase);
  if (stopped !== undefined) {
    return stopped;
  }
  return phase.kind === 'open' && phase.meeting.since !== null ? Date.parse(phase.meeting.since) : null;
}

/**
 * `decisions` (T5682): the owner's decisions and the leaders' calls on the team's register, from the last meeting's end
 * or a week back, the earlier, to now, each with what it changed and why, as `teamrig overview` lists them. It reads
 * the config (the owner's marker, the lead tree, the secret shapes), the meeting file, the snapshot and the events
 * after it, the archive when the window reaches past the working set, and the budget's cut and lift logs, whose
 * cuts, stops and lifts are the leaders' budget calls. Only this team's register: a parent team's
 * lead counts as a leader here (`<team>/<id>`), and a team below is read by its own run.
 */
export function decisionsSource(connectors: readonly Connector[]): (scope: ReadScope) => DocumentSource {
  return (scope) => {
    const { runtime, kit, config } = scope;
    const layout = layoutPaths(kit.paths.events);
    return {
      async parts() {
        return {
          document: 'decisions',
          args: [['team', kit.paths.team]],
          stamps: [
            ...(await stampsOf(runtime, [kit.load.path, kit.paths.meeting, layout.snapshot, layout.tail, kit.paths.cuts, kit.paths.lifts])),
            // A segment is written once and counts by name, as in `tasks`.
            (await runtime.files.list(layout.archive)).join(','),
          ],
        };
      },
      build: () => readDecisions({ runtime, kit, config }, connectors, documentSince),
    };
  };
}

/** The `decisions` document's window start: the last meeting's end or a week back, the earlier. */
export function documentSince(meetingEnded: number | null, now: number): number {
  return Math.min(now - DECISIONS_WINDOW_MS, meetingEnded ?? now);
}

/** What the calls are read from: the team's kit and its config. */
export interface DecisionsScope {
  readonly runtime: CliRuntime;
  readonly kit: Kit;
  readonly config: KitConfig;
}

/** The decisions body and what could only partly be read. */
export interface DecisionsRead {
  readonly body: DecisionsBody;
  readonly problems: readonly string[];
}

/**
 * The owner's decisions and the leaders' calls from `sinceOf(meetingEnded, now)` to now, as the `decisions` document
 * and `teamrig overview` both serve them, so the two never differ on a row.
 */
export async function readDecisions(scope: DecisionsScope, connectors: readonly Connector[], sinceOf: (meetingEnded: number | null, now: number) => number): Promise<DecisionsRead> {
  const { runtime, kit, config } = scope;
  const now = runtime.clock.now();
  const meetingEnded = meetingEndOf(await new MeetingStore(runtime.files, kit.paths.meeting).read(), now);
  const since = sinceOf(meetingEnded, now);
  const read = await eventsSinceOf(runtime, kit.paths, layoutPaths(kit.paths.events), since);
  const tree = new LeadTree(config);
  const rows = callRows({
    atStart: read.atStart,
    events: read.events,
    since,
    until: now,
    ownerSource: config.register.ownerSource,
    isLeader: (by) => tree.isLeader(by) || splitAddress(by)?.team !== undefined,
  });
  const cuts = await new CutLog(runtime.files, kit.paths.cuts).read();
  const lifts = await new LiftLog(runtime.files, kit.paths.lifts).read();
  const body = decisionsBody({
    since,
    until: now,
    meetingEnded,
    rows,
    tasks: read.tasks,
    budgetCuts: cuts.cuts,
    lifts: lifts.lifts,
    connectors,
    shapes: new SecretScanner(config.register.secretPatterns),
  });
  const logs = [
    [kit.paths.cuts, cuts.skipped],
    [kit.paths.lifts, lifts.skipped],
  ] as const;
  const skipped = logs.filter(([, count]) => count > 0).map(([path, count]) => `${servedPathOf(kit.paths, path)}: ${count} damaged or newer line(s) left out`);
  return { body, problems: [...read.problems, ...skipped] };
}
