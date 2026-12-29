import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ghOutputFormOf } from './gh-output-form.ts';

function formOf(line: string): string {
  return ghOutputFormOf(line.split(' '));
}

describe('ghOutputFormOf', () => {
  it('is raw for a diff and for the log of a run', () => {
    for (const line of ['pr diff', 'pr diff 5 -R acme/web', 'pr diff 5 --patch', 'run view 5 --log', 'run view -R acme/web --log-failed 5', 'run view --job 7 --log -- 5']) {
      assert.equal(formOf(line), 'raw', line);
    }
  });

  it('is json where the call asks for JSON', () => {
    for (const line of ['run view 5 --json jobs', 'pr view 5 --json title', 'api repos/acme/web/pulls/5']) {
      assert.equal(formOf(line), 'json', line);
    }
  });

  it('is text for every other call, one it is unsure of too', () => {
    for (const line of [
      '',
      'pr view 5',
      'pr view 5 -- pr diff',
      'pr -R acme/web diff 5',
      'issue view 5',
      'run view 5',
      'run view 5 -- --log',
      'run view 5 --log=false',
      'run list --log',
      'diff pr',
      'api repos/acme/web/pulls/5 -H Accept:application/vnd.github.diff',
    ]) {
      assert.equal(formOf(line), 'text', line);
    }
  });
});
