import type { Files } from '../core/files.ts';
import { isStringArray, stringField, type JsonRecord } from '../core/guards.ts';
import { parseJsonl, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';
import type { LeadWork } from './lead-boundary.ts';

/** The format of the lead's turn record; a record in another format reads as none. */
export const LEAD_TURN_FORMAT = 1;

/** The most task ids kept of one prompt, so a long paste cannot grow the record. */
export const MAX_TURN_TASKS = 20;

/** A session's and a call's id are the host's text: only one of this shape is written, so no other text reaches the file. */
const HOST_ID = /^[\w.:-]{1,128}$/;

const TASK_ID = /^T[1-9]\d*$/;

function turnTaskIds(ids: readonly string[]): readonly string[] {
  return ids.filter((id) => TASK_ID.test(id)).slice(0, MAX_TURN_TASKS);
}

/** Where a call stands in the lead's turn. */
export interface LeadTurnPlace {
  /** The call's position among the turn's calls of its kind of work, from 1. */
  readonly rank: number;
  /** The ids of the tasks the turn's prompt named. */
  readonly tasks: readonly string[];
}

/** The record as read. */
interface LeadTurn {
  readonly tasks: readonly string[];
  readonly calls: readonly JsonRecord[];
}

function callsOf(turn: LeadTurn, work: LeadWork): readonly JsonRecord[] {
  return turn.calls.filter((line) => stringField(line, 'work') === work);
}

/**
 * The hand-off work of the lead's turn, kept by teamrig for an AI CLI whose hooks name no transcript to count it from
 * (T8318). One file per team, as only the lead's tab writes it: its first line holds the host session and the ids of
 * the tasks the prompt named, each later line a kind of work and a call's id. It never holds a prompt's words, a
 * command, a path or an address. Each prompt starts it afresh, so it never grows past one turn. It is advice only: any
 * session on the machine can write the file, so no gate, approval, budget figure or record of who did what may read it.
 */
export class LeadTurnStore {
  private readonly files: Files;
  private readonly path: string;

  constructor(files: Files, path: string) {
    this.files = files;
    this.path = path;
  }

  /** Starts a turn of `hostSession`, in place of the turn before; writes nothing for a session id of a strange shape. */
  async start(hostSession: string, tasks: readonly string[]): Promise<void> {
    if (!HOST_ID.test(hostSession)) {
      return;
    }
    await this.files.write(this.path, toJsonlLine({ [VERSION_FIELD]: LEAD_TURN_FORMAT, session: hostSession, tasks: turnTaskIds(tasks) }));
  }

  /**
   * Notes a call of the turn and tells its place; undefined, with nothing written, when the record is missing,
   * damaged or of another host session, the call's id has a strange shape, or `lastRank` calls of its kind are noted
   * already: no line is given past that rank, so a long turn does not grow the file. The rank is the position of the
   * call's own line and not the number of lines read: parallel calls are parallel hooks, which could each count the
   * other's line and both miss the first place.
   */
  async add(hostSession: string, work: LeadWork, call: string, lastRank: number): Promise<LeadTurnPlace | undefined> {
    if (!HOST_ID.test(call)) {
      return undefined;
    }
    const before = await this.turnOf(hostSession);
    if (before === undefined || callsOf(before, work).length >= lastRank) {
      return undefined;
    }
    await this.files.append(this.path, toJsonlLine({ [VERSION_FIELD]: LEAD_TURN_FORMAT, work, call }));
    const turn = await this.turnOf(hostSession);
    if (turn === undefined) {
      return undefined;
    }
    const position = callsOf(turn, work).findIndex((line) => stringField(line, 'call') === call);
    // A prompt that came in between started the record afresh, without this call.
    return position < 0 ? undefined : { rank: position + 1, tasks: turn.tasks };
  }

  private async turnOf(hostSession: string): Promise<LeadTurn | undefined> {
    const text = await this.files.read(this.path);
    const [head, ...calls] = text === undefined ? [] : parseJsonl(text).records;
    if (head === undefined || head.version !== LEAD_TURN_FORMAT || stringField(head.record, 'session') !== hostSession) {
      return undefined;
    }
    const tasks = head.record['tasks'];
    return { tasks: isStringArray(tasks) ? turnTaskIds(tasks) : [], calls: calls.map((line) => line.record) };
  }
}
