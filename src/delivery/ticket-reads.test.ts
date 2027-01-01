import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { TicketReads } from './ticket-reads.ts';

const LINE = join('state', 'host.lock.queue');

/** A read asked and not answered yet. */
interface HeldRead {
  resolve(text: string | undefined): void;
  reject(error: Error): void;
}

/** Files whose every read is answered by hand, in the order they were asked. */
class HeldReads implements Pick<Files, 'read'> {
  readonly paths: string[] = [];
  private readonly held: HeldRead[] = [];

  read(path: string): Promise<string | undefined> {
    this.paths.push(path);
    return new Promise((resolve, reject) => {
      this.held.push({ resolve, reject });
    });
  }

  /** The `n`th read asked, from 0. */
  at(n: number): HeldRead {
    const read = this.held[n];
    assert.ok(read !== undefined, `read ${n} was not asked`);
    return read;
  }
}

function world(): { readonly files: HeldReads; readonly clock: FakeClock; readonly reads: TicketReads } {
  const files = new HeldReads();
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  return { files, clock, reads: new TicketReads(files, clock) };
}

describe('TicketReads (T7997)', () => {
  it('answers two steps that ask at once from one read, and a third while the read is young enough', async () => {
    const { files, clock, reads } = world();
    const both = Promise.all([reads.read(LINE, 'a.json', 10_000), reads.read(LINE, 'a.json', 10_000)]);
    files.at(0).resolve('one');
    assert.deepEqual(await both, ['one', 'one']);
    await clock.sleep(9_999);
    assert.equal(await reads.read(LINE, 'a.json', 10_000), 'one');
    assert.deepEqual(files.paths, [join(LINE, 'a.json')]);
  });

  it('reads again once the last read is as old as the reader takes', async () => {
    const { files, clock, reads } = world();
    const first = reads.read(LINE, 'a.json', 10_000);
    files.at(0).resolve('one');
    await first;
    await clock.sleep(10_000);
    const second = reads.read(LINE, 'a.json', 10_000);
    files.at(1).resolve('two');
    assert.equal(await second, 'two');
  });

  it('never gives a reader that asks for a read of now one under way, and gives its read to the others', async () => {
    const { files, reads } = world();
    const early = reads.read(LINE, 'a.json', 10_000);
    const now = reads.read(LINE, 'a.json', 0);
    files.at(1).resolve('new');
    files.at(0).resolve('old');
    assert.deepEqual([await early, await now, await reads.read(LINE, 'a.json', 10_000)], ['old', 'new', 'new']);
    assert.equal(files.paths.length, 2);
  });

  it('keeps no read of a ticket that was gone, as one written again is gone for a moment', async () => {
    const { files, reads } = world();
    const gone = reads.read(LINE, 'a.json', 10_000);
    files.at(0).resolve(undefined);
    assert.equal(await gone, undefined);
    const back = reads.read(LINE, 'a.json', 10_000);
    files.at(1).resolve('back');
    assert.equal(await back, 'back');
  });

  it('fails every step that shares a failed read, and reads again for the next', async () => {
    const { files, reads } = world();
    const both = [reads.read(LINE, 'a.json', 10_000), reads.read(LINE, 'a.json', 10_000)];
    files.at(0).reject(new Error('EPERM'));
    for (const read of both) {
      await assert.rejects(read, /EPERM/);
    }
    const next = reads.read(LINE, 'a.json', 10_000);
    files.at(1).resolve('one');
    assert.equal(await next, 'one');
  });

  it('forgets the tickets that left the line, and those of no other folder', async () => {
    const { files, reads } = world();
    const other = join('other', 'host.lock.queue');
    const all = Promise.all([reads.read(LINE, 'a.json', 10_000), reads.read(LINE, 'b.json', 10_000), reads.read(other, 'a.json', 10_000)]);
    [0, 1, 2].forEach((n) => files.at(n).resolve(`read ${n}`));
    await all;
    reads.keep(LINE, ['b.json']);
    const again = reads.read(LINE, 'a.json', 10_000);
    files.at(3).resolve('read 3');
    assert.deepEqual([await again, await reads.read(LINE, 'b.json', 10_000), await reads.read(other, 'a.json', 10_000)], ['read 3', 'read 1', 'read 2']);
  });
});
