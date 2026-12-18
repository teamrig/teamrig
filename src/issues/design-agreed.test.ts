import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { designAgreedCheck, designSectionsMissing } from './design-agreed.ts';
import type { IssueTarget } from './host.ts';

const TARGET: IssueTarget = { repo: 'acme/web', number: 7 };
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

describe('designAgreedCheck (T7254)', () => {
  it('lets a removal of another label go without reading the issue', async () => {
    const host = new FakeIssueHost().readsThread({ kind: 'failed', reason: 'no read expected' });
    assert.deepEqual(await designAgreedCheck(host, TARGET, ['p1']), { kind: 'go' });
  });

  it('lets the design label come off an issue whose body holds both sections', async () => {
    const host = new FakeIssueHost().holdsThread(7, { labels: ['design'], body: WHOLE });
    assert.deepEqual(await designAgreedCheck(host, TARGET, ['Design']), { kind: 'go' });
  });

  it('lets the removal go on an item that does not carry the design label', async () => {
    const host = new FakeIssueHost().holdsThread(7, { labels: ['p1'], body: '' });
    assert.deepEqual(await designAgreedCheck(host, TARGET, ['design']), { kind: 'go' });
  });

  it('refuses taking the design label off a body lacking a section, naming it', async () => {
    const host = new FakeIssueHost().holdsThread(7, { labels: ['design'], body: '### Tests and proof\n\nspecs\n' });
    const check = await designAgreedCheck(host, TARGET, ['design']);
    assert.equal(check.kind, 'refused');
    assert.match(check.kind === 'refused' ? check.line : '', /^REFUSED acme\/web#7: a design is agreed only once .* it lacks "Interfaces": .*; nothing was changed$/u);
  });

  it('fails when the issue cannot be read, or is missing', async () => {
    const failing = new FakeIssueHost().readsThread({ kind: 'failed', reason: 'the host is down' });
    assert.deepEqual(await designAgreedCheck(failing, TARGET, ['design']), { kind: 'failed', reason: 'the host is down' });
    const missing = new FakeIssueHost().readsThread({ kind: 'missing' });
    assert.deepEqual(await designAgreedCheck(missing, TARGET, ['design']), { kind: 'failed', reason: 'no such issue or pull request' });
  });
});
