import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { labelRefusal, lengthRefusal, MAX_COMMENT, MAX_LABEL } from './post-refusal.ts';

describe('lengthRefusal', () => {
  it('takes a plain text and the longest one, and refuses an empty text and one too long', () => {
    assert.equal(lengthRefusal('--body', 'Thank you!'), undefined);
    assert.equal(lengthRefusal('--body', 'x'.repeat(MAX_COMMENT)), undefined);
    assert.equal(lengthRefusal('--body', '  \n'), '--body is empty');
    assert.match(lengthRefusal('--body', 'x'.repeat(MAX_COMMENT + 1)) ?? '', /^--body is 65537 characters, over the 65536/u);
  });
});

describe('labelRefusal', () => {
  it('takes a label with spaces, colons, emoji and the longest length', () => {
    for (const name of ['type: bug', 'good first issue', 'p1', '🐛 bug', 'x'.repeat(MAX_LABEL)]) {
      assert.equal(labelRefusal(name), undefined, name);
    }
  });

  it('refuses an empty, padded, too long or control-character name', () => {
    assert.equal(labelRefusal(' '), 'a label name is empty');
    assert.equal(labelRefusal('\tp1'), 'the label "\\tp1" holds a control character');
    assert.equal(labelRefusal(' p1'), 'the label " p1" starts or ends with a space');
    assert.match(labelRefusal('x'.repeat(MAX_LABEL + 1)) ?? '', /is 51 characters, over the 50 a label may hold$/u);
    assert.equal(labelRefusal('p1\n'), 'the label "p1\\n" holds a control character');
  });
});
