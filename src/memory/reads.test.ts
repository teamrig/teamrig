import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { claudeSessionTranscripts } from '../adapters/hosts/claude-code/transcript-files.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { shippedToolCall, shippedTranscripts } from '../testing/shipped-transcripts.ts';
import { replyLine, transcript } from '../testing/transcript-lines.ts';
import { countMemoryReads, type MemoryReads } from './reads.ts';

const PROJECTS = join('/', 'c', 'projects');
const SESSION = '0123abcd-0000-4000-8000-00000000000a';
const MAIN = join(PROJECTS, 'app', `${SESSION}.jsonl`);
const SUB = join(PROJECTS, 'app', SESSION, 'subagents', 'agent-a.jsonl');
const FOLDER = '/data/p/.host/memory';
const NOW = Date.parse('2030-01-08T10:00:00Z');
const SINCE = Date.parse('2030-01-02T00:00:00Z');

let ids = 0;
function call(at: string, name: string, path: string): string {
  ids += 1;
  return replyLine({ id: `m${ids}`, at, usage: { input: 1 }, tools: [{ id: `t${ids}`, name, path }] });
}

function count(transcripts: MemoryTranscripts, maxBytes = 1024 * 1024, folder = FOLDER, platform: NodeJS.Platform = 'linux'): Promise<MemoryReads> {
  return countMemoryReads(
    { source: transcripts, reader: shippedTranscripts(), toolCall: shippedToolCall(), sessions: claudeSessionTranscripts(transcripts, PROJECTS, 'linux') },
    { folder, files: ['a.md', 'b.md'], since: SINCE, maxBytes, platform },
  );
}

describe('countMemoryReads', () => {
  it('counts read calls on the folder files in main and helper transcripts, from the window start on', async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(MAIN, transcript([call('2030-01-01T10:00:00Z', 'Read', `${FOLDER}/a.md`), call('2030-01-03T10:00:00Z', 'Read', `${FOLDER}/a.md`), call('2030-01-04T10:00:00Z', 'Read', `${FOLDER}/../memory/b.md`)]), NOW);
    transcripts.set(SUB, transcript([call('2030-01-05T10:00:00Z', 'Read', `${FOLDER}/a.md`)]), NOW);
    const reads = await count(transcripts);
    assert.deepEqual([...reads.counts].sort(), [['a.md', 2], ['b.md', 1]]);
    assert.equal(reads.capped, false);
  });

  it('counts no edit, no write, no read of a file elsewhere or of one not in the list', async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(MAIN, transcript([call('2030-01-03T10:00:00Z', 'Edit', `${FOLDER}/a.md`), call('2030-01-03T10:00:00Z', 'Write', `${FOLDER}/b.md`), call('2030-01-03T10:00:00Z', 'Read', '/other/a.md'), call('2030-01-03T10:00:00Z', 'Read', `${FOLDER}/MEMORY.md`)]), NOW);
    assert.deepEqual([...(await count(transcripts)).counts], []);
  });

  it('matches a Windows path in any spelling and case to the file', async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(MAIN, transcript([call('2030-01-03T10:00:00Z', 'Read', 'd:/data/p/.host/MEMORY/A.md')]), NOW);
    assert.deepEqual([...(await count(transcripts, 1024 * 1024, 'D:\\Data\\p\\.host\\memory', 'win32')).counts], [['a.md', 1]]);
  });

  it('skips a malformed or foreign line and goes on to the next', async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(MAIN, ['{not json', JSON.stringify({ type: 'assistant', message: { content: 'x' } }), '[1,2]', call('2030-01-03T10:00:00Z', 'Read', `${FOLDER}/a.md`)].join('\n') + '\n', NOW);
    assert.deepEqual([...(await count(transcripts)).counts], [['a.md', 1]]);
  });

  it('stops at the byte cap and says some reads went uncounted', async () => {
    const transcripts = new MemoryTranscripts();
    const lines = Array.from({ length: 50 }, (_, at) => call(`2030-01-03T10:00:${String(at).padStart(2, '0')}Z`, 'Read', `${FOLDER}/a.md`));
    transcripts.set(MAIN, transcript(lines), NOW);
    const reads = await count(transcripts, 2_000);
    assert.equal(reads.capped, true);
    assert.ok((reads.counts.get('a.md') ?? 0) < 50);
    assert.ok(reads.bytesRead <= 2_000);
  });
});
