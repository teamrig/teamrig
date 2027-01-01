import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addedEntries, type GitFeed, readObjects } from './git-objects.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

/** A `git cat-file --batch` holding the given objects, recording how many ids each call asks for. */
function batch(objects: Readonly<Record<string, string>>, asked: number[] = []): GitFeed {
  return async (_args, input) => {
    const ids = input.split('\n').filter((line) => line !== '');
    asked.push(ids.length);
    return Buffer.concat(ids.map((id) => {
      const content = objects[id];
      return Buffer.from(content === undefined ? `${id} missing\n` : `${id} blob ${Buffer.byteLength(content)}\n${content}\n`);
    }));
  };
}

async function texts(objects: AsyncGenerator<Buffer>): Promise<string[]> {
  const read: string[] = [];
  for await (const content of objects) read.push(content.toString('utf8'));
  return read;
}

describe('readObjects', () => {
  it('gives each content in the order asked, line ends and empty ones kept, a few gits for all', async () => {
    const asked: number[] = [];
    assert.deepEqual(await texts(readObjects(batch({ [A]: `one\n${B} blob 3\n`, [B]: '', [C]: 'é' }, asked), [C, A, B], 2)), ['é', `one\n${B} blob 3\n`, '']);
    assert.deepEqual(asked, [2, 1]);
  });

  it('throws on a missing object and on output that ends early, never passing over one', async () => {
    await assert.rejects(texts(readObjects(batch({ [A]: 'one' }), [A, B])), new RegExp(`did not give object ${B}: ${B} missing`));
    await assert.rejects(texts(readObjects(async () => Buffer.from(''), [A])), /its output ended early/);
    await assert.rejects(texts(readObjects(async () => Buffer.from(`${A} blob 10\nshort\n`), [A])), new RegExp(`did not give object ${A}`));
  });
});

describe('addedEntries', () => {
  it('starts no git for no commit, and throws on output it does not expect', async () => {
    const none: GitFeed = async () => assert.fail('no git is needed');
    assert.deepEqual(await addedEntries(none, []), []);
    await assert.rejects(addedEntries(async () => Buffer.from(`${A}\0garbled\0a.txt\0`), [A]), /unexpected git diff-tree output: garbled/);
  });
});
