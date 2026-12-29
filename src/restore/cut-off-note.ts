import { isNonNegativeInteger, stringField, type JsonRecord } from '../core/guards.ts';
import { HOST_SESSION_FIELD, isHostSessionId } from '../core/host-session.ts';
import { parseObject, recordVersion, VERSION_FIELD } from '../core/jsonl.ts';
import { isTurnFailure, type TurnFailure } from '../ports/host/index.ts';
import { TASK_ID } from '../register/model.ts';
import { TURN_STATES, type TurnState, type TurnStateName } from './turn-state.ts';

/**
 * The cut-off note: what teamrig knows of a turn that failed, written by code beside the session's handover since the
 * model cannot write one while its provider is down (T8061). Every way back into the session draws its words from it.
 * Sessions write files in that folder too, so the note is checked when it is read: each field is a word of a fixed
 * list, a time, a count or an id, and a file with anything else in it is no note. It holds no task title, no argument
 * of a call and no error text, only the error's class.
 */
export const CUT_OFF_FORMAT = 1;

/** How far the session's refresh was at the failure: not asked for a handover, asked and not finished, or ready. */
export const CUT_OFF_PHASES = ['none', 'asked', 'ready'] as const;
export type CutOffPhase = (typeof CUT_OFF_PHASES)[number];

/** The most task ids a note holds: a session has a few tasks in progress, and the prompt drawn from them stays short. */
export const CUT_OFF_TASKS_MAX = 10;

export interface CutOffNote {
  /** The conversation the turn failed in; the note says nothing of any other. */
  readonly hostSession: string;
  readonly at: number;
  readonly failure: TurnFailure;
  /** The retries sent before this failure. */
  readonly retries: number;
  /** What the turn had done; its tool only when it is one of the host's built-in tools. */
  readonly turn: TurnState;
  readonly phase: CutOffPhase;
  /** The session's tasks in progress. */
  readonly tasks: readonly string[];
}

const FIELDS: ReadonlySet<string> = new Set([VERSION_FIELD, HOST_SESSION_FIELD, 'at', 'failure', 'retries', 'state', 'tool', 'phase', 'tasks']);

function isTurnStateName(value: unknown): value is TurnStateName {
  return TURN_STATES.some((state) => state === value);
}

function isCutOffPhase(value: unknown): value is CutOffPhase {
  return CUT_OFF_PHASES.some((phase) => phase === value);
}

/** The turn with its tool's name only when `builtIn` has it: any other name, an MCP server's included, is text others chose. */
function namedTurn(state: TurnStateName, tool: string | undefined, builtIn: ReadonlySet<string>): TurnState {
  return { state, tool: tool !== undefined && builtIn.has(tool) ? tool : undefined };
}

/**
 * The note to write at a failure: `next`, with the worse of its turn state and that of `existing`, the note already
 * there. A retry's own prompt begins a turn, so a retry that fails at once reads `no-call` and would lose the call the
 * first turn left open. Two open calls of different tools name none. A note of another conversation counts for nothing.
 */
export function nextCutOffNote(existing: CutOffNote | undefined, next: CutOffNote, builtIn: ReadonlySet<string>): CutOffNote {
  const tasks = next.tasks.slice(0, CUT_OFF_TASKS_MAX);
  const turn = existing?.hostSession === next.hostSession ? worseTurn(existing.turn, next.turn) : next.turn;
  return { ...next, tasks, turn: namedTurn(turn.state, turn.tool, builtIn) };
}

/** The worse of two turn states, in the order of `TURN_STATES`. */
function worseTurn(before: TurnState, now: TurnState): TurnState {
  const difference = TURN_STATES.indexOf(before.state) - TURN_STATES.indexOf(now.state);
  if (difference !== 0) {
    return difference > 0 ? before : now;
  }
  return before.tool === now.tool ? now : { state: now.state, tool: undefined };
}

/** The note's file text: its time as an ISO instant, indented JSON. */
export function formatCutOffNote(note: CutOffNote): string {
  const record = {
    [VERSION_FIELD]: CUT_OFF_FORMAT,
    [HOST_SESSION_FIELD]: note.hostSession,
    at: new Date(note.at).toISOString(),
    failure: note.failure,
    retries: note.retries,
    state: note.turn.state,
    tool: note.turn.tool,
    phase: note.phase,
    tasks: note.tasks,
  };
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * The note a file holds, its tool named only when `builtIn` has it; undefined for a file that is damaged, of another
 * format, or holds a field or a value a note never has. Whose conversation it is, the caller compares.
 */
export function parseCutOffNote(text: string, builtIn: ReadonlySet<string>): CutOffNote | undefined {
  const record = parseObject(text.trim());
  if (record === undefined || recordVersion(record) !== CUT_OFF_FORMAT || Object.keys(record).some((key) => !FIELDS.has(key))) {
    return undefined;
  }
  const hostSession = stringField(record, HOST_SESSION_FIELD);
  const at = writtenInstant(record, 'at');
  const { failure, retries, phase } = record;
  const turn = turnOf(record, builtIn);
  const tasks = taskIdsOf(record['tasks']);
  if (hostSession === undefined || !isHostSessionId(hostSession) || at === undefined || turn === undefined || tasks === undefined) {
    return undefined;
  }
  if (!isTurnFailure(failure) || !isNonNegativeInteger(retries) || !isCutOffPhase(phase)) {
    return undefined;
  }
  return { hostSession, at, failure, retries, turn, phase, tasks };
}

/** The field as an instant, only in the exact form `formatCutOffNote` writes: `Date.parse` alone also takes a date with words around it. */
function writtenInstant(record: JsonRecord, key: string): number | undefined {
  const text = stringField(record, key);
  const ms = text === undefined ? Number.NaN : Date.parse(text);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === text ? ms : undefined;
}

/** The turn's state and tool; undefined for an unknown state, a tool that is no text, or a tool of a turn with no open call. */
function turnOf(record: JsonRecord, builtIn: ReadonlySet<string>): TurnState | undefined {
  const { state, tool } = record;
  if (!isTurnStateName(state) || (tool !== undefined && (typeof tool !== 'string' || state !== 'call-open'))) {
    return undefined;
  }
  return namedTurn(state, tool, builtIn);
}

/** The task ids; undefined when the value is no list, is longer than a note's, or holds anything but task ids. */
function taskIdsOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > CUT_OFF_TASKS_MAX) {
    return undefined;
  }
  const ids = value.filter((id: unknown): id is string => typeof id === 'string' && TASK_ID.test(id));
  return ids.length === value.length ? ids : undefined;
}
