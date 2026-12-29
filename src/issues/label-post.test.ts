import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openPostGate } from '../testing/open-post-gate.ts';
import { labelPostRefusal } from './label-post.ts';
import { MANAGED_LABEL_SPECS } from './managed-labels.ts';

const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const SPEC = { name: 'area:cli', color: '1d76db', description: 'Area: the command line' };

describe('labelPostRefusal', () => {
  it('takes every label teamrig makes, and one with no description', () => {
    for (const spec of [...MANAGED_LABEL_SPECS, SPEC, { ...SPEC, description: '' }]) {
      assert.equal(labelPostRefusal(spec, openPostGate()), undefined, spec.name);
    }
  });

  it('refuses a name with an unseen character, and shows where it is', () => {
    const reason = labelPostRefusal({ ...SPEC, name: `area:${ZERO_WIDTH_SPACE}cli` }, openPostGate()) ?? '';
    assert.match(reason, /^the label "area:.*200b.*cli" holds characters that are not drawn/u);
    assert.ok(!reason.includes(ZERO_WIDTH_SPACE), reason);
  });

  it('refuses a description with an unseen character, naming its label', () => {
    const reason = labelPostRefusal({ ...SPEC, description: `Area:${ZERO_WIDTH_SPACE} the command line` }, openPostGate()) ?? '';
    assert.match(reason, /^the description of the label "area:cli" holds characters that are not drawn/u);
  });

  it('holds the name to the rule of label names', () => {
    assert.equal(labelPostRefusal({ ...SPEC, name: ' area:cli' }, openPostGate()), 'the label " area:cli" starts or ends with a space');
  });
});
