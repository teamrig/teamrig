import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asksNothing } from './asks-nothing.ts';

describe('asksNothing (T2538, T2217 F4)', () => {
  it('holds for a report that says "No reply needed" and asks for nothing', () => {
    assert.equal(asksNothing('T5 merged as 1a2b3c4; proof at 10:00 IST. No reply needed.'), true);
    assert.equal(asksNothing('T6258 (p1 bug, mine) holds the fix; my pick is (b). no reply needed'), true);
  });

  it('fails for a line without "No reply needed": the sender may want an answer', () => {
    assert.equal(asksNothing('T5 merged as 1a2b3c4.'), false);
    assert.equal(asksNothing('T5 merged. Reply needed: ship it today?'), false);
  });

  it('fails for a line that asks for something beside "No reply needed"', () => {
    for (const text of [
      'T5 is ready. Ask: approve head 1a2b3c4. No reply needed.',
      'T5 waits on your review. No reply needed.',
      'Please rebase T5 on main. No reply needed.',
      'Can you take T5 after lunch? No reply needed.',
      'You should drop T5. No reply needed.',
      'T5 waits; Decision needed: which route. No reply needed.',
    ]) {
      assert.equal(asksNothing(text), false, text);
    }
  });

  it('fails for a line holding an order to the receiver, at its start, after a sentence mark or as a numbered item', () => {
    for (const text of [
      'Start T2538 now; its proof day follows. No reply needed.',
      'T2537 decision: done-as-shipped. Start T2538 now. No reply needed.',
      'T6229 done: (1) nothing ships before 12-07, (2) merge T6207 first. No reply needed.',
      'Lead OK; re-run the gate on head 1a2b. No reply needed.',
    ]) {
      assert.equal(asksNothing(text), false, text);
    }
  });

  it('holds when an order verb sits inside a sentence, not opening it', () => {
    assert.equal(asksNothing('T5 merged after the gate run passed; the check took 4 min. No reply needed.'), true);
  });
});
