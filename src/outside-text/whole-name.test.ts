import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { namesOneOf } from './whole-name.ts';

describe('namesOneOf', () => {
  it('finds a name of any case where it stands whole, at either end of the text too', () => {
    for (const text of ['evil/tool', 'see Evil/Tool.', 'github.com/evil/tool/issues', '(evil/tool)', 'evil/tools, then evil/tool']) {
      assert.equal(namesOneOf(text, ['other', 'evil/tool']), true, text);
    }
  });

  it('finds no name that goes on, and never an empty one', () => {
    for (const text of ['evil/tools', 'evil/tool-kit', 'evil/tool_2', 'medevil/tool', '']) {
      assert.equal(namesOneOf(text, ['evil/tool', '']), false, text);
    }
  });
});
