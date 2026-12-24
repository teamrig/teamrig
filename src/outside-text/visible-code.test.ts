import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { linesOf, withoutCodeBlocks } from './visible-code.ts';

const NOTE = '<!-- note -->';

function isSetAside(lines: readonly string[]): boolean {
  return !withoutCodeBlocks(lines.join('\n')).includes(NOTE);
}

describe('linesOf', () => {
  it('ends a line at each kind of line break', () => {
    assert.deepEqual(linesOf('a\r\nb\nc\rd'), ['a', 'b', 'c', 'd']);
  });
});

describe('withoutCodeBlocks: what is set aside', () => {
  it('sets a backtick and a tilde block aside, with or without a language', () => {
    assert.ok(isSetAside(['```', NOTE, '```']));
    assert.ok(isSetAside(['~~~html', NOTE, '~~~']));
  });

  it('keeps the text around a block, line for line', () => {
    assert.equal(withoutCodeBlocks('before\n```\nx\n```\nafter'), 'before\ncode\ncode\ncode\nafter');
  });

  it('runs a block with no closing fence to the end, as Markdown draws it', () => {
    assert.ok(isSetAside(['```', 'x', NOTE]));
  });

  it('closes a block only at a fence of the same mark, at least as long', () => {
    assert.ok(isSetAside(['````', '```', NOTE, '````']));
    assert.ok(isSetAside(['```', '~~~', NOTE, '```']));
  });

  it('sets a block aside after an HTML block a blank line ended', () => {
    assert.ok(isSetAside(['<div>', 'x', '', '```', NOTE, '```']));
  });

  it('sets a block aside after a comment that closed', () => {
    assert.ok(isSetAside(['<!-- a', 'b -->', '```', NOTE, '```']));
  });
});

describe('withoutCodeBlocks: what is kept', () => {
  it('keeps text after a block closed', () => {
    assert.ok(!isSetAside(['```', 'x', '```', NOTE]));
  });

  it('keeps an indented fence: the list item it stands in may have ended', () => {
    assert.ok(!isSetAside(['- a', '  ```', NOTE, '```']));
  });

  it('keeps a fence inside an HTML block, where it is plain text', () => {
    assert.ok(!isSetAside(['<div>', '```', NOTE, '```', '</div>']));
  });

  it('keeps a fence after a block no blank line ends', () => {
    for (const open of ['<pre>', '<script>', '<?x', '<!DOCTYPE x', '<![CDATA[']) {
      assert.ok(!isSetAside([open, '', '```', NOTE, '```']), open);
    }
  });

  it('keeps a fence inside an open comment', () => {
    assert.ok(!isSetAside(['<!-- a', '```', 'b -->', NOTE, '```']));
  });

  it('keeps inline code and a line of backticks that holds another backtick', () => {
    assert.ok(!isSetAside([`\`${NOTE}\``]));
    assert.ok(!isSetAside(['``` a ` b', NOTE]));
  });
});
