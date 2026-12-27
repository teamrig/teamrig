// The counters of the mail this home sends and takes, in the relay folder's counters.json. A seq used twice would make
// a peer drop new mail as a replay, and a mark that fell back would let an old envelope in again, so each change is on
// the disk before anyone acts on it.

import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { KIT_RELAY_FOLDER } from '../core/home.ts';
import type { Mutex } from '../core/lock.ts';
import type { CounterStore, Position } from './ports.ts';
import { bytesField, readStateFile, stateFileText, stateProblem } from './state-file.ts';
import { toBase64url } from './wire/base64url.ts';
import { requireLength } from './wire/canonical.ts';
import { EPOCH_BYTES } from './wire/envelope.ts';
import { HOME_ID_BYTES } from './wire/keys.ts';

const COUNTERS_FILE = 'counters.json';
const COUNTERS_FORMAT = 1;
/** A seq as text, since JSON's numbers do not hold 64 bits. */
const SEQ_TEXT = /^(?:0|[1-9]\d{0,19})$/;

export interface FileCountersDeps {
  readonly files: Pick<Files, 'read'>;
  /** Replaces the file and resolves once the disk holds it: `writeDurable`. */
  readonly writeDurable: (path: string, text: string) => Promise<void>;
  readonly kitHome: string;
  readonly homeId: Uint8Array;
  readonly lock: Mutex;
  readonly random: (bytes: number) => Uint8Array;
}

/** The last seq sent to a home. */
interface Sent {
  readonly to: Uint8Array;
  readonly seq: bigint;
}

/** The highest seq taken from a home in one of its epochs. */
interface Taken extends Position {
  readonly from: Uint8Array;
}

interface Counters {
  readonly epoch: Uint8Array;
  readonly sent: readonly Sent[];
  readonly taken: readonly Taken[];
}

/**
 * The counter store. A missing file, or another home's, starts a new random epoch. One that cannot be read, or that a
 * newer teamrig wrote, makes each call throw: starting afresh there would lose the marks that keep old mail out.
 */
export class FileCounters implements CounterStore {
  private readonly deps: FileCountersDeps;
  private readonly path: string;

  constructor(deps: FileCountersDeps) {
    this.deps = deps;
    this.path = join(deps.kitHome, KIT_RELAY_FOLDER, COUNTERS_FILE);
  }

  async next(to: Uint8Array): Promise<Position> {
    requireLength('recipient', to, HOME_ID_BYTES);
    return this.deps.lock.run(async () => {
      const counters = await this.readOrStart();
      const seq = (counters.sent.find((sent) => same(sent.to, to))?.seq ?? 0n) + 1n;
      await this.write({ ...counters, sent: [...counters.sent.filter((sent) => !same(sent.to, to)), { to, seq }] });
      return { epoch: counters.epoch, seq };
    });
  }

  async highWater(from: Uint8Array, epoch: Uint8Array): Promise<bigint | undefined> {
    return (await this.read())?.taken.find(isMark(from, epoch))?.seq;
  }

  async raise(from: Uint8Array, { epoch, seq }: Position): Promise<void> {
    requireLength('sender', from, HOME_ID_BYTES);
    requireLength('epoch', epoch, EPOCH_BYTES);
    await this.deps.lock.run(async () => {
      const counters = await this.readOrStart();
      const mark = counters.taken.find(isMark(from, epoch));
      if (mark === undefined || seq > mark.seq) {
        await this.write({ ...counters, taken: [...counters.taken.filter((taken) => taken !== mark), { from, epoch, seq }] });
      }
    });
  }

  private async readOrStart(): Promise<Counters> {
    return (await this.read()) ?? { epoch: this.deps.random(EPOCH_BYTES), sent: [], taken: [] };
  }

  /** This home's counters, or undefined when it has none yet. */
  private async read(): Promise<Counters | undefined> {
    const read = await readStateFile(this.deps.files, this.path, COUNTERS_FORMAT);
    if (read.kind === 'absent') {
      return undefined;
    }
    if (read.kind !== 'read') {
      throw new Error(stateProblem(this.path, read));
    }
    const home = bytesField(read.record, 'homeId', HOME_ID_BYTES);
    if (home !== undefined && !same(home, this.deps.homeId)) {
      return undefined;
    }
    const counters = countersOf(read.record);
    if (home === undefined || counters === undefined) {
      throw new Error(stateProblem(this.path, { kind: 'unreadable', reason: 'its counters are not as teamrig wrote them' }));
    }
    return counters;
  }

  private write({ epoch, sent, taken }: Counters): Promise<void> {
    const fields = {
      homeId: toBase64url(this.deps.homeId),
      epoch: toBase64url(epoch),
      sent: sent.map(({ to, seq }) => ({ to: toBase64url(to), seq: String(seq) })),
      taken: taken.map((mark) => ({ from: toBase64url(mark.from), epoch: toBase64url(mark.epoch), seq: String(mark.seq) })),
    };
    return this.deps.writeDurable(this.path, stateFileText(COUNTERS_FORMAT, fields));
  }
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(b);
}

function isMark(from: Uint8Array, epoch: Uint8Array): (taken: Taken) => boolean {
  return (taken) => same(taken.from, from) && same(taken.epoch, epoch);
}

function countersOf(record: JsonRecord): Counters | undefined {
  const epoch = bytesField(record, 'epoch', EPOCH_BYTES);
  const sent = listOf(record['sent'], sentOf);
  const taken = listOf(record['taken'], takenOf);
  return epoch === undefined || sent === undefined || taken === undefined ? undefined : { epoch, sent, taken };
}

/** Every item as `read` gives it, or undefined when the value is no list or one item is not as it was written. */
function listOf<T>(value: unknown, read: (record: JsonRecord) => T | undefined): readonly T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: T[] = [];
  for (const item of value) {
    const one = isRecord(item) ? read(item) : undefined;
    if (one === undefined) {
      return undefined;
    }
    items.push(one);
  }
  return items;
}

function sentOf(record: JsonRecord): Sent | undefined {
  const to = bytesField(record, 'to', HOME_ID_BYTES);
  const seq = seqOf(record);
  return to === undefined || seq === undefined ? undefined : { to, seq };
}

function takenOf(record: JsonRecord): Taken | undefined {
  const from = bytesField(record, 'from', HOME_ID_BYTES);
  const epoch = bytesField(record, 'epoch', EPOCH_BYTES);
  const seq = seqOf(record);
  return from === undefined || epoch === undefined || seq === undefined ? undefined : { from, epoch, seq };
}

function seqOf(record: JsonRecord): bigint | undefined {
  const text = stringField(record, 'seq');
  return text !== undefined && SEQ_TEXT.test(text) ? BigInt(text) : undefined;
}
