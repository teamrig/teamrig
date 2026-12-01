import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import type { PermissionsAnswer, PermissionsDocument } from '../ports/host/index.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { permissionsTargetOf, readPermissionsFile, writePermissionsFile } from './permissions-file.ts';
import { RefusedError } from './runtime.ts';

const HOME = join('/', 'people', 'sam');
const RULES = join(HOME, '.host', 'rules.txt');
const KIT = join(HOME, '.teamrig');

/**
 * A host that keeps its rules as `key=value` lines, not JSON: the core must read, write and back the file up only
 * through the document, never as JSON of its own.
 */
const lineDocument: PermissionsDocument = {
  path: (userHome) => join(userHome, '.host', 'rules.txt'),
  backupName: 'line-host-rules',
  backupExtension: '.txt',
  parse: (text): PermissionsAnswer<JsonRecord> => {
    const record: Record<string, string> = {};
    for (const line of text.split('\n').filter((entry) => entry !== '')) {
      const [key, value, ...rest] = line.split('=');
      if (key === undefined || value === undefined || rest.length > 0) {
        return { ok: false, problem: 'not key=value lines' };
      }
      record[key] = value;
    }
    return { ok: true, value: record };
  },
  format: (record) => Object.entries(record).map(([key, value]) => `${key}=${String(value)}\n`).join(''),
};

describe('permissions file', () => {
  it('puts the rules file where the document says, and the backups and allow record under the kit home', () => {
    assert.deepEqual(permissionsTargetOf({ env: {}, userHome: HOME }, lineDocument), {
      settingsPath: RULES,
      backupsDir: join(KIT, 'backups'),
      allowRecordPath: join(KIT, 'synced-allow-rules.json'),
    });
    const moved = permissionsTargetOf({ env: { TEAMRIG_HOME: join('/', 'kit') }, userHome: HOME }, lineDocument);
    assert.equal(moved.backupsDir, join('/', 'kit', 'backups'));
  });

  it('reads a missing file as empty', async () => {
    assert.deepEqual(await readPermissionsFile({ files: new MemoryFiles() }, lineDocument, RULES), { json: {}, exists: false });
  });

  it('reads the file through the document', async () => {
    const files = new MemoryFiles({ [RULES]: 'mode=auto\n' });
    assert.deepEqual(await readPermissionsFile({ files }, lineDocument, RULES), { json: { mode: 'auto' }, exists: true });
  });

  it('refuses a file the document cannot read, naming the path and the problem but never the text', async () => {
    const files = new MemoryFiles({ [RULES]: 'token=s3cret=more\n' });
    await assert.rejects(readPermissionsFile({ files }, lineDocument, RULES), (error: unknown) => {
      assert.ok(error instanceof RefusedError);
      assert.equal(error.message, `${RULES}: not key=value lines; nothing written`);
      return true;
    });
  });

  it('writes a new file in the document format with no backup', async () => {
    const files = new MemoryFiles();
    const target = permissionsTargetOf({ env: {}, userHome: HOME }, lineDocument);
    const kept = await writePermissionsFile({ files, clock: new FakeClock() }, lineDocument, target, { json: {}, exists: false }, { mode: 'auto' });
    assert.equal(kept, undefined);
    assert.equal(files.get(RULES), 'mode=auto\n');
    assert.deepEqual(files.paths(), [normalisePath(RULES)]);
  });

  it('keeps the old file under the document backup name and extension before writing', async () => {
    const files = new MemoryFiles({ [RULES]: 'mode=ask\n' });
    const target = permissionsTargetOf({ env: {}, userHome: HOME }, lineDocument);
    const settings = await readPermissionsFile({ files }, lineDocument, RULES);
    const kept = await writePermissionsFile({ files, clock: new FakeClock() }, lineDocument, target, settings, { mode: 'auto' });
    assert.equal(kept, join(KIT, 'backups', 'line-host-rules.txt'));
    assert.equal(files.get(kept), 'mode=ask\n');
    const reread = await readPermissionsFile({ files }, lineDocument, RULES);
    assert.deepEqual(reread, { json: { mode: 'auto' }, exists: true });
  });
});
