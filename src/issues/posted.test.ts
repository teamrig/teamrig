import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { privateRefusal, taskIdIn, taskIdRefusal } from './posted.ts';

describe('taskIdIn', () => {
  it('finds a task id alone or after a team, and nothing in a word or a pull request number', () => {
    assert.equal(taskIdIn('Fixed in T12.'), 'T12');
    assert.equal(taskIdIn('see bravo/T7 first'), 'T7');
    assert.equal(taskIdIn('Merged as #624 (plugin 0.353.2); TTL and AT9x stay'), undefined);
  });
});

describe('what a post may not tell', () => {
  /** Built at runtime so no secret-shaped literal sits in the source. */
  const secret = ['tok', '_abcd1234'].join('');
  const scanner = new SecretScanner(['tok_[a-z0-9]{8}']);

  it('takes plain text, links and pull request numbers among it', () => {
    const text = 'Thank you! Merged as #624 (plugin 0.353.2).';
    assert.deepEqual([privateRefusal('--body', text, scanner), taskIdRefusal('--body', text)], [undefined, undefined]);
  });

  it('refuses a secret shape and a task id, naming the shape but never the text', () => {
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
