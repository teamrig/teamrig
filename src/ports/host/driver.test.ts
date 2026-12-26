import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_KINDS, askTakes, type AskAnswer, type AskKind } from './driver.ts';

const ANSWERS: readonly AskAnswer[] = [{ kind: 'allow' }, { kind: 'deny', reason: 'not now' }, { kind: 'text', text: 'the second one' }, { kind: 'retry' }, { kind: 'stop' }];

/** The kinds of answer an ask of `kind` takes, out of every one there is. */
const taken = (kind: AskKind): readonly string[] => ANSWERS.filter((answer) => askTakes(kind, answer)).map((answer) => answer.kind);

describe('askTakes (T7984)', () => {
  it('lets a permission and a plan be allowed or denied, and nothing else', () => {
    assert.deepEqual(taken('permission'), ['allow', 'deny']);
    assert.deepEqual(taken('plan'), ['allow', 'deny']);
  });

  it('lets a question be answered in words or turned down, never allowed', () => {
    assert.deepEqual(taken('question'), ['deny', 'text']);
  });

  it('takes no answer to a sign-in, which the person does in the host itself', () => {
    assert.deepEqual(taken('sign-in'), []);
  });

  it('lets an error be retried or stopped', () => {
    assert.deepEqual(taken('error'), ['retry', 'stop']);
  });

  it('judges a denial the same with and without a reason', () => {
    for (const kind of ASK_KINDS) {
      assert.equal(askTakes(kind, { kind: 'deny', reason: undefined }), askTakes(kind, { kind: 'deny', reason: 'no' }), kind);
    }
  });
});
