import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PlainLogFile } from '../core/log-file.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { firstHint, JsonlHintLog } from './hint-log.ts';
import { isHostTitle, recordHostTitle } from './host-title.ts';

const LOG = 'state/bind-hints.jsonl';
const TAB = '0a1b2c3d-1111-2222-3333-444455556666';
const OTHER_TAB = '9f8e7d6c-1111-2222-3333-444455556666';
const NOW = new Date('2030-01-08T10:00:00Z');

describe('host titles (T6890)', () => {
  it('knows the title recorded for that host session only, and no other title of it', async () => {
    const log = new JsonlHintLog(new PlainLogFile(new MemoryFiles(), LOG));
    assert.equal(await isHostTitle(log, TAB, 'Fix it (Branch)'), false);
    await recordHostTitle(log, TAB, 'Fix it (Branch)', NOW);
    assert.equal(await isHostTitle(log, TAB, 'Fix it (Branch)'), true);
    assert.equal(await isHostTitle(log, TAB, 'scout'), false);
    assert.equal(await isHostTitle(log, OTHER_TAB, 'Fix it (Branch)'), false);
  });

  it('never silences a bind hint of the same title', async () => {
    const log = new JsonlHintLog(new PlainLogFile(new MemoryFiles(), LOG));
    await recordHostTitle(log, TAB, 'Fix it', NOW);
    assert.equal(await firstHint(log, TAB, 'unmatched:Fix it', NOW), true);
  });
});
