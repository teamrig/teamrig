import { afterEach } from 'node:test';
import { setImmediate } from 'node:timers/promises';

// Loaded by the local gate's `--import` in each spec run. Node writes a test's result only when the event loop turns,
// so a file of synchronous tests would print nothing until its end, and the gate's silence limit would bound the whole
// file rather than one test (T8296). One turn after each test lets its result out.

// Taken as the file loads: a spec's mocked timers can still be on when this hook runs, and would never fire.
const nextTurn = setImmediate;

afterEach(async () => {
  await nextTurn();
});
