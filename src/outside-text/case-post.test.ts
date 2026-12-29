import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { casePost } from './case-post.ts';
import { postLine } from './post-text.ts';

describe('casePost', () => {
  it('hands on a text the gate passes, as a port takes it', async () => {
    assert.equal(postLine(await casePost('I can reproduce it.')), 'I can reproduce it.');
  });

  it('throws why the gate refuses a text', async () => {
    await assert.rejects(casePost('Done in T12.'), /^Error: the text of the case names the task id T12/u);
    await assert.rejects(casePost(' '), /^Error: the text of the case is empty$/u);
  });
});
