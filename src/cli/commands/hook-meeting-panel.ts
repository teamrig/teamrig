import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { askedDecisions, bookedDecisions } from '../../meeting/agenda.ts';
import { laterSlots, type LaterSlot } from '../../meeting/later-slots.ts';
import { meetingPanelOf, type MeetingPanel } from '../../meeting/panel.ts';
import { bookedMeetingOf, MeetingSchedule, type ScheduledMeeting } from '../../meeting/schedule.ts';
import { inMeeting, MeetingStore, type Meeting } from '../../meeting/state.ts';
import type { TaskTree } from '../../register/tree.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { teamZone, type Kit } from '../kit.ts';
import { subtreeOf } from '../roll-up.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { loadTree, type KitTree } from '../tree.ts';
import { readHookInput, type HookOrigin } from './hook-input.ts';
import { wakeScopeOf, type WakeScope } from './hook-wake-scope.ts';
import { agendaRegisterOf, decidedByOf, decisionAgendaOf } from './meeting-registers.ts';

/**
 * What the agenda pane's header and cards may press (T2776): the Later today slots a Postpone offers (laterSlots).
 * Only the daily meeting in the lead's tab takes presses (hook meeting-press); a booked meeting's panel has none, as
 * `meeting end M<n>` and `meeting postpone M<n>` end or move it.
 */
export interface MeetingPresses {
  readonly slots: readonly LaterSlot[];
}

/**
 * What `hook meeting-panel` answers the plugin's mod, one JSON line: the agenda panel of the open meeting, what it may
 * press (null for none), and the files whose change asks again (the meeting files and each register the meeting
 * covers); or no panel in this tab (`why`), asked again once a file in `watch` changes (the booked meetings file in
 * every team session's tab, the daily meeting file too in the lead's).
 */
export type MeetingPanelAnswer =
  | ({ readonly kind: 'open'; readonly presses: MeetingPresses | null; readonly watch: readonly string[] } & MeetingPanel)
  | { readonly kind: 'off'; readonly why: string; readonly watch: readonly string[] };

/** A team session's tab, found from the hook's input. */
type FoundScope = Extract<WakeScope, { kind: 'found' }>;

/** A team lead's tab with the daily meeting it started open: what the panel and its presses (hook meeting-press) act on. */
export interface OpenMeeting {
  readonly kind: 'open';
  readonly scope: FoundScope;
  readonly kitTree: KitTree;
  readonly meeting: Meeting;
  readonly store: MeetingStore;
  readonly now: number;
}

/** No open meeting in this tab: why, and the files whose change may open one. */
export type MeetingOff = Extract<MeetingPanelAnswer, { kind: 'off' }>;

/** The tab's scope when it may show the panel at all: a team session's, with `meeting.panel.enabled`. */
async function panelScopeOf(runtime: CliRuntime, origin: HookOrigin | undefined): Promise<FoundScope | MeetingOff> {
  const scope = await wakeScopeOf(runtime, origin, false);
  if (scope.kind === 'off') {
    return { ...scope, watch: [] };
  }
  if (!scope.config.meeting.panel.enabled) {
    return { kind: 'off', why: 'meeting.panel.enabled is false', watch: [] };
  }
  return scope;
}

/** The daily meeting open in `scope`'s tab: only a team's lead, a sub-team's too (T2985), while the meeting it started is open. */
async function openDailyOf(runtime: CliRuntime, scope: FoundScope): Promise<OpenMeeting | MeetingOff> {
  const { kit, roster, id } = scope;
  if (roster.holderOf('lead') !== id) {
    return { kind: 'off', why: 'no meeting of yours is started', watch: [kit.paths.meetings] };
  }
  const now = runtime.clock.now();
  const store = new MeetingStore(runtime.files, kit.paths.meeting);
  const meeting = await store.read();
  if (meeting === undefined || !inMeeting(meeting, id, now)) {
    return { kind: 'off', why: 'no meeting is open', watch: [kit.paths.meeting, kit.paths.meetings] };
  }
  return { kind: 'open', scope, kitTree: await loadTree(runtime), meeting, store, now };
}

/** The daily meeting a press in the tab `origin` names acts on (hook meeting-press). */
export async function openMeetingOf(runtime: CliRuntime, origin: HookOrigin | undefined): Promise<OpenMeeting | MeetingOff> {
  const scope = await panelScopeOf(runtime, origin);
  return scope.kind === 'off' ? scope : openDailyOf(runtime, scope);
}

/** The panel of an open daily meeting: the owner's cards of the lead's register and of every team under it, as the agenda asks them (meetingPanelOf). */
export async function panelOfOpen(runtime: CliRuntime, open: OpenMeeting): Promise<{ readonly panel: MeetingPanel; readonly watch: readonly string[] }> {
  const { kit, config, roster, id } = open.scope;
  const rollUp = await subtreeOf(runtime, { kit, config, roster }, open.kitTree);
  const { own, teams } = rollUp;
  const panel = meetingPanelOf({
    meeting: open.meeting,
    registers: teams.map((rolled) => ({
      team: rolled.team === own.team ? undefined : rolled.team,
      tasks: [...rolled.snapshot.state.tasks.values()],
      decidedBy: decidedByOf(rolled, own, id),
    })),
    asked: askedDecisions(decisionAgendaOf(rollUp, runtime, open.now, open.meeting.carried)),
    ownerMarker: config.register.ownerSource,
  });
  return { panel, watch: [kit.paths.meeting, kit.paths.meetings, ...teams.map((rolled) => rolled.paths.events)] };
}

/** The Later today slots a Postpone of the open meeting offers now. */
export function slotsOfOpen(runtime: CliRuntime, open: OpenMeeting): LaterSlot[] {
  const { config } = open.scope;
  return laterSlots(open.now, teamZone(config, runtime), config.budget.quietHours);
}

function answer(runtime: CliRuntime, value: MeetingPanelAnswer): ExitCode {
  runtime.out.stdout(JSON.stringify(value));
  return EXIT.ok;
}

/** The ids a booked meeting covers: its tasks and every task they need first, directly or not, each once. */
export function bookedTaskIds(tasks: readonly string[], tree: Pick<TaskTree, 'needs'>): Set<string> {
  const found = new Set<string>();
  const queue = [...tasks];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (!found.has(next)) {
      found.add(next);
      queue.push(...tree.needs(next));
    }
  }
  return found;
}

interface PanelScope {
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly roster: Roster;
  readonly id: string;
}

/**
 * The panel of a booked meeting started in this tab's session (T2808), in any team: the owner's cards among the
 * meeting's tasks and those they need, of the session's own register, as bookedDecisions asks them, the ones the
 * session recorded a decision on since the start checked off. It takes no presses (MeetingPresses).
 */
async function bookedPanel(runtime: CliRuntime, { kit, config, roster, id }: PanelScope, booked: ScheduledMeeting): Promise<MeetingPanelAnswer> {
  const { own } = await subtreeOf(runtime, { kit, config, roster }, await loadTree(runtime));
  const register = agendaRegisterOf(own, runtime);
  const ids = bookedTaskIds(booked.tasks, register.tree);
  const tasks = register.tasks.filter((task) => ids.has(task.id));
  const panel = meetingPanelOf({
    meeting: { startedAt: new Date(booked.changedAt).toISOString(), moved: [] },
    registers: [{ team: undefined, tasks, decidedBy: id }],
    asked: bookedDecisions({ ...register, tasks }),
    ownerMarker: config.register.ownerSource,
  });
  return { kind: 'open', ...panel, presses: null, watch: [kit.paths.meetings, own.paths.events] };
}

/**
 * `hook meeting-panel`, run by the mod's meeting panel hand in a team session's tab (T2512), only with
 * `meeting.panel.enabled`. A booked meeting (`meeting start M<n>`) started in this session's tab shows its own cards
 * (bookedPanel, T2808). Otherwise it shows only in the tab of a team's lead while the daily meeting it started is open
 * (openDailyOf, panelOfOpen), with the slots its Postpone offers. It reads and writes nothing else.
 */
export async function meetingPanel(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const scope = await panelScopeOf(runtime, (await readHookInput(runtime)).event);
  if (scope.kind === 'off') {
    return answer(runtime, scope);
  }
  const { kit, config, roster, id } = scope;
  const { meetings } = await new MeetingSchedule(runtime.files, kit.paths.meetings).read();
  const booked = bookedMeetingOf(
    meetings.filter((meeting) => meeting.session === id),
    id,
    runtime.clock.now(),
  );
  if (booked !== undefined) {
    return answer(runtime, await bookedPanel(runtime, { kit, config, roster, id }, booked));
  }
  const open = await openDailyOf(runtime, scope);
  if (open.kind === 'off') {
    return answer(runtime, open);
  }
  const { panel, watch } = await panelOfOpen(runtime, open);
  return answer(runtime, { kind: 'open', ...panel, presses: { slots: slotsOfOpen(runtime, open) }, watch });
}
