import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { BackupFailedError, CompactBackup, compactBackupName } from './compact-backup.ts';

const NOW = new Date('2030-01-08T10:00:05.123Z');
const BACKUPS = join('/kit', 'teams', 'app', 'backups');
const TAIL = join('/kit', 'teams', 'app', 'state', 'events.jsonl');
const SNAPSHOT = join('/kit', 'teams', 'app', 'state', 'snapshot.jsonl');

describe('CompactBackup', () => {
  it('names its folder after the run time, safe on every OS', () => {
    assert.deepEqual([compactBackupName(NOW), compactBackupName(NOW, 2)], ['compact-20300108T100005Z', 'compact-20300108T100005Z-2']);
  });

  it('copies each file that is there under its own name, skips a missing one, and makes no folder for nothing', async () => {
    const files = new MemoryFiles({ [TAIL]: 'tail\n' });
    const backup = new CompactBackup(files, BACKUPS, NOW);
    await backup.keep([SNAPSHOT]);
    assert.equal(backup.folder, undefined);
    await backup.keep([TAIL, SNAPSHOT]);
    const folder = join(BACKUPS, 'compact-20300108T100005Z');
    assert.deepEqual([backup.folder, backup.copied, files.get(join(folder, 'events.jsonl'))], [folder, [join(folder, 'events.jsonl')], 'tail\n']);
  });

  it('takes the next free folder when a run that second holds its name, and never writes over it', async () => {
    const taken = join(BACKUPS, 'compact-20300108T100005Z', 'events.jsonl');
    const files = new MemoryFiles({ [TAIL]: 'new\n', [taken]: 'old\n' });
    const backup = new CompactBackup(files, BACKUPS, NOW);
    await backup.keep([TAIL]);
    assert.deepEqual([backup.folder, files.get(taken)], [join(BACKUPS, 'compact-20300108T100005Z-1'), 'old\n']);
  });

  it('throws, naming the file, when the copy cannot be created', async () => {
    const inner = new MemoryFiles({ [TAIL]: 'tail\n' });
    const files = new FaultyFiles(inner).fail('createExclusive', join(BACKUPS, 'compact-20300108T100005Z', 'events.jsonl'), systemError('EACCES'));
    await assert.rejects(new CompactBackup(files, BACKUPS, NOW).keep([TAIL]), (error: unknown) => {
      assert.ok(error instanceof BackupFailedError);
      assert.match(error.message, /^the copy of .*events\.jsonl could not be kept, so nothing was written: Error: EACCES: simulated$/);
      return true;
    });
  });
});
