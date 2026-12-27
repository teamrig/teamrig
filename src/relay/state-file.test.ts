import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { bytesField, readStateFile, stateFileText } from './state-file.ts';

const PATH = '/kit/relay/some.json';
const reading = (text: string) => readStateFile(new MemoryFiles({ [PATH]: text }), PATH, 2);

describe('a relay state file', () => {
  it('reads back what was written', async () => {
    assert.deepEqual(await reading(stateFileText(2, { name: 'a' })), { kind: 'read', record: { format: 2, name: 'a' } });
  });

  it('is absent when no file is there', async () => {
    assert.deepEqual(await readStateFile(new MemoryFiles(), PATH, 2), { kind: 'absent' });
  });

  it('tells a file a newer teamrig wrote from a broken one', async () => {
    assert.deepEqual(await reading('{"format":3}'), { kind: 'newer', format: 3 });
  });

  it('is unreadable when it is no JSON object or names no format teamrig wrote', async () => {
    for (const text of ['', '{"format":2', '[]', 'null']) {
      assert.deepEqual(await reading(text), { kind: 'unreadable', reason: 'it holds no JSON object' }, text);
    }
    for (const text of ['{}', '{"format":1}', '{"format":"3"}', '{"format":2.5}', '{"format":-1}']) {
      assert.deepEqual(await reading(text), { kind: 'unreadable', reason: 'it names no format teamrig wrote' }, text);
    }
  });

  it("is unreadable, with the system's reason, when this process may not read it", async () => {
    const files = new MemoryFiles({ [PATH]: '{"format":2}' });
    files.denyRead(PATH);
    const read = await readStateFile(files, PATH, 2);
    assert.equal(read.kind, 'unreadable');
    assert.match(read.kind === 'unreadable' ? read.reason : '', /EACCES/);
  });
});

describe('bytesField', () => {
  it('takes only canonical base64url of the length asked for', () => {
    assert.deepEqual(bytesField({ id: 'AQID' }, 'id', 3), Uint8Array.of(1, 2, 3));
    assert.equal(bytesField({ id: 'AQID' }, 'id', 4), undefined);
    assert.equal(bytesField({ id: 'AQI=' }, 'id', 2), undefined);
    assert.equal(bytesField({ id: 7 }, 'id', 1), undefined);
    assert.equal(bytesField({}, 'id', 1), undefined);
  });
});
