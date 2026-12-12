import { isRecord, stringField } from '../../core/guards.ts';
import { ENV } from '../../core/home.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { TimeZone } from '../../core/zone.ts';
import { postLine } from '../../inbox/inbox.ts';
import type { LaterSlot } from '../../meeting/later-slots.ts';
import type { MeetingPanel } from '../../meeting/panel.ts';
import { withMoved } from '../../meeting/state.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode, type ProcessExit } from '../runtime.ts';
import { openMeetingOf, panelOfOpen, slotsOfOpen, type OpenMeeting } from './hook-meeting-panel.ts';
import { readModRequest } from './hook-input.ts';
import { inboxDepsOf } from '../inbox-deps.ts';

/**
 * `hook meeting-press` (T2776, design T2773 A): a press in the meeting agenda pane's header or on one of its cards, run
 * by the mod as the update band runs its presses, so the owner stops or trims the meeting with no dialog and no words
 * in the chat. End and Postpone run `meeting end` and `meeting postpone` in this process, as the lead, so they do and
 * print exactly what the lead's own command would, with `--owner-left` since the owner pressed; Next meeting moves one
 * open card out of this meeting (Meeting.moved), to be asked again at the next. Each press tells the lead by one inbox
 * line, so its chat confirms it in words.
 */

/** When a postponed meeting goes on: in an hour, at a Later today slot (its ISO instant), or at tomorrow's daily meeting. */
export type PostponeChoice = { readonly kind: 'in-hour' } | { readonly kind: 'at'; readonly at: string } | { readonly kind: 'tomorrow' };

export type MeetingPress =
  | { readonly kind: 'end' }
  | { readonly kind: 'postpone'; readonly to: PostponeChoice }
  | { readonly kind: 'next-meeting'; readonly card: string };

/** What the press did, as the summary line the pane shows and the command's own lines; or why it did nothing. */
export type MeetingPressAnswer =
  | { readonly kind: 'done'; readonly summary: string; readonly lines: readonly string[] }
  | { readonly kind: 'refused'; readonly why: string };

/** What `hook meeting-press` takes from the CLI: its runner, given so this module never imports run.ts back. */
export interface MeetingPressDeps {
  readonly run: (argv: readonly string[], runtime: CliRuntime) => Promise<ProcessExit>;
}

function choiceOf(value: unknown): PostponeChoice | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { kind } = value;
  if (kind === 'in-hour' || kind === 'tomorrow') {
    return { kind };
  }
  const at = stringField(value, 'at');
  return kind === 'at' && at !== undefined ? { kind, at } : undefined;
}

/** The press a hook's stdin names; undefined for anything else. */
export function pressOf(value: unknown): MeetingPress | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { kind } = value;
  if (kind === 'end') {
    return { kind };
  }
  if (kind === 'postpone') {
    const to = choiceOf(value['to']);
    return to === undefined ? undefined : { kind, to };
  }
  const card = stringField(value, 'card');
  return kind === 'next-meeting' && card !== undefined ? { kind, card } : undefined;
}

function answer(runtime: CliRuntime, value: MeetingPressAnswer): ExitCode {
  runtime.out.stdout(JSON.stringify(value));
  return EXIT.ok;
}

function refused(why: string): MeetingPressAnswer {
  return { kind: 'refused', why };
}

/** Tells the lead what the owner pressed; a NOTE for the pane when the inbox refused the line, else nothing. */
async function tellLead(runtime: CliRuntime, open: OpenMeeting, text: string): Promise<readonly string[]> {
  const { kit, config, id } = open.scope;
  const why = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), {
    to: id,
    from: config.register.ownerSource,
    text,
    now: new Date(runtime.clock.now()),
  });
  return why === undefined ? [] : [`NOTE the lead was not told by an inbox line: ${why}`];
}

async function moveCard(runtime: CliRuntime, open: OpenMeeting, panel: MeetingPanel, card: string): Promise<MeetingPressAnswer> {
  const item = panel.items.find((entry) => entry.id === card);
  if (item === undefined || item.settled) {
    return refused(`${card} is no open card of this meeting`);
  }
  if (!item.moved) {
    await open.store.write(withMoved(open.meeting, card));
  }
  const summary = `${card} moves to the next meeting`;
  const notes = await tellLead(runtime, open, `${summary}, asked there again: the owner pressed Next meeting on it in the agenda pane`);
  return { kind: 'done', summary, lines: notes };
}

interface Postponed {
  readonly argv: readonly string[];
  /** How the summary names when the rest goes on. */
  readonly to: string;
}

/** `meeting postpone`'s flags for a choice; why not, for a slot the pane showed that is no longer offered. */
function postponedOf(choice: PostponeChoice, slots: readonly LaterSlot[]): Postponed | string {
  if (choice.kind === 'in-hour') {
    return { argv: ['--in', '1h'], to: 'in 1 h' };
  }
  if (choice.kind === 'tomorrow') {
    return { argv: ['--tomorrow'], to: 'tomorrow' };
  }
  const slot = slots.find((offered) => offered.at === choice.at);
  return slot === undefined ? `${choice.at} is no Later today slot now` : { argv: ['--at', slot.at], to: `at ${slot.label}` };
}

function hourMinute(zone: TimeZone, now: number): string {
  const { hour, minute } = zone.wall(new Date(now));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

type StopPress = Exclude<MeetingPress, { readonly kind: 'next-meeting' }>;

async function stopMeeting(deps: MeetingPressDeps, runtime: CliRuntime, open: OpenMeeting, panel: MeetingPanel, press: StopPress): Promise<MeetingPressAnswer> {
  const { kit, config, id } = open.scope;
  let postponed: Postponed | undefined;
  if (press.kind === 'postpone') {
    const found = postponedOf(press.to, slotsOfOpen(runtime, open));
    if (typeof found === 'string') {
      return refused(found);
    }
    postponed = found;
  }
  const verb = press.kind === 'end' ? 'end' : 'postpone';
  const lines: string[] = [];
  const asLead: CliRuntime = {
    ...runtime,
    env: { ...runtime.env, [ENV.team]: kit.paths.team },
    readStdin: () => Promise.resolve(''),
    out: { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) },
  };
  // The press is the owner's own act in the meeting, so the owner-left check (#921), which holds a turn teamrig started
  // while the owner is still in it, does not apply: a wake that started the lead's last turn must not refuse it.
  const code = await deps.run(['meeting', verb, '--owner-left', '--session', id, ...(postponed?.argv ?? [])], asLead);
  const said = lines.map((line) => line.trim()).filter((line) => line !== '');
  if (code !== EXIT.ok) {
    return refused(said.join(' ') || `meeting ${verb} exited ${code}`);
  }
  const carried = (await open.store.read())?.carried.length ?? 0;
  const decided = panel.items.filter((item) => item.settled).length;
  const head = `${press.kind === 'end' ? 'Ended' : 'Postponed'} ${hourMinute(teamZone(config, runtime), open.now)}`;
  const summary = [head, `${decided} decided`, `${carried} carried`, ...(postponed === undefined ? [] : [`the rest ${postponed.to}`])].join(' · ');
  const pressed = press.kind === 'end' ? 'End' : 'Postpone';
  const notes = await tellLead(runtime, open, `The owner pressed ${pressed} in the agenda pane: ${[summary, ...said].join(' | ')}`);
  return { kind: 'done', summary, lines: [...said, ...notes] };
}

/** `hook meeting-press`: one press of the agenda pane in the lead's tab, on the meeting the pane showed (`startedAt`). */
export function meetingPress(deps: MeetingPressDeps): (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode> {
  return async (args, runtime) => {
    noPositionals(args);
    const request = await readModRequest(runtime);
    const press = request === undefined ? undefined : pressOf(request.fields['press']);
    const startedAt = request === undefined ? undefined : stringField(request.fields, 'startedAt');
    if (request === undefined || press === undefined || startedAt === undefined) {
      return answer(runtime, refused('a meeting press names the meeting (startedAt) and the press'));
    }
    const open = await openMeetingOf(runtime, request.event);
    if (open.kind === 'off') {
      return answer(runtime, refused(open.why));
    }
    if (open.meeting.startedAt !== startedAt) {
      return answer(runtime, refused('the meeting the pane showed is over'));
    }
    const { panel } = await panelOfOpen(runtime, open);
    const done = press.kind === 'next-meeting' ? await moveCard(runtime, open, panel, press.card) : await stopMeeting(deps, runtime, open, panel, press);
    return answer(runtime, done);
  };
}
