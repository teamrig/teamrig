import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pushedWorkOf, type PushedWork } from './light-push.ts';

const FOLDER = '/work/app';

/** What the push `words`, run in {@link FOLDER}, sends. */
function read(...words: string[]): PushedWork | undefined {
  return pushedWorkOf(words, FOLDER, 'linux');
}

describe('the work a git push names (T8511)', () => {
  for (const [words, work] of [
    [['git', 'push'], { remote: 'origin', source: 'HEAD' }],
    [['git.exe', 'push', 'fork'], { remote: 'fork', source: 'HEAD' }],
    [['git', 'push', '-u', 'origin', 'feat/a'], { remote: 'origin', source: 'feat/a' }],
    [['git', 'push', '--force-with-lease', 'origin', 'HEAD:feat/a'], { remote: 'origin', source: 'HEAD' }],
    [['git', 'push', '--force-with-lease=feat/a:1234abc', 'origin', '+1234abc:refs/heads/feat/a'], { remote: 'origin', source: '1234abc' }],
    [['git', 'push', 'origin', 'feat/a', '--quiet'], { remote: 'origin', source: 'feat/a' }],
  ] as const) {
    it(`reads ${words.join(' ')}`, () => {
      assert.deepEqual(read(...words), { folder: FOLDER, ...work });
    });
  }

  it('moves the folder by each -C, in turn, by the platform\'s paths', () => {
    assert.equal(read('git', '-C', '../other', '-C', 'sub', 'push')?.folder, '/work/other/sub');
    assert.equal(pushedWorkOf(['git', '-C', 'D:/other', 'push'], 'C:\\work\\app', 'win32')?.folder, 'D:\\other');
  });

  for (const words of [
    ['git push origin feat/a'],
    ['npm', 'run', 'push'],
    ['git', 'fetch', 'origin'],
    ['git', '-C'],
    ['git', '-c', 'core.hooksPath=x', 'push'],
    ['git', 'push', '--all'],
    ['git', 'push', '--mirror', 'origin'],
    ['git', 'push', '--tags'],
    ['git', 'push', '--delete', 'origin', 'feat/a'],
    ['git', 'push', 'origin', ':feat/a'],
    ['git', 'push', 'origin', 'feat/a', 'feat/b'],
    ['git', 'push', 'https://example.com/app.git', 'feat/a'],
    ['git', 'push', '../app.git', 'feat/a'],
  ]) {
    it(`does not read ${JSON.stringify(words)}`, () => {
      assert.equal(read(...words), undefined);
    });
  }
});
