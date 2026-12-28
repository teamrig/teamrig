import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { designSectionsMissing } from './design-sections.ts';

const WHOLE = '### Problem\n\nSlow.\n\n### Tests and proof\n\nA spec per case; the lead runs the live proof.\n\n### Interfaces\n\nThe pane reads it; tr-pane signs.\n';

describe('designSectionsMissing (T7254)', () => {
  it('finds none in a body holding both sections with an answer, at any heading level and case', () => {
    assert.deepEqual(designSectionsMissing(WHOLE), []);
    assert.deepEqual(designSectionsMissing('## tests  AND proof ##\nyes\n# INTERFACES\r\nnone outside the CLI'), []);
  });

  it('names each section with no heading, no text before the next heading, or only an issue form\'s no-answer mark', () => {
    assert.deepEqual(designSectionsMissing(''), ['Tests and proof', 'Interfaces']);
    assert.deepEqual(designSectionsMissing('### Tests and proof\n\n### Interfaces\n\nthe pane'), ['Tests and proof']);
    assert.deepEqual(designSectionsMissing('### Tests and proof\n\nspecs\n\n### Interfaces\n\n_No response_\n'), ['Interfaces']);
    assert.deepEqual(designSectionsMissing('Tests and proof: specs\nInterfaces: none'), ['Tests and proof', 'Interfaces']);
  });

  it('reads no heading inside fenced code', () => {
    assert.deepEqual(designSectionsMissing('### Tests and proof\n\nspecs\n\n```\n### Interfaces\n```\n'), ['Interfaces']);
  });
});
