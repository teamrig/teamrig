import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { hostOf } from '../cli/host.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import { portIfSupported } from '../ports/host/unsupported.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import { HOOKLESS_MS } from '../restore/hookless.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import { CliHarness, KIT, TEAM, USER_HOME } from '../testing/cli-harness.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { replyLine, transcript } from '../testing/transcript-lines.ts';
import { hooksOffReads, hooksOffShown, type HooksOffSources } from './hooks-off-read.ts';

const TAB = '0123abcd-0000-4000-8000-0000000000c1';
const TAB_TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${TAB}.jsonl`);

/** The tab's restore entry, its hooks' last write `hookAgo` before the harness's clock. */
async function writeTab(kit: CliHarness, hookAgo: number): Promise<void> {
  const at = kit.clock.now() - hookAgo;
  const entry: RestoreEntry = {
    hostSession: TAB,
    projectDir: '/work/app',
    transcriptPath: TAB_TRANSCRIPT,
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: 7000,
    team: undefined,
    session: undefined,
    state: 'working',
    createdAt: at,
    updatedAt: at,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
  };
  await new RestoreRegistry(kit.files, restoreSessionsDir(KIT)).write(entry);
}

/** The tab's transcript, one main-thread reply `replyAgo` before the harness's clock, the file changed then. */
function tabTranscript(kit: CliHarness, replyAgo: number): MemoryTranscripts {
  const at = kit.clock.now() - replyAgo;
  return new MemoryTranscripts({ [TAB_TRANSCRIPT]: transcript([replyLine({ at: new Date(at).toISOString(), usage: { output: 1 } })]) }, at);
}

function sources(kit: CliHarness, transcripts: MemoryTranscripts, withReader = true): HooksOffSources {
  return { files: kit.files, kitHome: KIT, transcripts, reader: withReader ? portIfSupported(hostOf(kit.runtime()).transcripts) : undefined };
}

describe('hooksOffReads and hooksOffShown (T7631)', () => {
  it("reads the kit home's restore entry and the host's transcript: a reply long past the last hook is hooks off", async () => {
    const kit = new CliHarness(TEAM);
    await writeTab(kit, 2 * HOOKLESS_MS);
    const warned: string[] = [];
    const reads = hooksOffReads(sources(kit, tabTranscript(kit, MS_PER_MINUTE)));
    assert.equal(await hooksOffShown(reads, (line) => warned.push(line), TAB, undefined, kit.clock.now()), true);
    assert.deepEqual(warned, []);
  });

  it('is false with a fresh hook, and on a host with no transcript reader, which finds no reply', async () => {
    const kit = new CliHarness(TEAM);
    await writeTab(kit, MS_PER_MINUTE);
    assert.equal(await hooksOffShown(hooksOffReads(sources(kit, tabTranscript(kit, 0))), () => {}, TAB, undefined, kit.clock.now()), false);
    await writeTab(kit, 2 * HOOKLESS_MS);
    assert.equal(await hooksOffShown(hooksOffReads(sources(kit, tabTranscript(kit, 0), false)), () => {}, TAB, undefined, kit.clock.now()), false);
  });

  it('tells a read that failed and answers false, as for a session id no file may be named by', async () => {
    const kit = new CliHarness(TEAM);
    const warned: string[] = [];
    assert.equal(await hooksOffShown(hooksOffReads(sources(kit, new MemoryTranscripts())), (line) => warned.push(line), '../escape', undefined, kit.clock.now()), false);
    assert.deepEqual(warned, [`teamrig statusline: whether the session's hooks run was not read: "../escape" is not a host session id`]);
  });
});
