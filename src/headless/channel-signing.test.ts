import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isOrderAnswerMac, isOrderMac, isRunnerProof, orderAnswerMac, orderMac, runnerProof } from './channel-signing.ts';

const KEY = 'k'.repeat(43);
const OTHER_KEY = 'o'.repeat(43);
const NONCE = 'n'.repeat(43);
const OTHER_NONCE = 'm'.repeat(43);
const BODY = '{"order":"stop","id":"dev"}';

describe('the signatures on a headless order', () => {
  it('take the proof of the key only under the nonce it was asked with', () => {
    const proof = runnerProof(KEY, NONCE);
    assert.equal(isRunnerProof(KEY, NONCE, proof), true);
    assert.equal(isRunnerProof(OTHER_KEY, NONCE, proof), false);
    assert.equal(isRunnerProof(KEY, OTHER_NONCE, proof), false);
    assert.equal(isRunnerProof(KEY, NONCE, ''), false);
  });

  it('take an order as text or bytes, and refuse another key, another nonce or a changed body', () => {
    const mac = orderMac(KEY, NONCE, BODY);
    assert.equal(isOrderMac(KEY, NONCE, Buffer.from(BODY, 'utf8'), mac), true);
    assert.equal(isOrderMac(OTHER_KEY, NONCE, BODY, mac), false);
    assert.equal(isOrderMac(KEY, OTHER_NONCE, BODY, mac), false);
    assert.equal(isOrderMac(KEY, NONCE, BODY.replace('dev', 'ops'), mac), false);
  });

  it('take an answer only for the order it answers', () => {
    const mac = orderAnswerMac(KEY, NONCE, BODY);
    assert.equal(isOrderAnswerMac(KEY, NONCE, BODY, mac), true);
    assert.equal(isOrderAnswerMac(KEY, OTHER_NONCE, BODY, mac), false);
    assert.equal(isOrderAnswerMac(KEY, NONCE, `${BODY} `, mac), false);
  });

  it('never let one of the three stand in for another over the same bytes', () => {
    const macs = [runnerProof(KEY, NONCE), orderMac(KEY, NONCE, ''), orderAnswerMac(KEY, NONCE, '')];
    assert.equal(new Set(macs).size, macs.length);
  });
});
