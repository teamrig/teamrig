import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchRefs } from './fetch-refs.ts';

/** git whose fetches fail with `errors` in turn, then pass; every call is kept. */
function gitFailing(errors: readonly string[]): { git: (...args: string[]) => string; calls: string[] } {
  const calls: string[] = [];
  const git = (...args: string[]): string => {
    const error = errors[calls.length];
    calls.push(args.join(' '));
    if (error !== undefined) throw new Error(error);
    return '';
  };
  return { git, calls };
}

const LOST_RACES = [
  'Command failed: git fetch\nerror: fetching ref refs/remotes/origin/main failed: incorrect old value provided',
  "Command failed: git fetch\nerror: cannot lock ref 'refs/remotes/origin/main': is at 1111111 but expected 2222222",
];

test('a fetch that passes runs once, with its arguments as given', () => {
  const { git, calls } = gitFailing([]);
  fetchRefs(git, '--prune', 'origin');
  assert.deepEqual(calls, ['fetch --quiet --prune origin']);
});

test('a fetch that lost a ref race with another worktree runs once more, the same (#782)', () => {
  for (const race of LOST_RACES) {
    const { git, calls } = gitFailing([race]);
    fetchRefs(git, 'origin', 't9-change', 'main');
    assert.deepEqual(calls, ['fetch --quiet origin t9-change main', 'fetch --quiet origin t9-change main']);
  }
});

test('a second lost race stands, and any other failure is not retried', () => {
  const twice = gitFailing(LOST_RACES);
  assert.throws(() => fetchRefs(twice.git, 'origin', 'main'), /cannot lock ref/);
  assert.equal(twice.calls.length, 2);
  const offline = gitFailing(['Command failed: git fetch\nfatal: unable to access the remote']);
  assert.throws(() => fetchRefs(offline.git, 'origin', 'main'), /unable to access/);
  assert.equal(offline.calls.length, 1);
});
