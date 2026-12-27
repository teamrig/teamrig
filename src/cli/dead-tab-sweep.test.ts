import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Files } from '../core/files.ts';
import type { ProcessRow } from '../delivery/memory.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { formatTabNeed, type TabNeed } from '../tabs/need.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { sweepDeadTabs } from './dead-tab-sweep.ts';
import { openKit } from './kit.ts';

const TAB_FILE = join(TEAM_HOME, 'state', 'tabs', 'alpha.json');
/** Alpha's tab, working when its process 6800 was killed. */
const WORKING: TabNeed = { session: 'alpha', state: 'working', kind: null, text: null, task: null, pid: 6800, since: '2030-01-07T09:00:00.000Z' };
const RUNNING: ProcessRow = { pid: 6900, parent: 1, bytes: 1, startedMs: Date.parse('2030-01-08T08:59:00.000Z') };

async function teamWithTab(need: TabNeed = WORKING): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  await kit.files.write(TAB_FILE, formatTabNeed(need));
  return kit;
}

interface Host {
  readonly rows?: readonly ProcessRow[] | undefined;
  readonly processes?: FakeSessionProcesses;
  readonly files?: Files;
}

async function sweep(kit: CliHarness, host: Host = {}): Promise<string[]> {
  const memory = new FakeHostMemory().lists('rows' in host ? host.rows : []);
  const runtime = kit.runtime({ sessionProcesses: host.processes ?? new FakeSessionProcesses(), memory, files: host.files ?? kit.files });
  return sweepDeadTabs(runtime, (await openKit(runtime, 'app')).paths, ['lead', 'alpha', 'bravo']);
}

describe('sweepDeadTabs (T7746)', () => {
  it('removes the file of a session that runs nowhere and whose process ended', async () => {
    const kit = await teamWithTab();
    assert.deepEqual(await sweep(kit), []);
    assert.equal(kit.files.get(TAB_FILE), undefined);
  });

  it('keeps the file of a starting tab, its process alive and its session not recorded yet', async () => {
    const kit = await teamWithTab();
    await sweep(kit, { processes: new FakeSessionProcesses().add({ pid: 6800, parentPid: 1, name: 'claude.exe', commandLine: 'claude' }) });
    assert.equal(kit.files.get(TAB_FILE), formatTabNeed(WORKING));
  });

  it('keeps the file of a session that runs in another process, as where a shell started the hook', async () => {
    const kit = await teamWithTab();
    await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('alpha', { claudePid: RUNNING.pid, hostSession: 'c1', at: '2030-01-08T09:00:00.000Z' });
    await sweep(kit, { rows: [RUNNING] });
    assert.equal(kit.files.get(TAB_FILE), formatTabNeed(WORKING));
  });

  it("keeps every file when the host's processes cannot be listed, and one that names no process", async () => {
    const unlisted = await teamWithTab();
    assert.deepEqual(await sweep(unlisted, { rows: undefined }), []);
    assert.equal(unlisted.files.get(TAB_FILE), formatTabNeed(WORKING));
    const unnamed = await teamWithTab({ ...WORKING, pid: null });
    await sweep(unnamed);
    assert.equal(unnamed.files.get(TAB_FILE), formatTabNeed({ ...WORKING, pid: null }));
  });

  it('returns why a file was not removed, and does not throw', async () => {
    const kit = await teamWithTab();
    const files = new FaultyFiles(kit.files).fail('remove', TAB_FILE, systemError('EACCES', 'EACCES: permission denied'));
    assert.deepEqual(await sweep(kit, { files }), ['the tab file of alpha was not dropped, so the pane may still show it open: EACCES: permission denied']);
  });
});
