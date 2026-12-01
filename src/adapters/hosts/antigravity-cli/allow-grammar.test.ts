import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { antigravityAllowGrammar } from './allow-grammar.ts';

/** A value a rule can hold; no output may carry it. Joined, so no source line holds a URL the secret redactor catches. */
const HELD_VALUE = ['postgres://user:', 'hunter22', '@db.example.net'].join('');
const { normal, wide, covering, toolClass } = antigravityAllowGrammar;

describe('antigravityAllowGrammar.wide', () => {
  it('holds for command(*), which approves every command, and a rule of no known shape', () => {
    for (const rule of ['command(*)', 'command', 'Bash(git status)', '(nothing)', 'command(git']) {
      assert.equal(wide(rule), true, rule);
    }
  });

  it('does not hold for an exact command or file, a trailing * included: agy matches it as written', () => {
    for (const rule of ['command(git status)', 'command(git *)', 'read_file(notes.md)', `command(psql ${HELD_VALUE})`]) {
      assert.equal(wide(rule), false, rule);
    }
  });
});

describe('antigravityAllowGrammar.normal and covering', () => {
  it('reads every rule as itself, and covers none with a wider one', () => {
    for (const rule of ['command(git *)', 'command(git status)', 'command(*)', '(nothing)']) {
      assert.equal(normal(rule), rule);
      assert.deepEqual(covering(rule), [], rule);
    }
  });
});

describe('antigravityAllowGrammar.toolClass', () => {
  it('names command and read_file, other or unreadable else, and never the target', () => {
    assert.equal(toolClass('command(*)'), 'command');
    assert.equal(toolClass(`command(psql ${HELD_VALUE})`), 'command');
    assert.equal(toolClass('read_file(notes.md)'), 'read_file');
    assert.equal(toolClass('hunter22(x)'), 'other');
    assert.equal(toolClass('Bash(git log)'), 'unreadable');
  });
});

describe('antigravityAllowGrammar.normal', () => {
  it('reads two spellings of a rule apart: no prefix or other tool reads as a listed rule', () => {
    for (const rule of ['command(git)', 'command(git log)', 'command(*)', 'read_file(git status)', 'command(git:*)']) {
      assert.notEqual(normal(rule), normal('command(git status)'), rule);
      assert.notEqual(normal(rule), normal('command(git *)'), rule);
    }
  });
});
