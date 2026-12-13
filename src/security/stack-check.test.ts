import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NewerDataError } from '../core/jsonl.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { isStackCheckDue, lastRun, nextDueDay, StackCheckLog, STACK_CHECK_FORMAT, type StackCheckRun } from './stack-check.ts';

const PATH = '/kit/teams/app/state/stack-checks.jsonl';
const AT = Date.parse('2030-01-08T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function run(overrides: Partial<StackCheckRun> = {}): StackCheckRun {
  return { by: 'guard', at: AT, findings: ['T12'], ...overrides };
}

describe('StackCheckLog', () => {
  it('appends whole lines and reads them back, skipping damaged ones', async () => {
    const files = new MemoryFiles({ [PATH]: '{"v":1,"by":"guard"}' });
    const log = new StackCheckLog(files, PATH);
    await log.append(run());
    await log.append(run({ at: AT + DAY, findings: [], note: 'nothing new' }));
    assert.deepEqual(await log.read(), { runs: [run(), run({ at: AT + DAY, findings: [], note: 'nothing new' })], skipped: 1 });
    assert.match((await files.read(PATH)) ?? '', /\n\{"v":1,"by":"guard","at":"2030-01-08T10:00:00\.000Z","findings":\["T12"\]\}\n/);
  });

  it('skips a run whose findings are not task ids', async () => {
    const line = JSON.stringify({ v: STACK_CHECK_FORMAT, by: 'guard', at: '2030-01-08T10:00:00Z', findings: ['upgrade node'] });
    assert.deepEqual(await new StackCheckLog(new MemoryFiles({ [PATH]: `${line}\n` }), PATH).read(), { runs: [], skipped: 1 });
  });

  it('starts a missing log, and refuses to write beside a newer teamrig', async () => {
    const empty = new StackCheckLog(new MemoryFiles(), PATH);
    assert.deepEqual(await empty.read(), { runs: [], skipped: 0 });
    const newer = new StackCheckLog(new MemoryFiles({ [PATH]: `{"v":${STACK_CHECK_FORMAT + 1},"by":"guard"}\n` }), PATH);
    assert.deepEqual(await newer.read(), { runs: [], skipped: 1 });
    await assert.rejects(newer.append(run()), NewerDataError);
  });
});

describe('the stack check due day', () => {
  it('is today when none ran, everyDays after the newest run, and never while everyDays is 0', () => {
    const now = new Date(AT);
    assert.equal(nextDueDay(undefined, 30, now), '2030-01-08');
    assert.equal(isStackCheckDue(undefined, 30, now), true);
    const last = lastRun([run({ at: AT - 40 * DAY }), run({ at: AT - 29 * DAY }), run({ at: AT - 35 * DAY })]);
    assert.equal(nextDueDay(last, 30, now), '2030-01-09');
    assert.equal(isStackCheckDue(last, 30, now), false);
    assert.equal(isStackCheckDue(last, 30, new Date(AT + DAY)), true);
    assert.equal(nextDueDay(undefined, 0, now), undefined);
    assert.equal(isStackCheckDue(undefined, 0, now), false);
  });
});
