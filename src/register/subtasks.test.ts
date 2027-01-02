import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSubtaskNumber,
  nextSubtaskNumber,
  openSubtasks,
  parseSubtaskChange,
  parseSubtaskRef,
  parseSubtasks,
  subtaskChangeOf,
  subtaskChangeProblem,
  subtaskTitleProblem,
  withSubtaskChange,
  type Subtask,
  type SubtaskStatus,
} from './subtasks.ts';

const AT = '2030-01-07T09:00:00.000Z';
const LATER = '2030-01-07T10:00:00.000Z';

function step(n: number, status: SubtaskStatus = 'open'): Subtask {
  return { n, title: `Step ${n}`, status, at: AT, by: 'alpha' };
}

describe('isSubtaskNumber', () => {
  it('takes a whole number from 1 only', () => {
    assert.deepEqual([1, 7, 0, -1, 1.5, '1', null].map(isSubtaskNumber), [true, true, false, false, false, false, false]);
  });
});

describe('subtaskTitleProblem', () => {
  it('takes one non-blank line and refuses a blank or multi-line title', () => {
    assert.equal(subtaskTitleProblem('Write the specs'), undefined);
    assert.equal(subtaskTitleProblem('  '), 'a subtask title is blank');
    assert.equal(subtaskTitleProblem('one\ntwo'), 'a subtask title is one line');
    assert.equal(subtaskTitleProblem('one\rtwo'), 'a subtask title is one line');
  });
});

describe('parseSubtaskChange', () => {
  it('reads an add with its title, and the other actions without one', () => {
    assert.deepEqual(parseSubtaskChange({ action: 'add', n: 1, title: 'Write it' }), { action: 'add', n: 1, title: 'Write it' });
    for (const action of ['done', 'drop', 'reopen']) {
      assert.deepEqual(parseSubtaskChange({ action, n: 2 }), { action, n: 2 });
    }
  });

  it('refuses an unknown action, a bad number, an add without a good title and a title on any other action', () => {
    assert.equal(parseSubtaskChange({ action: 'close', n: 1 }), 'unknown subtask action "close"');
    assert.equal(parseSubtaskChange({ action: 'done', n: 0 }), 'bad subtask number 0');
    assert.equal(parseSubtaskChange({ action: 'done' }), 'bad subtask number undefined');
    assert.equal(parseSubtaskChange({ action: 'add', n: 1 }), 'a subtask add holds no title');
    assert.equal(parseSubtaskChange({ action: 'add', n: 1, title: ' ' }), 'a subtask title is blank');
    assert.equal(parseSubtaskChange({ action: 'done', n: 1, title: 'x' }), 'only a subtask add holds a title');
  });
});

describe('nextSubtaskNumber', () => {
  it('starts at 1 and goes one past the highest, a dropped one too, so no number is reused', () => {
    assert.equal(nextSubtaskNumber([]), 1);
    assert.equal(nextSubtaskNumber([step(1), step(2, 'dropped')]), 3);
  });
});

describe('subtaskChangeProblem', () => {
  const steps = [step(1), step(2, 'done'), step(3, 'dropped')];

  it('lets an add take only the next number', () => {
    assert.equal(subtaskChangeProblem(steps, { action: 'add', n: 4 }), undefined);
    assert.equal(subtaskChangeProblem(steps, { action: 'add', n: 3 }), 'subtask 3 is not the next number, 4');
  });

  it('moves done and drop from open only, and reopen from done or dropped only', () => {
    const allowed = (action: 'done' | 'drop' | 'reopen'): boolean[] => [1, 2, 3].map((n) => subtaskChangeProblem(steps, { action, n }) === undefined);
    assert.deepEqual(allowed('done'), [true, false, false]);
    assert.deepEqual(allowed('drop'), [true, false, false]);
    assert.deepEqual(allowed('reopen'), [false, true, true]);
    assert.equal(subtaskChangeProblem(steps, { action: 'done', n: 2 }), 'subtask 2 is done');
  });

  it('refuses a step the task does not have', () => {
    assert.equal(subtaskChangeProblem(steps, { action: 'done', n: 9 }), 'there is no subtask 9');
  });
});

describe('withSubtaskChange', () => {
  it('adds the next step open, stamped with when and by whom', () => {
    assert.deepEqual(withSubtaskChange([step(1)], { action: 'add', n: 2, title: 'Two' }, LATER, 'beta'), [step(1), { n: 2, title: 'Two', status: 'open', at: LATER, by: 'beta' }]);
  });

  it('moves one step through done, dropped and open again, leaving the others as they are', () => {
    const done = withSubtaskChange([step(1), step(2)], { action: 'done', n: 2 }, LATER, 'beta');
    assert.deepEqual(done, [step(1), { ...step(2), status: 'done', at: LATER, by: 'beta' }]);
    const reopened = withSubtaskChange(done, { action: 'reopen', n: 2 }, LATER, 'gamma');
    assert.deepEqual(reopened, [step(1), { ...step(2), status: 'open', at: LATER, by: 'gamma' }]);
    assert.deepEqual(withSubtaskChange(reopened, { action: 'drop', n: 1 }, LATER, 'beta')[0], { ...step(1), status: 'dropped', at: LATER, by: 'beta' });
  });

  it('keeps the same list for a change it refuses, or an add without a title', () => {
    const steps = [step(1, 'done')];
    assert.equal(withSubtaskChange(steps, { action: 'done', n: 1 }, LATER, 'beta'), steps);
    assert.equal(withSubtaskChange(steps, { action: 'add', n: 5, title: 'Gap' }, LATER, 'beta'), steps);
    assert.equal(withSubtaskChange(steps, { action: 'add', n: 2 }, LATER, 'beta'), steps);
  });
});

describe('openSubtasks', () => {
  it('keeps the open steps only', () => {
    assert.deepEqual(openSubtasks([step(1), step(2, 'done'), step(3, 'dropped'), step(4)]), [step(1), step(4)]);
  });
});

describe('parseSubtasks', () => {
  it('reads a list of steps as written', () => {
    assert.deepEqual(parseSubtasks([step(1), step(2, 'done')]), [step(1), step(2, 'done')]);
    assert.deepEqual(parseSubtasks([]), []);
  });

  it('refuses no list, and a step with a bad field', () => {
    assert.equal(parseSubtasks({}), 'subtasks is not a list');
    assert.match(String(parseSubtasks([{ ...step(1), status: 'closed' }])), /^bad subtask /);
    assert.match(String(parseSubtasks([{ ...step(1), n: 0 }])), /^bad subtask /);
    assert.match(String(parseSubtasks(['x'])), /^bad subtask "x"/);
  });
});

describe('subtaskChangeOf', () => {
  it('numbers an add after the highest step, a dropped one too, and passes a move through', () => {
    assert.deepEqual(subtaskChangeOf([], { action: 'add', title: 'First' }), { action: 'add', n: 1, title: 'First' });
    assert.deepEqual(subtaskChangeOf([step(1), step(2, 'dropped')], { action: 'add', title: 'Third' }), { action: 'add', n: 3, title: 'Third' });
    assert.deepEqual(subtaskChangeOf([step(1)], { action: 'done', n: 1 }), { action: 'done', n: 1 });
  });
});

describe('parseSubtaskRef', () => {
  it('reads a task id, a dot and a step number', () => {
    assert.deepEqual(parseSubtaskRef('T5.2'), { id: 'T5', n: 2 });
    assert.deepEqual(parseSubtaskRef('T120.14'), { id: 'T120', n: 14 });
  });

  it('names nothing for a bare task, a zero or padded number, a lower-case id or anything around it', () => {
    assert.deepEqual(['T5', 'T5.0', 'T5.02', 'T0.1', 't5.2', 'T5.2 ', ' T5.2', 'T5.2.1', 'web/T5.2'].map(parseSubtaskRef), Array(9).fill(undefined));
  });
});
