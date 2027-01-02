import type { Files } from '../core/files.ts';
import { isStringArray, stringField, type JsonRecord } from '../core/guards.ts';
import { parseJsonl, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';
import type { LeadWork } from './lead-boundary.ts';

/** The format of the lead's turn record; a record in another format reads as none. */
export const LEAD_TURN_FORMAT = 1;

/** Where a call stands in the lead's turn. */
export interface LeadTurnPlace {
  /** The call's position among the turn's calls of its kind of work, from 1. */
  readonly rank: number;
  /** The ids of the tasks the turn's prompt named. */
  readonly tasks: readonly string[];
}

/**
 * The hand-off work of the lead's turn, kept by teamrig for an AI CLI whose hooks name no transcript to count it from
 * (T8318). One file per team, as only the lead's tab writes it: its first line holds the host session and the ids of
 * the tasks the prompt named, each later line a kind of work and a call's id. It never holds a prompt's words, a
 * command, a path or an address. Each prompt starts it afresh, so it never grows past one turn.
 */
export class LeadTurnStore {
  private readonly files: Files;
  private readonly path: string;

  constructor(files: Files, path: string) {
    this.files = files;
    this.path = path;
  }

  /** Starts a turn of `hostSession`, in place of the turn before. */
  async start(hostSession: string, tasks: readonly string[]): Promise<void> {
    await this.files.write(this.path, toJsonlLine({ [VERSION_FIELD]: LEAD_TURN_FORMAT, session: hostSession, tasks }));
  }

  /**
   * Notes a call of the turn and tells its place; undefined, with nothing written, when the record is missing,
   * damaged or of another host session. The rank is the position of the call's own line and not the number of lines
   * read: parallel calls are parallel hooks, which could each count the other's line and both miss the first place.
   */
  async add(hostSession: string, work: LeadWork, call: string): Promise<LeadTurnPlace | undefined> {
    if ((await this.turnOf(hostSession)) === undefined) {
      return undefined;
    }
    await this.files.append(this.path, toJsonlLine({ [VERSION_FIELD]: LEAD_TURN_FORMAT, work, call }));
    const turn = await this.turnOf(hostSession);
    const position = turn?.calls.filter((line) => stringField(line, 'work') === work).findIndex((line) => stringField(line, 'call') === call);
    // A prompt that came in between started the record afresh, without this call.
    return turn === undefined || position === undefined || position < 0 ? undefined : { rank: position + 1, tasks: turn.tasks };
  }

  private async turnOf(hostSession: string): Promise<{ readonly tasks: readonly string[]; readonly calls: readonly JsonRecord[] } | undefined> {
    const text = await this.files.read(this.path);
    const [head, ...calls] = text === undefined ? [] : parseJsonl(text).records;
    if (head === undefined || head.version !== LEAD_TURN_FORMAT || stringField(head.record, 'session') !== hostSession) {
      return undefined;
    }
    const tasks = head.record['tasks'];
    return { tasks: isStringArray(tasks) ? tasks : [], calls: calls.map((line) => line.record) };
  }
}
