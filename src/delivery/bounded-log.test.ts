import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, openSync, writeSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { nodeFiles } from '../core/files.ts';
import { realSleep } from '../core/lock.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { BOUNDED_LOG_MAX_BYTES, boundedLog, LOG_MOVE_RETRY_MS } from './bounded-log.ts';

const PLACES = { log: resolve('/', 'deploys', 'run.log'), previous: resolve('/', 'deploys', 'run.previous.log') };
const FULL = 'x'.repeat(BOUNDED_LOG_MAX_BYTES);

/** Files whose moves and appends fail while told to, counting the moves tried. */
class HeldFiles extends MemoryFiles {
  movesFail = false;
  appendsFail = false;
  moves = 0;

  override async move(from: string, to: string): Promise<boolean> {
    this.moves += 1;
    if (this.movesFail) {
      throw new Error('EPERM: held open');
    }
    return super.move(from, to);
  }

  override async append(path: string, text: string): Promise<void> {
    if (this.appendsFail) {
      throw new Error('ENOSPC: disk full');
    }
    await super.append(path, text);
  }
}

function harness(): { files: HeldFiles; clock: FakeClock; fallen: string[]; write: (...lines: string[]) => Promise<void> } {
  const files = new HeldFiles();
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const fallen: string[] = [];
  const log = boundedLog(files, clock, PLACES, (line) => fallen.push(line));
  const write = async (...lines: string[]): Promise<void> => {
    for (const line of lines) {
      log.write(line);
    }
    await log.flushed();
  };
  return { files, clock, fallen, write };
}

describe('a bounded log (T8087)', () => {
  it('appends the lines in order after what the log holds, moving nothing below the bound', async () => {
    const { files, write } = harness();
    await files.write(PLACES.log, FULL.slice(1));
    await write('one');
    assert.deepEqual([files.get(PLACES.log), files.get(PLACES.previous), files.moves], [`${FULL.slice(1)}one\n`, undefined, 0]);
  });

  it('moves a full log aside in place of the one moved before, then starts anew', async () => {
    const { files, write } = harness();
    await files.write(PLACES.log, FULL);
    await files.write(PLACES.previous, 'older\n');
    await write('one', 'two');
    assert.deepEqual([files.get(PLACES.log), files.get(PLACES.previous), files.moves], ['one\ntwo\n', FULL, 1]);
  });

  it('writes on when the move fails, and tries it again only after a while', async () => {
    const { files, clock, write } = harness();
    await files.write(PLACES.log, FULL);
    files.movesFail = true;
    await write('one', 'two');
    assert.deepEqual([files.get(PLACES.log), files.moves], [`${FULL}one\ntwo\n`, 1]);
    files.movesFail = false;
    clock.advance(LOG_MOVE_RETRY_MS);
    await write('three');
    assert.deepEqual([files.get(PLACES.log), files.get(PLACES.previous), files.moves], ['three\n', `${FULL}one\ntwo\n`, 2]);
  });

  it('hands a line it cannot append to the fallback, and appends the next', async () => {
    const { files, fallen, write } = harness();
    files.appendsFail = true;
    await write('one');
    files.appendsFail = false;
    await write('two');
    assert.deepEqual([fallen, files.get(PLACES.log)], [['one'], 'two\n']);
  });
});

describe('a bounded log on real files (T8087)', () => {
  let root = '';

  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'kit-bounded-log-'));
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('moves the log while a handle holds it open, as the one a hidden dispatcher starts with; that handle follows the moved file', async () => {
    const files = nodeFiles(realSleep);
    const places = { log: join(root, 'run.log'), previous: join(root, 'run.previous.log') };
    const fallen: string[] = [];
    await files.write(places.log, FULL);
    const held = openSync(places.log, 'a');
    try {
      const log = boundedLog(files, { now: () => Date.now() }, places, (line) => fallen.push(line));
      log.write('one');
      await log.flushed();
      writeSync(held, 'a crash\n');
    } finally {
      closeSync(held);
    }
    assert.deepEqual([await files.read(places.log), await files.readTail(places.previous, 8), fallen], ['one\n', 'a crash\n', []]);
  });
});
