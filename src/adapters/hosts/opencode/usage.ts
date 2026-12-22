import type { CallUsage, RateLimits, TokenWeights, UsageMeter } from '../../../plugin-api/index.ts';

/**
 * What an OpenCode call costs against a plain input token: an estimated weight set until OpenCode steps fit it,
 * because OpenCode has no plan limit or quota reading of its own. The cache-write split follows Claude Code's
 * 5-minute and 1-hour prices, and OpenCode reports one cache-write count that counts as a 5-minute write.
 */
export const WEIGHTS: TokenWeights = {
  input: 1,
  cacheWrite5m: 1.25,
  cacheWrite1h: 2,
  cacheWriteUnsplit: 1.25,
  cacheRead: 0.1,
  output: 5,
};

/** About how many characters of tool output OpenCode's models read as one token: a general rule of thumb. */
export const CHARS_PER_TOKEN = 4;

function ofCall(usage: CallUsage): number {
  return (
    usage.input * WEIGHTS.input +
    usage.cacheWrite5m * WEIGHTS.cacheWrite5m +
    usage.cacheWrite1h * WEIGHTS.cacheWrite1h +
    usage.cacheWriteUnsplit * WEIGHTS.cacheWriteUnsplit +
    usage.cacheRead * WEIGHTS.cacheRead +
    usage.output * WEIGHTS.output
  );
}

/** Everything the model was sent for the call, cached or not; the output is what it wrote back. */
function contextReading(usage: CallUsage): number {
  return usage.input + usage.cacheWrite5m + usage.cacheWrite1h + usage.cacheWriteUnsplit + usage.cacheRead;
}

/**
 * OpenCode has no status-line command and its `opencode stats` reports no plan window, so a status input never tells
 * a week reading. The core then shows its generic no-reading notice and no pace line.
 */
function weekReading(): RateLimits | undefined {
  return undefined;
}

/** OpenCode's usage meter. Its sessions tell no plan reading in a transcript tail either, so the tail method is left out. */
export const opencodeUsageMeter: UsageMeter = { weights: WEIGHTS, charsPerToken: CHARS_PER_TOKEN, ofCall, contextReading, weekReading };
