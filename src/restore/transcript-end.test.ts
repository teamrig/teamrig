import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_MINUTE } from '../core/time.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { shippedTranscripts } from '../testing/shipped-transcripts.ts';
import { replyLine, systemLine } from '../testing/transcript-lines.ts';
import { HOOKLESS_TAIL_BYTES } from './hookless.ts';
import { replyAtEnd } from './transcript-end.ts';

const PATH = '/transcripts/tab.jsonl';
const NOW = Date.parse('2026-12-22T08:00:00.000Z');
const reader = shippedTranscripts();

function iso(at: number): string {
  return new Date(at).toISOString();
}

/** Lines of system notes, together past `bytes`, dated `at`. */
function filler(bytes: number, at: number): string {
  const line = `${systemLine(iso(at))}\n`;
  return line.repeat(Math.ceil(bytes / line.length));
}

describe('replyAtEnd', () => {
  it('answers undefined for a transcript that is not there', async () => {
    assert.equal(await replyAtEnd(new MemoryTranscripts(), reader, PATH), undefined);
  });

  it("reads the last reply of a transcript shorter than the tail, from its first line", async () => {
    const text = `${replyLine({ at: iso(NOW - 2 * MS_PER_MINUTE), usage: { output: 1 } })}\n${systemLine(iso(NOW))}\n`;
    assert.equal(await replyAtEnd(new MemoryTranscripts({ [PATH]: text }), reader, PATH), NOW - 2 * MS_PER_MINUTE);
  });

  it('reads only the tail of a long transcript: a reply before it is not seen, one inside it is', async () => {
    const before = `${replyLine({ at: iso(NOW - 60 * MS_PER_MINUTE), usage: { output: 1 } })}\n${filler(HOOKLESS_TAIL_BYTES, NOW - 30 * MS_PER_MINUTE)}`;
    const transcripts = new MemoryTranscripts({ [PATH]: before });
    assert.equal(await replyAtEnd(transcripts, reader, PATH), undefined);
    transcripts.append(PATH, `${replyLine({ at: iso(NOW - MS_PER_MINUTE), usage: { output: 1 } })}\n`);
    assert.equal(await replyAtEnd(transcripts, reader, PATH), NOW - MS_PER_MINUTE);
  });
});
