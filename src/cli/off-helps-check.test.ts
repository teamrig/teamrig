import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testConfig } from '../testing/config.ts';
import { hintContext } from '../testing/hint-context.ts';
import type { FeatureHint } from '../register/feature-hint.ts';
import { offHelpsWarnings } from './off-helps-check.ts';

describe('offHelpsWarnings: a hint that is off, and the dismiss key (T4584)', () => {
  it('drops a dismissed key and keeps the others', () => {
    const hint = (key: string): FeatureHint => ({ key, isOff: () => true, wouldHelp: () => `${key} helps`, turnOn: () => `turn ${key} on` });
    const context = hintContext({ config: testConfig({ featureHints: { dismiss: ['a.one'] } }) });
    assert.deepEqual(
      offHelpsWarnings(context, [hint('a.one'), hint('b.two')]).map((warning) => warning.key),
      ['off-helps b.two'],
    );
  });

  it('asks no probe of a feature already on', () => {
    const probed: string[] = [];
    const on: FeatureHint = { key: 'c.three', isOff: () => false, wouldHelp: () => { probed.push('c.three'); return 'helps'; }, turnOn: () => 'on' };
    assert.deepEqual([offHelpsWarnings(hintContext(), [on]), probed], [[], []]);
  });
});
