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

  it('fails for the asks the T2538 proof day sent unwoken: an audit after a task label, a verdict, a wait on it (T6499)', () => {
    for (const text of [
      "T6445 (p1, due 11:15 IST): re-audit teamrig T6403 placeholder publish file, new sha256 e41b0263; the owner's run waits on it. No reply needed.",
      'T6403 placeholder publish file: PASS, pinned sha256 e41b0263. The owner can run it. No reply needed.',
      'T5 verdict FAIL, 3 faults in verdict.md. No reply needed.',
      'T5 (p2): tell the delivery owner the gate moved. No reply needed.',
      "The owner's run waits on it. No reply needed.",
    ]) {
      assert.equal(asksNothing(text), false, text);
    }
  });

  it('holds for a status report with no verdict in capitals, as the proof day\'s third unwoken line', () => {
    assert.equal(asksNothing('T6482: Fri 12:00 IST holds; fixing the three findings now. Fixed files to security tonight. No reply needed.'), true);
    assert.equal(asksNothing('T5 tests pass on head 1a2b. No reply needed.'), true);
  });

  it('holds when an order verb sits inside a sentence, not opening it', () => {
    assert.equal(asksNothing('T5 merged after the gate run passed; the check took 4 min. No reply needed.'), true);
  });
});
