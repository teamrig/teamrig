import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stepOutputOf } from './step-output.ts';

describe('stepOutputOf', () => {
  let dir = '';

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'teamrig-step-output-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('hands a step with no log this process’s own output', () => {
    assert.equal(stepOutputOf('win32', undefined).stdio, 'inherit');
    assert.equal(stepOutputOf('linux', undefined).stdio, 'inherit');
  });

  it('pipes a logged step’s output on Windows, never an append-only handle git’s sh cannot write to (T6688)', () => {
    assert.deepEqual(stepOutputOf('win32', join(dir, 'win.log')).stdio, ['ignore', 'pipe', 'pipe']);
  });

  it('hands a logged step on POSIX an append handle on the log, closed here once the child has it', () => {
    const output = stepOutputOf('linux', join(dir, 'posix.log'));
    const [input, out, err] = Array.isArray(output.stdio) ? output.stdio : [];
    assert.equal(input, 'ignore');
    assert.equal(typeof out, 'number');
    assert.equal(err, out);
    output.spawned();
  });
});
