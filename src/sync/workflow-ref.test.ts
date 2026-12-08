import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWorkflowRef, WORKFLOW_REF_MAX_LENGTH, workflowRefText } from './workflow-ref.ts';

describe('parseWorkflowRef', () => {
  it('splits a ref into its repository in lowercase and its file as written', () => {
    assert.deepEqual(parseWorkflowRef('Acme/Web/Release-Promote.yml'), { repo: 'acme/web', file: 'Release-Promote.yml' });
    assert.deepEqual(parseWorkflowRef('acme/docs.site/ci.yaml'), { repo: 'acme/docs.site', file: 'ci.yaml' });
  });

  it('reads nothing that is not owner/name/file.yml', () => {
    for (const wrong of ['acme/web', 'acme/web/ci', 'acme/web/ci.json', 'acme/web/dir/ci.yml', 'acme/web/ci.yml/runs', '-acme/web/ci.yml', 'acme/web/c i.yml', 'acme/web/.yml', '']) {
      assert.equal(parseWorkflowRef(wrong), undefined, wrong);
    }
  });

  it('reads the longest ref and writes it back the same', () => {
    const ref = `${'a'.repeat(39)}/${'b'.repeat(100)}/${'c'.repeat(95)}.yml`;
    assert.equal(ref.length, WORKFLOW_REF_MAX_LENGTH - 1);
    const parsed = parseWorkflowRef(ref);
    assert.ok(parsed !== undefined);
    assert.equal(workflowRefText(parsed), ref);
    assert.equal(parseWorkflowRef(`${'a'.repeat(39)}/${'b'.repeat(100)}/${'c'.repeat(96)}.yml`), undefined);
  });
});
