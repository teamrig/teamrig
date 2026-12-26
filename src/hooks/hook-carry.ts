import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { stringField } from '../core/guards.ts';
import { parseJsonl, toJsonlLine } from '../core/jsonl.ts';
import type { Clock } from '../core/lock.ts';
import { refusalOf, type HookEventName, type HookReply } from '../ports/host/index.ts';

export const CARRY_VERSION = 1;

/**
 * How long a carried file outlives its last write before a sweep removes it. A session that ended after a tool call
 * never takes its file, and a host with no session-end hook (Antigravity CLI) or a killed tab gives no end to act on,
 * so age is the one sign every host gives; text a day old answers a turn the session has long moved past.
 */
export const CARRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The age past which a hook run with no end is over: more than the longest limit any hook has (400 s). */
export const HOOK_UNFINISHED_AFTER_MS = 10 * 60_000;

/** The files a carry folder holds: a session's file, a run's held text, and one a take was reading when its process died. */
const CARRY_FILE = /\.(jsonl|held|taking)$/;

/** A held file's name after `<session>.`: the run's pid and id, neither with a dot, so no other session's name fits. */
const HELD_RUN = /^(\d+)\.[A-Za-z0-9-]+\.held$/;

/**
 * The most of a session's carried file a take reads, from its end: a session whose tools run for long with no prompt
 * between gives the model the latest text, never an unbounded file.
 */
export const CARRY_READ_BYTES = 64 * 1024;

/** Text of a hook kept for the session's next prompt reply: a tool-end's (T5583), or a cut run's (T8047). */
export interface CarriedText {
  readonly context?: string | undefined;
  readonly notice?: string | undefined;
}

/** One hook run, as the name of its held file tells it. */
export interface CarryRun {
  readonly pid: number;
  readonly id: string;
}

/** A session id safe as a file name: no separator, no `..`, no leading dot. */
const SAFE_SESSION = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

function joined(first: string | undefined, second: string | undefined): string | undefined {
  const parts = [first, second].filter((part): part is string => part !== undefined && part !== '');
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

/** `first` then `second`, part by part. */
export function joinCarried(first: CarriedText | undefined, second: CarriedText | undefined): CarriedText {
  return { context: joined(first?.context, second?.context), notice: joined(first?.notice, second?.notice) };
}

/** Whether `text` holds anything for the model or the human. */
export function hasCarried(text: CarriedText | undefined): text is CarriedText {
  return joined(text?.context, text?.notice) !== undefined;
}

function carryLine(text: CarriedText): string {
  return toJsonlLine({
    v: CARRY_VERSION,
    ...(text.context === undefined || text.context === '' ? {} : { context: text.context }),
    ...(text.notice === undefined || text.notice === '' ? {} : { notice: text.notice }),
  });
}

/** The folder of the carried files of the sessions of host `hostId`, under the kit home. */
export function carryFolder(kitHome: string, hostId: string): string {
  return join(kitHome, 'hooks', 'carried', hostId);
}

/**
 * One file per session, `<session>.jsonl`, of `{"v":1,"context":"…","notice":"…"}` lines: a host runs a session's
 * hooks one after another, and each append is one write, so lines stay whole. A take first moves the file to a name
 * of its own, so a line a later hook appends meanwhile starts a new file and is never lost with the taken one.
 *
 * Beside it, `<session>.<pid>.<id>.held` holds the text of one hook run while the run lasts (T8047), each line all of
 * it so far: an AI CLI drops what a hook it cuts at its time limit printed, so a file whose run is over is that text.
 */
export class HookCarry {
  private readonly files: Files;
  private readonly folder: string;
  private readonly newId: () => string;
  private readonly clock: Clock;

  constructor(files: Files, folder: string, newId: () => string, clock: Clock) {
    this.files = files;
    this.folder = folder;
    this.newId = newId;
    this.clock = clock;
  }

  /**
   * Removes every carried file of the folder last written over `CARRY_MAX_AGE_MS` ago: those of sessions that ended
   * with text no prompt took. Returns how many went.
   */
  async sweep(): Promise<number> {
    const oldest = this.clock.now() - CARRY_MAX_AGE_MS;
    let removed = 0;
    for (const name of await this.files.list(this.folder)) {
      if (!CARRY_FILE.test(name)) {
        continue;
      }
      const path = join(this.folder, name);
      const at = await this.files.modifiedAt(path);
      if (at !== undefined && at < oldest && (await this.files.remove(path))) {
        removed += 1;
      }
    }
    return removed;
  }

  /** Adds `text` to what the session's next prompt reply gives; nothing for an unsafe session id or empty text. */
  async keep(session: string, text: CarriedText): Promise<void> {
    const path = this.pathOf(session);
    if (path === undefined || !hasCarried(text)) {
      return;
    }
    await this.files.append(path, carryLine(text));
  }

  /** Holds `text`, all the run has for its reply so far, until `letGo`; nothing for an unsafe session id or empty text. */
  async hold(session: string, run: CarryRun, text: CarriedText): Promise<void> {
    const path = this.heldPathOf(session, run);
    if (path !== undefined && hasCarried(text)) {
      await this.files.append(path, carryLine(text));
    }
  }

  /** Ends the run's hold: it was not cut, so its text went out or was kept. */
  async letGo(session: string, run: CarryRun): Promise<void> {
    const path = this.heldPathOf(session, run);
    if (path !== undefined) {
      await this.files.remove(path);
    }
  }

  /**
   * What the session's cut runs held, oldest first, once. A run is over when its process is gone, or, as a server's
   * process outlives the runs it answers and a pid is used again, when its file is `HOOK_UNFINISHED_AFTER_MS` old.
   */
  async takeCut(session: string, alive: (pid: number) => boolean): Promise<CarriedText | undefined> {
    if (!SAFE_SESSION.test(session)) {
      return undefined;
    }
    const prefix = `${session}.`;
    const over: { readonly path: string; readonly at: number }[] = [];
    for (const name of await this.files.list(this.folder)) {
      const pid = name.startsWith(prefix) ? HELD_RUN.exec(name.slice(prefix.length))?.[1] : undefined;
      if (pid === undefined) {
        continue;
      }
      const path = join(this.folder, name);
      const at = await this.files.modifiedAt(path);
      if (at !== undefined && (!alive(Number(pid)) || this.clock.now() - at >= HOOK_UNFINISHED_AFTER_MS)) {
        over.push({ path, at });
      }
    }
    let cut: CarriedText | undefined;
    for (const { path } of over.sort((a, b) => a.at - b.at)) {
      cut = joinCarried(cut, (await this.takenTexts(path)).at(-1));
    }
    return hasCarried(cut) ? cut : undefined;
  }

  /** What was kept for the session, once: a second take finds nothing until a hook keeps more. */
  async take(session: string): Promise<CarriedText | undefined> {
    const path = this.pathOf(session);
    if (path === undefined) {
      return undefined;
    }
    let carried: CarriedText | undefined;
    for (const text of await this.takenTexts(path)) {
      carried = joinCarried(carried, text);
    }
    return hasCarried(carried) ? carried : undefined;
  }

  /** The texts of the file at `path`, a line each, for the one caller that moved it away; none for any other. */
  private async takenTexts(path: string): Promise<CarriedText[]> {
    const taking = `${path}.${this.newId()}.taking`;
    if (!(await this.files.move(path, taking))) {
      return [];
    }
    const text = await this.files.readTail(taking, CARRY_READ_BYTES);
    await this.files.remove(taking);
    return parseJsonl(text ?? '').records.map(({ record }) => ({ context: stringField(record, 'context'), notice: stringField(record, 'notice') }));
  }

  private heldPathOf(session: string, run: CarryRun): string | undefined {
    return SAFE_SESSION.test(session) ? join(this.folder, `${session}.${run.pid}.${run.id}.held`) : undefined;
  }

  private pathOf(session: string): string | undefined {
    return SAFE_SESSION.test(session) ? join(this.folder, `${session}.jsonl`) : undefined;
  }
}

/**
 * The text of one hook run, held on disk from the moment a step marks it as given until the run ends, so a run cut
 * midway leaves it to the session's next prompt (T8047). A run with no text writes nothing. A write that fails is
 * dropped: the hook answers as it would without the hold.
 */
export class HeldText {
  private readonly store: HookCarry;
  private readonly session: string;
  private readonly run: CarryRun;
  private taken: CarriedText | undefined;
  private steps: CarriedText | undefined;
  private answer: CarriedText | undefined;
  /** The writes, one after another: a reply is told of without waiting, and the end waits for all. */
  private writing: Promise<void> = Promise.resolve();

  constructor(store: HookCarry, session: string, run: CarryRun) {
    this.store = store;
    this.session = session;
    this.run = run;
  }

  /** Text this run took from the store, which no file holds any more. */
  took(text: CarriedText): Promise<void> {
    this.taken = text;
    return this.write();
  }

  /** Text a step gives the reply to come. */
  add(text: CarriedText): Promise<void> {
    this.steps = joinCarried(this.steps, text);
    return this.write();
  }

  /**
   * A reply that went out: its text stands for all held before, which it holds too. A refused prompt's is not held:
   * the human saw the refusal, and its reason may quote what the prompt must not repeat.
   */
  replied(on: HookEventName, reply: HookReply): void {
    const refused = refusalOf(reply.verdict);
    if (on === 'prompt' && refused !== undefined) {
      return;
    }
    this.answer = joinCarried(this.answer, { context: joined(refused?.reason, reply.context), notice: reply.notice });
    void this.write();
  }

  /** The run's end: the steps' text no reply gave goes to the next prompt, and the hold is let go. */
  async end(): Promise<void> {
    await this.writing;
    if (this.answer === undefined && hasCarried(this.steps)) {
      await this.store.keep(this.session, this.steps);
    }
    if (hasCarried(this.current())) {
      await this.store.letGo(this.session, this.run);
    }
  }

  private current(): CarriedText {
    return this.answer ?? joinCarried(this.taken, this.steps);
  }

  private write(): Promise<void> {
    const text = this.current();
    this.writing = this.writing.then(() => this.store.hold(this.session, this.run, text)).catch(() => undefined);
    return this.writing;
  }
}

/**
 * Text taken for a prompt reply, handed once: the first prompt reply written with it gives it, unless that reply
 * refuses the prompt, whose reply has no room for it. `state` tells the hook run afterwards whether it went out.
 */
export class PromptCarry {
  private readonly text: CarriedText;
  private current: 'open' | 'given' | 'refused' = 'open';

  constructor(text: CarriedText) {
    this.text = text;
  }

  get carried(): CarriedText {
    return this.text;
  }

  get state(): 'open' | 'given' | 'refused' {
    return this.current;
  }

  /** `reply` with the carried text before its own, the first time; `reply` itself after that or for a refusal. */
  into(reply: HookReply | undefined): HookReply | undefined {
    if (this.current !== 'open') {
      return reply;
    }
    if (refusalOf(reply?.verdict) !== undefined) {
      this.current = 'refused';
      return reply;
    }
    this.current = 'given';
    const both = joinCarried(this.text, reply);
    return { ...reply, context: both.context, notice: both.notice };
  }
}
