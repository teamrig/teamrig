import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { stringField } from '../core/guards.ts';
import { parseJsonl, toJsonlLine } from '../core/jsonl.ts';
import type { Clock } from '../core/lock.ts';
import { refusalOf, type HookReply } from '../ports/host/index.ts';

export const CARRY_VERSION = 1;

/**
 * How long a carried file outlives its last write before a sweep removes it. A session that ended after a tool call
 * never takes its file, and a host with no session-end hook (Antigravity CLI) or a killed tab gives no end to act on,
 * so age is the one sign every host gives; text a day old answers a turn the session has long moved past.
 */
export const CARRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The files a carry folder holds: a session's file and one a take was reading when its process died. */
const CARRY_FILE = /\.(jsonl|taking)$/;

/**
 * The most of a session's carried file a take reads, from its end: a session whose tools run for long with no prompt
 * between gives the model the latest text, never an unbounded file.
 */
export const CARRY_READ_BYTES = 64 * 1024;

/** Text a hook gave after a tool, kept for the session's next prompt reply (T5583). */
export interface CarriedText {
  readonly context?: string | undefined;
  readonly notice?: string | undefined;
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

/** The folder of the carried files of the sessions of host `hostId`, under the kit home. */
export function carryFolder(kitHome: string, hostId: string): string {
  return join(kitHome, 'hooks', 'carried', hostId);
}

/**
 * One file per session, `<session>.jsonl`, of `{"v":1,"context":"…","notice":"…"}` lines: a host runs a session's
 * hooks one after another, and each append is one write, so lines stay whole. A take first moves the file to a name
 * of its own, so a line a later hook appends meanwhile starts a new file and is never lost with the taken one.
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
    await this.files.append(path, toJsonlLine({
      v: CARRY_VERSION,
      ...(text.context === undefined || text.context === '' ? {} : { context: text.context }),
      ...(text.notice === undefined || text.notice === '' ? {} : { notice: text.notice }),
    }));
  }

  /** What was kept for the session, once: a second take finds nothing until a hook keeps more. */
  async take(session: string): Promise<CarriedText | undefined> {
    const path = this.pathOf(session);
    if (path === undefined) {
      return undefined;
    }
    const taking = `${path}.${this.newId()}.taking`;
    if (!(await this.files.move(path, taking))) {
      return undefined;
    }
    const text = await this.files.readTail(taking, CARRY_READ_BYTES);
    await this.files.remove(taking);
    let carried: CarriedText | undefined;
    for (const { record } of parseJsonl(text ?? '').records) {
      carried = joinCarried(carried, { context: stringField(record, 'context'), notice: stringField(record, 'notice') });
    }
    return hasCarried(carried) ? carried : undefined;
  }

  private pathOf(session: string): string | undefined {
    return SAFE_SESSION.test(session) ? join(this.folder, `${session}.jsonl`) : undefined;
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
