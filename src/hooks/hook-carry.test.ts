import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { refusal } from './permission.ts';
import type { Clock } from '../core/lock.ts';
import { CARRY_MAX_AGE_MS, CARRY_READ_BYTES, carryFolder, HeldText, HOOK_UNFINISHED_AFTER_MS, HookCarry, joinCarried, PromptCarry } from './hook-carry.ts';

const FOLDER = carryFolder('/kit', 'antigravity-cli');

/** A clock a test moves by hand. */
class SetClock implements Clock {
  at: number;

  constructor(at: number) {
    this.at = at;
  }

  now(): number {
    return this.at;
  }
}

function carryOver(files: MemoryFiles, clock: Clock = new SetClock(0)): HookCarry {
  let ids = 0;
  return new HookCarry(files, FOLDER, () => {
    ids += 1;
    return `id${ids}`;
  }, clock);
}

describe('HookCarry', () => {
  it('gives what hooks kept for a session once, in the order they kept it', async () => {
    const files = new MemoryFiles();
    const carry = carryOver(files);
    await carry.keep('conv-1', { context: 'first' });
    await carry.keep('conv-1', { context: 'second', notice: 'look' });
    await carry.keep('conv-2', { context: 'other session' });
    assert.deepEqual(await carry.take('conv-1'), { context: 'first\n\nsecond', notice: 'look' });
    assert.equal(await carry.take('conv-1'), undefined);
    assert.deepEqual(await carry.take('conv-2'), { context: 'other session', notice: undefined });
    assert.deepEqual(files.paths(), []);
  });

  it('keeps under the host folder of the kit home and nothing for empty text', async () => {
    const files = new MemoryFiles();
    const carry = carryOver(files);
    await carry.keep('conv-1', {});
    await carry.keep('conv-1', { context: '', notice: '' });
    assert.deepEqual(files.paths(), []);
    await carry.keep('conv-1', { notice: 'n' });
    assert.deepEqual(files.paths(), [join(FOLDER, 'conv-1.jsonl').replaceAll('\\', '/')]);
  });

  it('refuses a session id that could name a path outside its folder', async () => {
    const files = new MemoryFiles();
    const carry = carryOver(files);
    for (const session of ['../x', 'a/b', 'a\\b', '.hidden', '..', '']) {
      await carry.keep(session, { context: 'x' });
      assert.equal(await carry.take(session), undefined, session);
    }
    assert.deepEqual(files.paths(), []);
  });

  it('reads only the end of a file grown past its bound, damaged lines skipped', async () => {
    const files = new MemoryFiles();
    const carry = carryOver(files);
    await carry.keep('conv-1', { context: 'x'.repeat(CARRY_READ_BYTES) });
    await carry.keep('conv-1', { context: 'latest' });
    await files.append(join(FOLDER, 'conv-1.jsonl'), 'not json\n');
    assert.deepEqual(await carry.take('conv-1'), { context: 'latest', notice: undefined });
  });

  it('sweeps the files of sessions that ended with text no prompt took, once past their age', async () => {
    const clock = new SetClock(0);
    const files = new MemoryFiles({}, clock);
    const carry = carryOver(files, clock);
    await carry.keep('ended', { context: 'never taken' });
    await files.write(join(FOLDER, 'crashed.jsonl.id9.taking'), '{"v":1,"context":"x"}\n');
    clock.at = CARRY_MAX_AGE_MS;
    await carry.keep('live', { context: 'kept now' });
    assert.equal(await carry.sweep(), 0, 'a file exactly at its age stays');
    clock.at = CARRY_MAX_AGE_MS + 1;
    assert.equal(await carry.sweep(), 2);
    assert.deepEqual(files.paths(), [join(FOLDER, 'live.jsonl').replaceAll('\\', '/')]);
    assert.deepEqual(await carry.take('live'), { context: 'kept now', notice: undefined });
  });

  it('leaves a file the folder holds that is no carried file, and sweeps an empty or missing folder', async () => {
    const clock = new SetClock(0);
    const files = new MemoryFiles({ [join(FOLDER, 'note.txt')]: 'other' }, clock);
    const carry = carryOver(files, clock);
    assert.equal(await carryOver(new MemoryFiles(), clock).sweep(), 0);
    clock.at = 2 * CARRY_MAX_AGE_MS;
    assert.equal(await carry.sweep(), 0);
    assert.deepEqual(files.paths(), [join(FOLDER, 'note.txt').replaceAll('\\', '/')]);
  });
});

describe('HookCarry, the text of a run cut midway (T8047)', () => {
  const GONE = (): boolean => false;
  const RUNS = (): boolean => true;

  it('gives the last text each cut run held, oldest run first, once', async () => {
    const clock = new SetClock(0);
    const files = new MemoryFiles({}, clock);
    const carry = carryOver(files, clock);
    await carry.hold('conv-1', { pid: 9, id: 'a' }, { context: 'first' });
    await carry.hold('conv-1', { pid: 9, id: 'a' }, { context: 'first, grown', notice: 'look' });
    clock.at = 1;
    await carry.hold('conv-1', { pid: 5, id: 'b' }, { context: 'second' });
    assert.deepEqual(await carry.takeCut('conv-1', GONE), { context: 'first, grown\n\nsecond', notice: 'look' });
    assert.equal(await carry.takeCut('conv-1', GONE), undefined);
    assert.deepEqual(files.paths(), []);
  });

  it('leaves a run whose process lives until its file is older than any hook runs', async () => {
    const clock = new SetClock(0);
    const carry = carryOver(new MemoryFiles({}, clock), clock);
    await carry.hold('conv-1', { pid: 9, id: 'a' }, { context: 'held' });
    clock.at = HOOK_UNFINISHED_AFTER_MS - 1;
    assert.equal(await carry.takeCut('conv-1', RUNS), undefined);
    clock.at = HOOK_UNFINISHED_AFTER_MS;
    assert.deepEqual(await carry.takeCut('conv-1', RUNS), { context: 'held', notice: undefined });
  });

  it('finds nothing once the run let go, nor for another session whose id begins the same', async () => {
    const files = new MemoryFiles();
    const carry = carryOver(files);
    await carry.hold('conv-1', { pid: 9, id: 'a' }, { context: 'held' });
    await carry.hold('conv-1.5', { pid: 9, id: 'a' }, { context: 'other' });
    await carry.letGo('conv-1', { pid: 9, id: 'a' });
    assert.equal(await carry.takeCut('conv-1', GONE), undefined);
    assert.deepEqual(await carry.takeCut('conv-1.5', GONE), { context: 'other', notice: undefined });
  });

  it('holds nothing for empty text or an unsafe session id, and sweeps a held file a day old', async () => {
    const clock = new SetClock(0);
    const files = new MemoryFiles({}, clock);
    const carry = carryOver(files, clock);
    await carry.hold('conv-1', { pid: 9, id: 'a' }, { context: '' });
    await carry.hold('../x', { pid: 9, id: 'a' }, { context: 'x' });
    assert.equal(await carry.takeCut('../x', GONE), undefined);
    assert.deepEqual(files.paths(), []);
    await carry.hold('ended', { pid: 9, id: 'a' }, { context: 'never taken' });
    clock.at = CARRY_MAX_AGE_MS + 1;
    assert.equal(await carry.sweep(), 1);
  });
});

describe('HeldText (T8047)', () => {
  const RUN = { pid: 9, id: 'a' };

  /** What the session's next prompt would find, were the run cut now. */
  function cutNow(carry: HookCarry): ReturnType<HookCarry['takeCut']> {
    return carry.takeCut('conv-1', () => false);
  }

  it('holds the taken text and the steps\' until a reply, whose text then stands for them', async () => {
    const carry = carryOver(new MemoryFiles());
    const steps = new HeldText(carry, 'conv-1', RUN);
    await steps.took({ context: 'taken' });
    await steps.add({ context: 'one' });
    await steps.add({ notice: 'two' });
    assert.deepEqual(await cutNow(carry), { context: 'taken\n\none', notice: 'two' });

    const replied = new HeldText(carry, 'conv-1', RUN);
    await replied.add({ context: 'one' });
    replied.replied('stop', { verdict: { kind: 'block', reason: 'write the handover' }, notice: 'one, two' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(await cutNow(carry), { context: 'write the handover', notice: 'one, two' });
  });

  it('never holds the refusal of a prompt', async () => {
    const files = new MemoryFiles();
    const held = new HeldText(carryOver(files), 'conv-1', RUN);
    held.replied('prompt', { verdict: { kind: 'block', reason: 'a secret' } });
    await held.end();
    assert.deepEqual(files.paths(), []);
  });

  it('leaves no file at its end, the text no reply gave kept for the next prompt', async () => {
    const files = new MemoryFiles();
    const carry = carryOver(files);
    const unsaid = new HeldText(carry, 'conv-1', RUN);
    await unsaid.add({ notice: 'unsaid' });
    await unsaid.end();
    assert.deepEqual(await carry.take('conv-1'), { context: undefined, notice: 'unsaid' });
    const said = new HeldText(carry, 'conv-1', RUN);
    await said.add({ notice: 'said' });
    said.replied('stop', { notice: 'said' });
    await said.end();
    assert.deepEqual(files.paths(), []);
  });
});

describe('PromptCarry', () => {
  it('puts the carried text before the reply\'s own, once', () => {
    const carry = new PromptCarry({ context: 'carried', notice: 'seen' });
    assert.deepEqual(carry.into({ context: 'own' }), { context: 'carried\n\nown', notice: 'seen' });
    assert.equal(carry.state, 'given');
    assert.deepEqual(carry.into({ context: 'again' }), { context: 'again' });
  });

  it('gives the carried text alone for a prompt the hook said nothing to', () => {
    const carry = new PromptCarry({ context: 'carried' });
    assert.deepEqual(carry.into(undefined), { context: 'carried', notice: undefined });
  });

  it('holds the text back from a refused prompt, whose reply has no room for it', () => {
    const carry = new PromptCarry({ context: 'carried' });
    const refused = refusal('a secret');
    assert.deepEqual(carry.into(refused), refused);
    assert.equal(carry.state, 'refused');
  });

  it('joins part by part, skipping empty parts', () => {
    assert.deepEqual(joinCarried({ context: '', notice: 'a' }, { context: 'b' }), { context: 'b', notice: 'a' });
  });
});
