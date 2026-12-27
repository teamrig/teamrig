import type { RegisterEvent, StatusEvent, TaskFieldName, TaskFields, UpdateEvent } from './events.ts';
import { RegisterFold, type Task } from './fold.ts';

/**
 * The owner's decisions and the leaders' calls (T5682): what the owner overview lists. Every row is read back from
 * events the register already holds, replayed in write order so each change says what it was before; nothing new is
 * written for it.
 */

/** Who made a call: the owner (an order, a decision, or an edit from the pane), or a leader. */
export type CallKind = 'owner' | 'lead';

/**
 * What a call is about. `order` is a task the owner asked for; `decision` the owner's answer to a card; `approval` a
 * verdict on an approval wait; the rest are task fields a leader changed on a task it does not own.
 */
export const CALL_CATEGORIES = ['order', 'decision', 'approval', 'priority', 'dates', 'scope', 'budget'] as const;

export type CallCategory = (typeof CALL_CATEGORIES)[number];

/** One field a call changed, each side as text (`p2`, `2030-01-09`, `T4, T5`); null for none. */
export interface FieldChange {
  readonly field: string;
  readonly from: string | null;
  readonly to: string | null;
}

/** One decision or call, as the overview lists it. */
export interface CallRow {
  readonly task: string;
  readonly at: string;
  /** The session that wrote it: the owner's source word, a leader's id, or a parent team's `<team>/<id>`. */
  readonly by: string;
  readonly kind: CallKind;
  readonly category: CallCategory;
  /** What it changed; empty for an order or a decision, which change no field. */
  readonly changes: readonly FieldChange[];
  /** The event's note, as written; null when it gave none, which the overview shows as missing. */
  readonly why: string | null;
  /**
   * A leader's call on what the owner set: a task the owner asked for, or a field the owner set last. These are the calls
   * the owner looks at to move the line of what a leader may decide alone. Always false on the owner's own rows.
   */
  readonly ownerSet: boolean;
}

export interface CallsInput {
  /** Each task as it stood before `events` (a snapshot's window tasks), else none, as the events hold every create. */
  readonly atStart: ReadonlyMap<string, Task>;
  /** The register's events, in log order. */
  readonly events: readonly RegisterEvent[];
  /** The window, in ms: rows from events written at or after `since` and at or before `until`. */
  readonly since: number;
  readonly until: number;
  /** `register.ownerSource`: the word that marks the owner as a writer, a task's source, a wait and a decision note. */
  readonly ownerSource: string;
  /** Whether a writer is a leader of this team's tree, a parent team's lead written as `<team>/<id>` included. */
  readonly isLeader: (by: string) => boolean;
}

/** The fields each category of a leader's call watches; any other field (a title, a size) is no call. */
const FIELD_CATEGORIES: ReadonlyMap<TaskFieldName, CallCategory> = new Map([
  ['priority', 'priority'],
  ['pin', 'priority'],
  ['critical', 'priority'],
  ['due', 'dates'],
  ['week', 'dates'],
  ['owner', 'scope'],
  ['goals', 'scope'],
  ['after', 'scope'],
  ['workClass', 'budget'],
  ['exempt', 'budget'],
]);

function fieldText(field: TaskFieldName, value: TaskFields[TaskFieldName] | undefined): string | null {
  if (value === undefined || value === null || value === false) {
    return null;
  }
  if (value === true) {
    return 'yes';
  }
  if (typeof value === 'number') {
    return field === 'priority' ? `p${value}` : String(value);
  }
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? null : value.join(', ');
  }
  return null;
}

/** The fields an update changed that a call watches, each with its category, from the task before it. */
function changedFields(before: Task, changes: Partial<TaskFields>): readonly (FieldChange & { readonly name: TaskFieldName; readonly category: CallCategory })[] {
  return [...FIELD_CATEGORIES].flatMap(([name, category]) => {
    if (!(name in changes)) {
      return [];
    }
    const from = fieldText(name, before[name]);
    const to = fieldText(name, changes[name]);
    return from === to ? [] : [{ name, field: name, category, from, to }];
  });
}

/** Who set each watched field of each task last, so a call on a field the owner set is flagged. */
type Setters = Map<string, Map<TaskFieldName, string>>;

class CallReader {
  private readonly input: CallsInput;
  private readonly setters: Setters = new Map();

  constructor(input: CallsInput) {
    this.input = input;
  }

  rows(): CallRow[] {
    const fold = new RegisterFold({ tasks: this.input.atStart, orphans: 0, nextId: 'T1', moved: new Map() });
    return this.input.events.flatMap((event) => {
      const before = fold.task(event.id);
      if (!fold.apply(event)) {
        return [];
      }
      const after = fold.task(event.id);
      const inWindow = this.inWindow(event.at);
      const rows = inWindow ? this.rowsOf(event, before, after) : [];
      this.noteSetters(event);
      return rows;
    });
  }

  private inWindow(at: string): boolean {
    const time = Date.parse(at);
    return time >= this.input.since && time <= this.input.until;
  }

  private kindOf(by: string): CallKind | undefined {
    if (by === this.input.ownerSource) {
      return 'owner';
    }
    return this.input.isLeader(by) ? 'lead' : undefined;
  }

  private rowsOf(event: RegisterEvent, before: Task | undefined, after: Task | undefined): CallRow[] {
    switch (event.type) {
      case 'create':
        return this.orderOf(event.id, event.at, event.by, event.task);
      case 'update':
        return before === undefined ? [] : this.updateRows(event, before);
      case 'status':
        return before === undefined || after === undefined ? [] : this.statusRows(event, before);
      case 'moved':
      case 'imported':
      case 'subtask':
        return [];
    }
  }

  private orderOf(task: string, at: string, by: string, fields: TaskFields): CallRow[] {
    if (fields.source !== this.input.ownerSource) {
      return [];
    }
    return [{ task, at, by, kind: 'owner', category: 'order', changes: [], why: null, ownerSet: false }];
  }

  private updateRows(event: UpdateEvent, before: Task): CallRow[] {
    const { id: task, at, by, note: why } = event;
    const rows: CallRow[] = [];
    if (event.decided === true) {
      // A leader answering its own decision wait (T4325) settles scope; any other Decided is the owner's answer.
      const own = event.decidedOf !== undefined;
      const kind = own ? this.kindOf(by) : 'owner';
      if (kind !== undefined) {
        rows.push({ task, at, by, kind, category: own ? 'scope' : 'decision', changes: [], why, ownerSet: own && this.ownerAsked(before) });
      }
    }
    const kind = this.kindOf(by);
    if (kind === undefined) {
      return rows;
    }
    if (event.verdict !== undefined) {
      rows.push({ task, at, by, kind, category: 'approval', changes: [{ field: 'verdict', from: null, to: event.verdict }], why, ownerSet: false });
    }
    if (kind === 'lead' && before.owner === by) {
      return rows;
    }
    const fields = changedFields(before, event.changes);
    const categories = [...new Set(fields.map((change) => change.category))];
    return [
      ...rows,
      ...categories.map((category): CallRow => {
        const own = fields.filter((change) => change.category === category);
        const ownerSet = kind === 'lead' && (this.ownerAsked(before) || own.some((change) => this.setters.get(task)?.get(change.name) === this.input.ownerSource));
        return { task, at, by, kind, category, changes: own.map(({ field, from, to }) => ({ field, from, to })), why, ownerSet };
      }),
    ];
  }

  private statusRows(event: StatusEvent, before: Task): CallRow[] {
    const { id: task, at, by, note: why } = event;
    const lead = `${this.input.ownerSource} decided:`;
    const askedOwner = before.waits.some((reason) => (reason.kind === 'decision' || reason.kind === 'approval') && reason.who === this.input.ownerSource);
    if (askedOwner && why !== null && why.trimStart().startsWith(lead)) {
      return [{ task, at, by, kind: 'owner', category: 'decision', changes: [], why, ownerSet: false }];
    }
    const kind = this.kindOf(by);
    if (event.status !== 'dropped' || before.status === 'dropped' || kind === undefined || (kind === 'lead' && before.owner === by)) {
      return [];
    }
    const change: FieldChange = { field: 'status', from: before.status, to: 'dropped' };
    return [{ task, at, by, kind, category: 'scope', changes: [change], why, ownerSet: kind === 'lead' && this.ownerAsked(before) }];
  }

  private ownerAsked(task: Task): boolean {
    return task.source === this.input.ownerSource;
  }

  private noteSetters(event: RegisterEvent): void {
    if (event.type !== 'update') {
      return;
    }
    const set = this.setters.get(event.id) ?? new Map<TaskFieldName, string>();
    for (const name of FIELD_CATEGORIES.keys()) {
      if (name in event.changes) {
        set.set(name, event.by);
      }
    }
    this.setters.set(event.id, set);
  }
}

/**
 * Every decision and call in the window, oldest first: the owner's orders, decisions and edits, and each leader's
 * approvals and its changes to the priority, dates, scope or budget of a task it does not own. An update that changes
 * fields of several categories gives one row per category. A decision is counted where it was recorded: a Decided
 * update, or a status whose note starts `<owner> decided:` on a task that waited on the owner (the meeting's way).
 */
export function callRows(input: CallsInput): CallRow[] {
  return new CallReader(input).rows();
}

/** A write as `update` made it: the task before it and the events it wrote, oldest first. */
export interface WrittenCall {
  readonly before: Task;
  readonly events: readonly RegisterEvent[];
}

/**
 * The leaders' calls a write made with no note on a task the owner asked for (T5682): those the owner overview and the
 * meeting's agenda show marked `!` with `why: none given`, so `update` warns the leader as it writes (only a task's
 * owner sets its status, so a leader's drop never comes through `set`). Read from the write alone, so a field the
 * owner set last on a task someone else asked for is left to the overview, which replays the window: finding it here
 * would replay the task's whole history on every write.
 */
export function notelessOwnerCalls(write: WrittenCall, ownerSource: string, isLeader: (by: string) => boolean): CallRow[] {
  return callRows({
    atStart: new Map([[write.before.id, write.before]]),
    events: write.events,
    since: Number.NEGATIVE_INFINITY,
    until: Number.POSITIVE_INFINITY,
    ownerSource,
    isLeader,
  }).filter((row) => row.kind === 'lead' && row.ownerSet && row.why === null);
}
