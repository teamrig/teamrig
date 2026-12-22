import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { OWNER_PROOF_RECORD } from '../testing/owner-proof-record.ts';
import { OWNER_ACT_FORMAT, OwnerActLog, parseOwnerActLine, readOwnerActs, type OwnerActLine } from './log.ts';

const LOG = '/team/state/owner-acts.jsonl';
const LINE: OwnerActLine = { at: '2030-01-08T11:00:01.000Z', act: ['config', 'set', 'budget.enabled', 'true'], ownerProof: OWNER_PROOF_RECORD };

function setup(): { files: MemoryFiles; mutex: InlineMutex; log: OwnerActLog } {
  const files = new MemoryFiles();
  const mutex = new InlineMutex();
  return { files, mutex, log: new OwnerActLog({ files, mutex }, LOG) };
}

const written = (line: OwnerActLine): string => JSON.stringify({ v: OWNER_ACT_FORMAT, ...line });

describe('OwnerActLog', () => {
  it('appends one whole versioned line under its lock and reads it back as the act', async () => {
    const { files, mutex, log } = setup();
    await log.append(LINE);
    assert.equal(await files.read(LOG), `${written(LINE)}\n`);
    assert.equal(mutex.runs, 1);
    assert.deepEqual(await log.read(), [{ kind: 'act', line: LINE }]);
  });

  it('puts a newline after a last line a hand edit left without one, so the two never run together', async () => {
    const { files, log } = setup();
    await files.write(LOG, '{"hand":1}');
    await log.append(LINE);
    assert.equal(await files.read(LOG), `{"hand":1}\n${written(LINE)}\n`);
  });

  it('reads no file as no acts', async () => {
    assert.deepEqual(await setup().log.read(), []);
  });
});

describe('readOwnerActs', () => {
  it('numbers each line it cannot read and skips blank lines, keeping the acts in order', () => {
    const second: OwnerActLine = { ...LINE, act: ['roles', 'revoke', 'deploy'] };
    const text = `${written(LINE)}\n\nnot json\n${written(second)}\n`;
    assert.deepEqual(readOwnerActs(text), [
      { kind: 'act', line: LINE },
      { kind: 'unreadable', number: 3, why: 'not JSON' },
      { kind: 'act', line: second },
    ]);
  });
});

describe('parseOwnerActLine', () => {
  const refusals: readonly (readonly [string, unknown, string])[] = [
    ['an array', [], 'not a JSON object'],
    ['another format', { v: 2, at: LINE.at, act: LINE.act, ownerProof: OWNER_PROOF_RECORD }, 'format 2, not 1'],
    ['a field it never writes', { v: 1, at: LINE.at, act: LINE.act, ownerProof: OWNER_PROOF_RECORD, after: 'x' }, 'unknown field "after"'],
    ['no instant', { v: 1, at: 'yesterday', act: LINE.act, ownerProof: OWNER_PROOF_RECORD }, 'no valid at'],
    ['no act words', { v: 1, at: LINE.at, act: [], ownerProof: OWNER_PROOF_RECORD }, 'no act words'],
    ['a word that is no text', { v: 1, at: LINE.at, act: ['config', 1], ownerProof: OWNER_PROOF_RECORD }, 'no act words'],
    ['no proof', { v: 1, at: LINE.at, act: LINE.act }, 'ownerProof is not an object'],
  ];
  for (const [name, value, why] of refusals) {
    it(`refuses a line with ${name}`, () => {
      assert.equal(parseOwnerActLine(JSON.stringify(value)), why);
    });
  }
});
