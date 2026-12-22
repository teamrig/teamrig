import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CallUsage } from '../../../plugin-api/index.ts';
import { CHARS_PER_TOKEN, opencodeUsageMeter, WEIGHTS } from './usage.ts';

const NONE: CallUsage = { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 0, cacheRead: 0, output: 0 };

describe('opencodeUsageMeter', () => {
  it('prices each kind of token with its weights and adds them into one call cost', () => {
    assert.equal(opencodeUsageMeter.weights, WEIGHTS);
    assert.equal(opencodeUsageMeter.charsPerToken, CHARS_PER_TOKEN);
    const call: CallUsage = { input: 1000, cacheWrite5m: 10, cacheWrite1h: 20, cacheWriteUnsplit: 30, cacheRead: 10000, output: 100 };
    assert.equal(opencodeUsageMeter.ofCall(call), 1000 * 1 + 10 * 1.25 + 20 * 2 + 30 * 1.25 + 10000 * 0.1 + 100 * 5);
    assert.equal(opencodeUsageMeter.ofCall(NONE), 0);
  });

  it('reads the context as the tokens sent, cached or not, and leaves the output out', () => {
    const call: CallUsage = { input: 140, cacheWrite5m: 10, cacheWrite1h: 20, cacheWriteUnsplit: 30, cacheRead: 6336, output: 68 };
    assert.equal(opencodeUsageMeter.contextReading(call), 140 + 10 + 20 + 30 + 6336);
    assert.equal(opencodeUsageMeter.contextReading({ ...NONE, output: 700 }), 0);
  });

  it('tells no week reading and no transcript week reading, since OpenCode has no plan window', () => {
    assert.equal(opencodeUsageMeter.weekReading('{}'), undefined);
    assert.equal(opencodeUsageMeter.weekReading('{"rate_limits":{"seven_day":{"used_percentage":50,"resets_at":1}}}'), undefined);
    assert.equal(opencodeUsageMeter.transcriptWeekReading, undefined);
  });
});
