import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { RecordedBlock } from '../git-hooks/hook-block.ts';
import type { ConfigPinChange } from '../ports/host/index.ts';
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
  withoutSandboxChanges,
  withSandboxChanges,
  writeInstallRecord,
} from './install-record.ts';
import { RefusedError } from './runtime.ts';

const RECORD = installRecordPath('/kit');
const SETTINGS = '/user/.claude/settings.json';
const HOOK = '/repo/.git/hooks/pre-commit';
const BLOCK: RecordedBlock = { digest: 'a'.repeat(64), created: false, newlineAdded: true };
const CODEX = '/user/.codex/config.toml';
const ROOTS: ConfigPinChange = { key: 'sandbox_workspace_write.writable_roots', old: undefined, new: '[]' };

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
    const files = new MemoryFiles({ [RECORD]: JSON.stringify({ later: { file: 'x' }, deny: { [SETTINGS]: ['A'] }, hooks: { [HOOK]: BLOCK } }) });
    const record = await readInstallRecord(files, RECORD);
    assert.deepEqual(record.rest, { later: { file: 'x' } });
    await writeInstallRecord(files, RECORD, withHookBlock(withDenyLines(record, SETTINGS, []), HOOK, undefined));
    assert.deepEqual(JSON.parse((await files.read(RECORD)) ?? ''), { later: { file: 'x' } });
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
      JSON.stringify({ sandbox: [] }),
      JSON.stringify({ sandbox: { [CODEX]: [] } }),
      JSON.stringify({ sandbox: { [CODEX]: { 'a.b': { old: null } } } }),
      JSON.stringify({ sandbox: { [CODEX]: { 'a.b': { old: 1, new: 'true' } } } }),
    ];
    for (const text of wrong) {
      await assert.rejects(readInstallRecord(new MemoryFiles({ [RECORD]: text }), RECORD), RefusedError, text);
    }
  });

  it('keeps the record while it names a hook block, a deny line or a key it does not read, and removes it once it names nothing', async () => {
    const files = new MemoryFiles();
    const kept = [withHookBlock(EMPTY, HOOK, BLOCK), withDenyLines(EMPTY, SETTINGS, ['A']), withSandboxChanges(EMPTY, CODEX, [ROOTS]), { ...EMPTY, rest: { later: true } }];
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

  it('reads back the sandbox settings it writes, an old value never set as null in the file', async () => {
    const files = new MemoryFiles();
    const network: ConfigPinChange = { key: 'sandbox_workspace_write.network_access', old: 'false', new: 'true' };
    await writeInstallRecord(files, RECORD, withSandboxChanges(EMPTY, CODEX, [ROOTS, network]));
    const text = (await files.read(RECORD)) ?? '';
    assert.deepEqual(JSON.parse(text), { sandbox: { [CODEX]: { [ROOTS.key]: { old: null, new: '[]' }, [network.key]: { old: 'false', new: 'true' } } } });
    assert.deepEqual((await readInstallRecord(files, RECORD)).sandbox.get(CODEX), [ROOTS, network]);
  });

  it("keeps a key's first old value while the file still holds what install set, and takes the person's value once they changed it", () => {
    const first = withSandboxChanges(EMPTY, CODEX, [{ ...ROOTS, old: '["/data"]' }]);
    const again = withSandboxChanges(first, CODEX, [{ key: ROOTS.key, old: '[]', new: '["/x"]' }]);
    assert.deepEqual(again.sandbox.get(CODEX), [{ key: ROOTS.key, old: '["/data"]', new: '["/x"]' }]);
    const changedSince = withSandboxChanges(first, CODEX, [{ key: ROOTS.key, old: '["/mine"]', new: '[]' }]);
    assert.deepEqual(changedSince.sandbox.get(CODEX), [{ key: ROOTS.key, old: '["/mine"]', new: '[]' }]);
  });

  it('keeps the keys a run did not change, and drops a file only when asked', () => {
    const slash: ConfigPinChange = { key: 'sandbox_workspace_write.exclude_slash_tmp', old: undefined, new: 'true' };
    const record = withSandboxChanges(withSandboxChanges(EMPTY, CODEX, [ROOTS]), CODEX, [slash]);
    assert.deepEqual(record.sandbox.get(CODEX), [ROOTS, slash]);
    assert.equal(withSandboxChanges(EMPTY, CODEX, []).sandbox.size, 0);
    assert.equal(withoutSandboxChanges(record, CODEX).sandbox.size, 0);
  });
});
