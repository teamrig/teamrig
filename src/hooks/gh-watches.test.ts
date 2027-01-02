import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ghWatchOf } from './gh-watches.ts';

function watchOf(line: string): ReturnType<typeof ghWatchOf> {
  return ghWatchOf(line.split(' ').map((text) => ({ text, dynamic: false })));
}

describe('ghWatchOf: a gh call that waits for checks or a run (T8225)', () => {
  it('finds gh run watch whatever its flags, and names the one-time read of the run', () => {
    for (const line of ['run watch', 'run watch 12', 'run -R acme/web watch 12', 'run watch 12 --exit-status']) {
      assert.deepEqual(watchOf(line), { what: 'gh run watch', instead: '`teamrig gh -- run view <id> -R <owner>/<name>`' }, line);
    }
  });

  it('finds gh pr checks with its watch on, the last --watch deciding', () => {
    for (const line of ['pr checks 5 --watch', 'pr checks --watch=true 5', 'pr -R acme/web checks 5 --watch', 'pr checks 5 --watch=false --watch', 'pr checks 5 --watch=1']) {
      assert.deepEqual(watchOf(line), { what: 'gh pr checks --watch', instead: '`teamrig gh -- pr checks <number> -R <owner>/<name>`' }, line);
    }
  });

  it('passes a call that ends by itself', () => {
    for (const line of ['pr checks 5', 'pr checks 5 --watch=false', 'pr checks 5 --watch --watch=0', 'pr checks 5 --interval 5', 'run view 12', 'run list', 'pr view 5', 'api user']) {
      assert.equal(watchOf(line), undefined, line);
    }
    assert.equal(ghWatchOf([]), undefined);
  });

  it('passes a call that only prints its help', () => {
    for (const line of ['run watch --help', 'run --help', 'pr checks --watch -h']) {
      assert.equal(watchOf(line), undefined, line);
    }
  });
});
