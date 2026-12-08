import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recordProseWords } from './record-commands.ts';
import type { ShellWord } from './tokenizer.ts';

function words(...texts: readonly string[]): ShellWord[] {
  return texts.map((text) => ({ text, dynamic: false }));
}

function proseTexts(args: readonly ShellWord[]): readonly string[] | undefined {
  const prose = recordProseWords(args);
  return prose === undefined ? undefined : args.filter((word) => prose.has(word)).map((word) => word.text);
}

describe('recordProseWords', () => {
  it("names each prose flag's value of a record command", () => {
    assert.deepEqual(proseTexts(words('set', 'T1', '--status', 'done', '--note', 'a', '--proof', 'b')), ['a', 'b']);
    assert.deepEqual(proseTexts(words('inbox', 'add', '--to', 'lead', '--text', 'hi')), ['hi']);
    assert.deepEqual(proseTexts(words('approve', 'T1', '--note', 'ok')), ['ok']);
  });

  it('keeps a prose flag given as the value of another prose flag a value, not a flag', () => {
    assert.deepEqual(proseTexts(words('add', '--title', '--note', 'x')), ['--note']);
  });

  it('is undefined for a command that is no record command', () => {
    assert.equal(recordProseWords(words('queue', '--what', 'x', '--', 'npm', 'test')), undefined);
    assert.equal(recordProseWords(words('inbox', 'read')), undefined);
    assert.equal(recordProseWords([]), undefined);
  });
});
