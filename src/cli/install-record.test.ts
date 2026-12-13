import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { RecordedBlock } from '../git-hooks/hook-block.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import {
  EMPTY_INSTALL_RECORD as EMPTY,
  installRecordPath,
  namesNothing,
  readInstallRecord,
  saveInstallRecord,
  sameDenyLines,
  sameHookBlocks,
  withDenyLines,
  withHookBlock,
  writeInstallRecord,
} from './install-record.ts';
import { RefusedError } from './runtime.ts';

const RECORD = installRecordPath('/kit');
const SETTINGS = '/user/.claude/settings.json';
const HOOK = '/repo/.git/hooks/pre-commit';
const BLOCK: RecordedBlock = { digest: 'a'.repeat(64), created: false, newlineAdded: true };

describe('install record', () => {
  it('lives in the kit home', () => {
    assert.equal(RECORD, join('/kit', 'install-record.json'));
  });

  it('reads a missing record, or one without deny lines or hook blocks, as empty', async () => {
    assert.deepEqual(await readInstallRecord(new MemoryFiles(), RECORD), EMPTY);
    const bare = await readInstallRecord(new MemoryFiles({ [RECORD]: '{}' }), RECORD);
    assert.equal(bare.deny.size, 0);
    assert.equal(bare.hooks.size, 0);
  });

  it('reads back what it writes', async () => {
    const files = new MemoryFiles();
    const record = withHookBlock(withDenyLines(EMPTY, SETTINGS, ['Read(~/.ssh/**)', 'Read(~/.aws/**)']), HOOK, BLOCK);
    await writeInstallRecord(files, RECORD, record);
    const read = await readInstallRecord(files, RECORD);
    assert.ok(sameDenyLines(read, record));
    assert.ok(sameHookBlocks(read, record));
  });

  it('keeps the keys it does not read on every write', async () => {
    const files = new MemoryFiles({ [RECORD]: JSON.stringify({ sandbox: { file: 'x' }, deny: { [SETTINGS]: ['A'] }, hooks: { [HOOK]: BLOCK } }) });
    const record = await readInstallRecord(files, RECORD);
    assert.deepEqual(record.rest, { sandbox: { file: 'x' } });
    await writeInstallRecord(files, RECORD, withHookBlock(withDenyLines(record, SETTINGS, []), HOOK, undefined));
    assert.deepEqual(JSON.parse((await files.read(RECORD)) ?? ''), { sandbox: { file: 'x' } });
  });

  it('refuses a record that is not JSON, not an object, or whose deny or hooks is not of its shape', async () => {
    const wrong = [
      '{',
      '[]',
      JSON.stringify({ deny: [] }),
      JSON.stringify({ deny: { [SETTINGS]: [1] } }),
      JSON.stringify({ hooks: [] }),
      JSON.stringify({ hooks: { [HOOK]: { ...BLOCK, digest: 'not hex' } } }),
      JSON.stringify({ hooks: { [HOOK]: { digest: BLOCK.digest, created: 'no', newlineAdded: false } } }),
      JSON.stringify({ hooks: { [HOOK]: { digest: BLOCK.digest, created: false } } }),
    ];
    for (const text of wrong) {
      await assert.rejects(readInstallRecord(new MemoryFiles({ [RECORD]: text }), RECORD), RefusedError, text);
    }
  });

  it('keeps the record while it names a hook block, a deny line or a key it does not read, and removes it once it names nothing', async () => {
    const files = new MemoryFiles();
    const kept = [withHookBlock(EMPTY, HOOK, BLOCK), withDenyLines(EMPTY, SETTINGS, ['A']), { ...EMPTY, rest: { sandbox: true } }];
    for (const record of kept) {
      assert.ok(!namesNothing(record));
      await saveInstallRecord(files, RECORD, record);
      assert.notEqual(await files.read(RECORD), undefined);
    }
    assert.ok(namesNothing(EMPTY));
    await saveInstallRecord(files, RECORD, EMPTY);
    assert.equal(await files.read(RECORD), undefined);
  });

  it('drops a file left with no lines, and names each line once', () => {
    const record = withDenyLines(EMPTY, SETTINGS, ['A', 'A', 'B']);
    assert.deepEqual(record.deny.get(SETTINGS), ['A', 'B']);
    assert.equal(withDenyLines(record, SETTINGS, []).deny.size, 0);
  });

  it('replaces a script\'s block, and drops the script with none', () => {
    const other: RecordedBlock = { ...BLOCK, digest: 'b'.repeat(64) };
    const record = withHookBlock(withHookBlock(EMPTY, HOOK, BLOCK), HOOK, other);
    assert.deepEqual(record.hooks.get(HOOK), other);
    assert.equal(withHookBlock(record, HOOK, undefined).hooks.size, 0);
  });

  it('tells records apart by file, line and order', () => {
    const record = withDenyLines(EMPTY, SETTINGS, ['A', 'B']);
    assert.ok(sameDenyLines(record, withDenyLines(EMPTY, SETTINGS, ['A', 'B'])));
    assert.ok(!sameDenyLines(record, withDenyLines(EMPTY, SETTINGS, ['B', 'A'])));
    assert.ok(!sameDenyLines(record, withDenyLines(EMPTY, SETTINGS, ['A'])));
    assert.ok(!sameDenyLines(record, withDenyLines(EMPTY, '/other.json', ['A', 'B'])));
    assert.ok(!sameDenyLines(record, EMPTY));
  });

  it('tells hook blocks apart by script, digest, created and newlineAdded', () => {
    const record = withHookBlock(EMPTY, HOOK, BLOCK);
    assert.ok(sameHookBlocks(record, withHookBlock(EMPTY, HOOK, { ...BLOCK })));
    assert.ok(!sameHookBlocks(record, withHookBlock(EMPTY, HOOK, { ...BLOCK, digest: 'c'.repeat(64) })));
    assert.ok(!sameHookBlocks(record, withHookBlock(EMPTY, HOOK, { ...BLOCK, created: true })));
    assert.ok(!sameHookBlocks(record, withHookBlock(EMPTY, HOOK, { ...BLOCK, newlineAdded: false })));
    assert.ok(!sameHookBlocks(record, withHookBlock(EMPTY, '/other', BLOCK)));
    assert.ok(!sameHookBlocks(record, EMPTY));
  });
});
