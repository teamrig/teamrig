import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NewerDataError, toJsonlLine } from '../core/jsonl.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { SessionList, type OwnedSession } from './session-list.ts';

const LIST = 'state/headless/sessions.json';

/** A session started with every part given. */
const DEV: OwnedSession = {
  id: 'dev',
  host: 'claude-code',
  start: {
    folder: 'C:/work/shop',
    name: 'shop-dev',
    model: 'opus',
    effort: 'high',
    settingsFile: 'C:/work/settings.json',
    sandbox: 'workspace-write',
    approval: 'on-request',
    network: false,
    pinsInConfig: true,
    writeFolders: ['C:/work/tasks'],
  },
  conversation: 'c-1',
};

/** One that leaves every part to its host, and whose conversation is not known yet. */
const DOCS: OwnedSession = {
  id: 'docs',
  host: 'codex-cli',
  start: {
    folder: 'C:/work/shop',
    name: undefined,
    model: undefined,
    effort: undefined,
    settingsFile: undefined,
    sandbox: undefined,
    approval: undefined,
    network: undefined,
    pinsInConfig: false,
    writeFolders: [],
  },
  conversation: undefined,
};

function listOf(...sessions: readonly unknown[]): MemoryFiles {
  return new MemoryFiles({ [LIST]: toJsonlLine({ v: 1, sessions }) });
}

describe('SessionList', () => {
  it('is empty, and not damaged, before a session was listed', async () => {
    assert.deepEqual(await new SessionList(new MemoryFiles(), LIST).read(), { sessions: [], damaged: false });
  });

  it('gives a restarted runner each session back as it was listed', async () => {
    const files = new MemoryFiles();
    const list = new SessionList(files, LIST);
    await Promise.all([list.put(DEV), list.put(DOCS)]);
    assert.deepEqual(await new SessionList(files, LIST).read(), { sessions: [DEV, DOCS], damaged: false });
  });

  it('lists a session once, its newest entry in the old one\'s place, until it is removed', async () => {
    const list = new SessionList(new MemoryFiles(), LIST);
    await list.put(DOCS);
    await list.put(DEV);
    const told = { ...DOCS, conversation: 'c-2' };
    await list.put(told);
    assert.deepEqual((await list.read()).sessions, [told, DEV]);
    await list.remove('docs');
    await list.remove('never listed');
    assert.deepEqual((await list.read()).sessions, [DEV]);
  });

  it('says a list it cannot read is damaged', async () => {
    for (const text of ['', '{"v":1,"sess', toJsonlLine({ v: 1 }), toJsonlLine({ v: 1, sessions: 'dev' })]) {
      assert.deepEqual(await new SessionList(new MemoryFiles({ [LIST]: text }), LIST).read(), { sessions: [], damaged: true }, text);
    }
  });

  it('never reads a damaged start as a looser one: the entry is left out and the list called damaged', async () => {
    const starts = [{ sandbox: 'off' }, { sandbox: 1 }, { approval: 1 }, { network: 'no' }, { settingsFile: 1 }, { pinsInConfig: undefined }, { writeFolders: 'C:/' }, { folder: undefined }];
    for (const damage of starts) {
      const list = new SessionList(listOf({ ...DEV, start: { ...DEV.start, ...damage } }, DOCS), LIST);
      assert.deepEqual(await list.read(), { sessions: [DOCS], damaged: true }, JSON.stringify(damage));
    }
    for (const damaged of [null, { ...DEV, id: 1 }, { ...DEV, host: undefined }, { ...DEV, start: undefined }, { ...DEV, conversation: 1 }]) {
      assert.deepEqual(await new SessionList(listOf(damaged, DOCS), LIST).read(), { sessions: [DOCS], damaged: true }, JSON.stringify(damaged));
    }
  });

  it('refuses a list a newer teamrig wrote, and leaves it as it is', async () => {
    const newer = toJsonlLine({ v: 2, sessions: [] });
    const files = new MemoryFiles({ [LIST]: newer });
    const list = new SessionList(files, LIST);
    await assert.rejects(list.read(), NewerDataError);
    await assert.rejects(list.put(DEV), NewerDataError);
    assert.equal(files.get(LIST), newer);
  });

  it('takes the next change after one the disk refused', async () => {
    const files = new FaultyFiles(new MemoryFiles());
    const list = new SessionList(files, LIST);
    files.fail('write', LIST, systemError('ENOSPC'));
    await assert.rejects(list.put(DEV), /ENOSPC/);
    files.mend('write', LIST);
    await list.put(DOCS);
    assert.deepEqual((await list.read()).sessions, [DOCS]);
  });
});
