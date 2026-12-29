import type { ObjectsGit, UnreadObjects } from './push-objects.ts';

/**
 * Reads whole objects for the public-text check (#3599 slice 2a), and stops the reading of a push at the first thing
 * that cannot be read. An answer of git is used only when it comes out even at its end, never for the part that fitted.
 */

/** Thrown to end the reading of a push. */
export class Unreadable extends Error {
  readonly answer: UnreadObjects;

  constructor(why: string, shallow = false) {
    super(why);
    this.answer = { kind: 'unreadable', why, shallow };
  }
}

/** An answer of git that is not in the form it was asked for, or stops short. */
export const uneven = (): Unreadable => new Unreadable('git gave an answer the check could not read to its end');

const KINDS = ['commit', 'tag', 'tree', 'blob'] as const;
export type ObjectKind = (typeof KINDS)[number];

/** Reads over the objects of one push. Each throws `Unreadable` when it cannot give all it was asked for. */
export interface ObjectReads {
  /** What one git command writes. */
  readonly ask: (args: readonly string[], input: string) => Promise<Buffer>;
  /** The ids of each kind among `ids`. */
  readonly kindsOf: (ids: readonly string[]) => Promise<Readonly<Record<ObjectKind, readonly string[]>>>;
  /** The whole objects, in the order of `ids`. */
  readonly objects: (ids: readonly string[]) => Promise<readonly Buffer[]>;
}

const NEWLINE = 0x0a;
/** One line each, the form git reads ids in. */
export const lined = (ids: readonly string[]): string => ids.map((id) => `${id}\n`).join('');

export function objectReads(git: ObjectsGit, shallow: boolean): ObjectReads {
  // `cat-file` names an object it lacks among its answers and still ends well, so the shallow clone is told apart here.
  const missing = (): Unreadable => new Unreadable('git could not read every object the check needs', shallow);
  const ask: ObjectReads['ask'] = async (args, input) => {
    const answer = await git(args, input);
    if (answer.kind === 'unreadable') {
      throw new Unreadable(answer.why, answer.shallow);
    }
    return answer.bytes;
  };
  return {
    ask,
    async kindsOf(ids) {
      const found: Record<ObjectKind, string[]> = { commit: [], tag: [], tree: [], blob: [] };
      const rows = ids.length === 0 ? [''] : (await ask(['cat-file', '--batch-check=%(objectname) %(objecttype)'], lined(ids))).toString('latin1').split('\n');
      if (rows.pop() !== '' || rows.length !== ids.length) {
        throw uneven();
      }
      for (const [index, id] of ids.entries()) {
        if (rows[index] === `${id} missing`) {
          throw missing();
        }
        const kind = KINDS.find((name) => rows[index] === `${id} ${name}`);
        if (kind === undefined) {
          throw uneven();
        }
        found[kind].push(id);
      }
      return found;
    },
    async objects(ids) {
      const bytes = ids.length === 0 ? Buffer.alloc(0) : await ask(['cat-file', '--batch=%(objectname) %(objectsize)'], lined(ids));
      let at = 0;
      const read = ids.map((id) => {
        const from = bytes.indexOf(NEWLINE, at) + 1;
        const [name, size = '', ...more] = bytes.toString('latin1', at, Math.max(from - 1, at)).split(' ');
        if (name === id && size === 'missing') {
          throw missing();
        }
        const to = from + Number(size);
        if (name !== id || !/^\d+$/.test(size) || more.length > 0 || bytes[to] !== NEWLINE) {
          throw uneven();
        }
        at = to + 1;
        return bytes.subarray(from, to);
      });
      if (at !== bytes.length) {
        throw uneven();
      }
      return read;
    },
  };
}

/** Whether a file starts with the byte order mark of UTF-16, and which one. */
export function wideLabel(bytes: Buffer): 'utf-16le' | 'utf-16be' | undefined {
  const mark = bytes.toString('latin1', 0, 2);
  return mark === '\xff\xfe' ? 'utf-16le' : mark === '\xfe\xff' ? 'utf-16be' : undefined;
}

/** The text of a file: UTF-16 by its byte order mark, else UTF-8; undefined for one with NUL bytes, which is no text. */
export function contentOf(bytes: Buffer): string | undefined {
  const label = wideLabel(bytes);
  if (label !== undefined) {
    return new TextDecoder(label).decode(bytes);
  }
  return bytes.includes(0) ? undefined : bytes.toString('utf8');
}
