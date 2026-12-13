import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { installRecordPath, readInstallRecord, sameDenyLines, withDenyLines, writeInstallRecord, type InstallRecord } from './install-record.ts';
import { RefusedError } from './runtime.ts';

const RECORD = installRecordPath('/kit');
const SETTINGS = '/user/.claude/settings.json';
const EMPTY: InstallRecord = { deny: new Map(), rest: {} };

describe('install record', () => {
  it('lives in the kit home', () => {
    assert.equal(RECORD, join('/kit', 'install-record.json'));
  });

  it('reads a missing record, or one without deny lines, as empty', async () => {
    assert.deepEqual(await readInstallRecord(new MemoryFiles(), RECORD), EMPTY);
    assert.equal((await readInstallRecord(new MemoryFiles({ [RECORD]: '{}' }), RECORD)).deny.size, 0);
  });

  it('reads back what it writes', async () => {
    const files = new MemoryFiles();
    const record = withDenyLines(EMPTY, SETTINGS, ['Read(~/.ssh/**)', 'Read(~/.aws/**)']);
    await writeInstallRecord(files, RECORD, record);
    assert.ok(sameDenyLines(await readInstallRecord(files, RECORD), record));
  });

  it('keeps the keys it does not read on every write', async () => {
    const files = new MemoryFiles({ [RECORD]: JSON.stringify({ hooks: { repo: 'digest' }, deny: { [SETTINGS]: ['A'] } }) });
    const record = await readInstallRecord(files, RECORD);
    assert.deepEqual(record.rest, { hooks: { repo: 'digest' } });
    await writeInstallRecord(files, RECORD, withDenyLines(record, SETTINGS, []));
    assert.deepEqual(JSON.parse((await files.read(RECORD)) ?? ''), { hooks: { repo: 'digest' } });
  });

  it('refuses a record that is not JSON, not an object, or whose deny is not an object of string lists', async () => {
    for (const text of ['{', '[]', JSON.stringify({ deny: [] }), JSON.stringify({ deny: { [SETTINGS]: [1] } })]) {
      await assert.rejects(readInstallRecord(new MemoryFiles({ [RECORD]: text }), RECORD), RefusedError, text);
    }
  });

  it('drops a file left with no lines, and names each line once', () => {
    const record = withDenyLines(EMPTY, SETTINGS, ['A', 'A', 'B']);
    assert.deepEqual(record.deny.get(SETTINGS), ['A', 'B']);
    assert.equal(withDenyLines(record, SETTINGS, []).deny.size, 0);
  });

  it('tells records apart by file, line and order', () => {
    const record = withDenyLines(EMPTY, SETTINGS, ['A', 'B']);
    assert.ok(sameDenyLines(record, withDenyLines(EMPTY, SETTINGS, ['A', 'B'])));
    assert.ok(!sameDenyLines(record, withDenyLines(EMPTY, SETTINGS, ['B', 'A'])));
    assert.ok(!sameDenyLines(record, withDenyLines(EMPTY, SETTINGS, ['A'])));
    assert.ok(!sameDenyLines(record, withDenyLines(EMPTY, '/other.json', ['A', 'B'])));
    assert.ok(!sameDenyLines(record, EMPTY));
  });
});
