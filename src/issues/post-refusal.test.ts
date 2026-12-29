import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { labelRefusal, lengthRefusal, MAX_COMMENT, MAX_LABEL, privateRefusal, taskIdRefusal } from './post-refusal.ts';

describe('the refusals of a post', () => {
  /** Built at runtime so no secret-shaped literal sits in the source. */
  const secret = ['tok', '_abcd1234'].join('');
  const scanner = new SecretScanner(['tok_[a-z0-9]{8}']);

  it('takes plain text, links and pull request numbers among it', () => {
    const text = 'Thank you! Merged as #624 (plugin 0.353.2).';
    assert.deepEqual([lengthRefusal('--body', text), privateRefusal('--body', text, scanner), taskIdRefusal('--body', text)], [undefined, undefined, undefined]);
  });

  it('refuses an empty text, one too long, a secret shape and a task id, naming the shape but never the text', () => {
    assert.equal(lengthRefusal('--body', '  \n'), '--body is empty');
    assert.match(lengthRefusal('--body', 'x'.repeat(MAX_COMMENT + 1)) ?? '', /^--body is 65537 characters, over the 65536/u);
    const refused = privateRefusal('--body', `key ${secret}`, scanner) ?? '';
    assert.match(refused, /^--body looks like it holds a secret/u);
    assert.ok(!refused.includes(secret));
    assert.match(taskIdRefusal('--body', 'Done in T12.') ?? '', /^--body names the task id T12/u);
  });

  it('takes a text naming a whole private block, and still refuses an address beside it', () => {
    const text = 'The rule for 10.0.0.0/8 is missing.';
    assert.equal(privateRefusal('--body', text, scanner), undefined);
    assert.match(privateRefusal('--body', `${text} Seen on ${['10', '1', '2', '3'].join('.')}.`, scanner) ?? '', /holds private data \(IPv4 address/u);
  });

  it('refuses private data, naming its shape but never the text', () => {
    /** Built at runtime so no private-shaped literal sits in the source. */
    const home = ['/', 'home/dana/notes'].join('');
    const mail = ['dana', '@', 'acme.io'].join('');
    assert.equal(privateRefusal('--body', `see ${home}`, scanner), '--body holds private data (absolute path inside a user home folder): take it out, as a post may be read by anyone');
    const refused = privateRefusal('--comment', `write to ${mail}`, scanner) ?? '';
    assert.equal(refused, '--comment holds private data (e-mail address): take it out, as a post may be read by anyone');
    assert.ok(!refused.includes(mail));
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
