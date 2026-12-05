import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { refusal } from './permission.ts';
import { CARRY_READ_BYTES, carryFolder, HookCarry, joinCarried, PromptCarry } from './hook-carry.ts';

const FOLDER = carryFolder('/kit', 'antigravity-cli');

function carryOver(files: MemoryFiles): HookCarry {
  let ids = 0;
  return new HookCarry(files, FOLDER, () => {
    ids += 1;
    return `id${ids}`;
  });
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
