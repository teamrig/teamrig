import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeTimers } from './timers.ts';

describe('nodeTimers (T8438)', () => {
  it('calls once after the time, and never once called off', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const ran: string[] = [];
    nodeTimers.after(50, () => ran.push('kept'));
    const callOff = nodeTimers.after(50, () => ran.push('called off'));
    t.mock.timers.tick(49);
    assert.deepEqual(ran, []);
    callOff();
    t.mock.timers.tick(1);
    t.mock.timers.tick(100);
    assert.deepEqual(ran, ['kept']);
  });
});
