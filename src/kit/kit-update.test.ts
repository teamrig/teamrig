import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ProgramRequest, ProgramResult } from '../core/program-runner.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { writeKeptKitVersion, writeKitRelease } from '../testing/kit-release.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { MemoryKitTree } from '../testing/memory-kit-tree.ts';
import { channelListingArgs } from './kit-release.ts';
import { applyKitUpdate, findKitUpdate, kitUpdateCloneFolder, releaseOrder, type KitUpdatePorts } from './kit-update.ts';
import { readKitCurrent, useKitVersion } from './kit-versions.ts';

const KIT = join('home', '.teamrig');
const GIT = '/usr/bin/git';
const HEAD = 'a'.repeat(40);
const CURRENT = '0.509.0';
const NEWER = '0.510.0';
const PID = 4242;
const CLONE = kitUpdateCloneFolder(KIT, PID);

function exited(code: number, stdout = '', stderr = ''): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr };
}

/** A git whose listing names `tag` at the release branch's head, and whose clone writes that release's plugin folder. */
function gitFake(files: MemoryFiles, tag: string, asked: ProgramRequest[], cloneFails = false) {
  return async (request: ProgramRequest): Promise<ProgramResult> => {
    asked.push(request);
    const [first] = request.args;
    if (first === 'ls-remote') return exited(0, `${HEAD}\trefs/heads/release\n${HEAD}\trefs/tags/v${tag}`);
    if (first === '-C') return exited(0, `${HEAD}\n`);
    if (request.args.includes('clone')) {
      if (cloneFails) return exited(128, '', 'fatal: unable to access');
      await writeKitRelease(files, join(CLONE, 'plugins', 'teamrig'), tag);
      return exited(0);
    }
    return exited(1, '', `unexpected git ${request.args.join(' ')}`);
  };
}

async function keptCurrent(files: MemoryFiles): Promise<void> {
  await writeKeptKitVersion(files, KIT, CURRENT);
  const used = await useKitVersion({ files, kitHome: KIT, lock: new InlineMutex() }, { kind: 'latest' });
  assert.equal(used.kind, 'moved');
}

describe('releaseOrder', () => {
  it('orders release versions, and reads one that does not parse as after', () => {
    assert.ok(releaseOrder('0.510.0', '0.509.9') > 0);
    assert.equal(releaseOrder('0.510.0', '0.510.0'), 0);
    assert.ok(releaseOrder('0.9.0', '0.10.0') < 0);
    assert.ok(releaseOrder('next', '0.510.0') > 0);
  });
});

describe('findKitUpdate', () => {
  it("weighs the channel's newest release against current: newer, the same, older, or none current", async () => {
    const files = new MemoryFiles();
    const asked: ProgramRequest[] = [];
    const find = (tag: string) => findKitUpdate({ git: { git: GIT, run: gitFake(files, tag, asked) }, files, kitHome: KIT }, 'stable');
    assert.deepEqual(await find(NEWER), { kind: 'newer', release: { tag: `v${NEWER}`, commit: HEAD, version: NEWER }, current: undefined });
    await keptCurrent(files);
    assert.equal((await find(NEWER)).kind, 'newer');
    assert.equal((await find(CURRENT)).kind, 'current');
    assert.deepEqual(await find('0.508.0'), { kind: 'older', release: { tag: 'v0.508.0', commit: HEAD, version: '0.508.0' }, current: CURRENT });
    assert.deepEqual(asked[0]?.args, channelListingArgs('release'));
  });

  it('fails with why when git cannot list the channel', async () => {
    const files = new MemoryFiles();
    const found = await findKitUpdate({ git: { git: GIT, run: async () => exited(128, '', 'fatal: offline') }, files, kitHome: KIT }, 'stable');
    assert.equal(found.kind, 'failed');
  });
});

describe('applyKitUpdate', () => {
  function ports(files: MemoryFiles, run: KitUpdatePorts['run']): KitUpdatePorts {
    return { git: { git: GIT, run }, gh: undefined, run, files, tree: new MemoryKitTree(files), kitHome: KIT, pid: PID, lock: new InlineMutex() };
  }
  const release = { tag: `v${NEWER}`, commit: HEAD, version: NEWER };

  it('installs the cloned release as current with its tag as the source, and removes the clone', async () => {
    const files = new MemoryFiles();
    await keptCurrent(files);
    const applied = await applyKitUpdate(ports(files, gitFake(files, NEWER, [])), release);
    assert.equal(applied.kind, 'applied');
    assert.equal(applied.kind === 'applied' ? applied.outcome.kind : undefined, 'installed');
    assert.equal(applied.kind === 'applied' ? applied.sha256 : 'checked', undefined);
    assert.deepEqual((await readKitCurrent(files, KIT))?.source, { kind: 'github-release', tag: `v${NEWER}`, commit: HEAD });
    assert.deepEqual(await files.list(CLONE), []);
  });

  it('fails and leaves current where it was when the clone fails', async () => {
    const files = new MemoryFiles();
    await keptCurrent(files);
    const applied = await applyKitUpdate(ports(files, gitFake(files, NEWER, [], true)), release);
    assert.equal(applied.kind, 'failed');
    assert.equal((await readKitCurrent(files, KIT))?.version, CURRENT);
  });
});
