import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mergeViewOf } from '../../src/delivery/queue-view.ts';
import type { CheckOutcome } from './github.ts';
import { NO_STEP_STATUS, checkStatusOf, stepStatus, stepStatusOf, writeStatusFile } from './step-status.ts';

const NOW = Date.parse('2030-01-08T09:59:00Z');
const outcome = (name: string, state: CheckOutcome['state']): CheckOutcome => ({ name, state, detail: '', reruns: [] });

test("names each check outcome in GitHub's words", () => {
  const states: readonly CheckOutcome['state'][] = ['passed', 'failed', 'flaky', 'unstarted', 'pending', 'missing'];
  assert.deepEqual(
    states.map((state) => {
      const { status, conclusion } = checkStatusOf(outcome('test', state));
      return [state, status, conclusion];
    }),
    [
      ['passed', 'completed', 'success'],
      ['failed', 'completed', 'failure'],
      ['flaky', 'completed', 'failure'],
      ['unstarted', 'completed', 'cancelled'],
      ['pending', 'in_progress', null],
      ['missing', 'queued', null],
    ],
  );
});

test('writes the whole merge block at each change, which teamrig queue --json reads back as it was written', () => {
  const written: string[] = [];
  const status = stepStatus('org/app', 'abc123', () => NOW, (text) => written.push(text));
  status.pull({ number: 12, url: 'https://example.test/pull/12' });
  status.checks([outcome('gates', 'passed'), outcome('test', 'pending')], 'waiting');
  const last: unknown = JSON.parse(written.at(-1) ?? '');
  assert.equal(written.length, 2);
  assert.deepEqual(mergeViewOf(last), {
    pr: 12,
    url: 'https://example.test/pull/12',
    repo: 'org/app',
    head: 'abc123',
    checkedAt: '2030-01-08T09:59:00.000Z',
    checks: [
      { name: 'gates', status: 'completed', conclusion: 'success', startedAt: null, completedAt: null, url: null },
      { name: 'test', status: 'in_progress', conclusion: null, startedAt: null, completedAt: null, url: null },
    ],
    verdict: 'waiting',
  });
});

test('writes nothing outside a queued step, and a write that fails never stops the merge', () => {
  const written: string[] = [];
  assert.equal(stepStatusOf({}, (_path, text) => written.push(text))('org/app', 'abc123'), NO_STEP_STATUS);
  const failing = stepStatusOf({ TEAMRIG_STEP_STATUS: 'status/m1.json' }, () => {
    throw new Error('EPERM');
  })('org/app', 'abc123');
  assert.doesNotThrow(() => failing.pull({ number: 1, url: 'https://example.test/pull/1' }));
  stepStatusOf({ TEAMRIG_STEP_STATUS: 'status/m1.json' }, (path, text) => written.push(`${path} ${text.trim()}`))('org/app', 'abc123').pull({ number: 1, url: 'u' });
  assert.deepEqual(written, ['status/m1.json {"merge":{"pr":1,"url":"u","repo":"org/app","head":"abc123","checkedAt":null,"checks":[],"verdict":null}}']);
});

test('writes the status file whole, making its folder, and leaves no file beside it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'step-status-'));
  try {
    const path = join(dir, 'status', 'm1.json');
    writeStatusFile(path, 'one\n');
    writeStatusFile(path, 'two\n');
    assert.equal(readFileSync(path, 'utf8'), 'two\n');
    assert.deepEqual(readdirSync(join(dir, 'status')), ['m1.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
