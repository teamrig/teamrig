import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openPostGate } from '../testing/open-post-gate.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import type { LabelSpec } from './host.ts';
import { labelPost } from './label-post.ts';
import { MANAGED_LABEL_SPECS } from './managed-labels.ts';

const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const SPEC: LabelSpec = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };

/** Why the open gate refuses `spec`, or the empty text when it takes it. */
function reasonOf(spec: LabelSpec): string {
  const gated = labelPost(spec, openPostGate());
  return gated.kind === 'refused' ? gated.reason : '';
}

describe('labelPost', () => {
  it('takes every label teamrig makes, and one with no description, and a host is handed each as it was written', async () => {
    for (const spec of [...MANAGED_LABEL_SPECS, SPEC, { ...SPEC, description: '' }]) {
      const gated = labelPost(spec, openPostGate());
      assert.ok(gated.kind === 'post', spec.name);
      const host = new FakeIssueHost();
      await host.createLabel('acme/web', gated.label);
      assert.deepEqual(host.calls, [{ kind: 'label-create', repo: 'acme/web', label: spec }]);
    }
  });

  it('refuses a name with an unseen character, and shows where it is', () => {
    const reason = reasonOf({ ...SPEC, name: `area:${ZERO_WIDTH_SPACE}cli` });
    assert.match(reason, /^the label "area:.*200b.*cli" holds characters that are not drawn/u);
    assert.ok(!reason.includes(ZERO_WIDTH_SPACE), reason);
  });

  it('refuses a description with an unseen character, naming its label', () => {
    const reason = reasonOf({ ...SPEC, description: `Area:${ZERO_WIDTH_SPACE} the command line` });
    assert.match(reason, /^the description of the label "area:cli" holds characters that are not drawn/u);
  });

  it('holds the name to the rule of label names', () => {
    assert.equal(reasonOf({ ...SPEC, name: ' area:cli' }), 'the label " area:cli" starts or ends with a space');
  });
});
