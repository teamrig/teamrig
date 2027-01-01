import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GIT_CHECKOUT } from '../exec/binding.ts';
import { PACKAGES_NOT_INSTALLED } from '../overlay/overlay-ports.ts';
import {
  loadChatWebhook,
  loadCheckoutProbe,
  loadExecSpawner,
  loadHookRunner,
  loadHttpClient,
  loadInstallMark,
  loadMarkExecutable,
  loadOverlayPackages,
  loadOwnerProof,
  loadPrivateFolder,
  loadReleaseAttestations,
  loadReleaseVerifier,
  loadRuntimeProbe,
  loadStepRunner,
  loadTerminalHosts,
  loadTerminalPrograms,
  nodeDeferredPorts,
  type NodeProcessFacts,
  userIdOf,
} from './node-deferred-ports.ts';

/** A user home with no kit installed in it, so nothing a loader builds finds an install to act on. */
const userHome = mkdtempSync(join(tmpdir(), 'teamrig-deferred-home-'));
after(() => rmSync(userHome, { recursive: true, force: true }));

/** Facts on a platform whose adapters run nothing when built: the spec checks each port's shape, never a process. */
function factsOn(platform: NodeJS.Platform, uid?: number): NodeProcessFacts {
  return { env: {}, userHome, platform, pid: 4242, execPath: process.execPath, version: process.version, uid };
}

describe('the node adapters of the few-command ports, each built by its loader (T7036)', () => {
  it('loads the overlay packages from the kit home, which holds no install here', async () => {
    const packages = await loadOverlayPackages(factsOn('linux'));
    assert.deepEqual(await packages(), PACKAGES_NOT_INSTALLED);
  });

  it('loads the step, hook and exec runners', async () => {
    assert.equal(typeof (await loadStepRunner(factsOn('linux'))).run, 'function');
    assert.equal(typeof (await loadHookRunner(factsOn('linux'))).run, 'function');
    assert.equal(typeof (await loadExecSpawner(factsOn('linux'))).run, 'function');
  });

  it('loads the terminal programs staged under the kit home', async () => {
    const programs = await loadTerminalPrograms(factsOn('linux'));
    assert.equal(typeof programs.stage, 'function');
    assert.equal(typeof programs.run, 'function');
  });

  it('loads the terminal host pins, which find a pin whose file is gone and keep a missing copy folder as it is', async () => {
    const hosts = await loadTerminalHosts(factsOn('linux'));
    const found = await hosts.found({ path: join(userHome, 'no-such-host'), sha256: 'a'.repeat(64), args: [] });
    assert.equal(found.kind, 'refused');
    assert.equal(await hosts.prune(join(userHome, 'no-such-copies'), new Set()), undefined);
  });

  it('loads the HTTP client, the webhook and the release checks', async () => {
    assert.equal(typeof (await loadHttpClient()).send, 'function');
    assert.equal(typeof (await loadChatWebhook()).post, 'function');
    assert.equal(typeof (await loadReleaseVerifier()), 'function');
    assert.equal(typeof (await loadReleaseAttestations()).bundlesOf, 'function');
  });

  it('loads a mark that leaves a file as it is on Windows, and both install mark steps', async () => {
    const mark = await loadMarkExecutable(factsOn('win32'));
    assert.equal(await mark(join(userHome, 'no-such-file')), undefined);
    const installMark = await loadInstallMark(factsOn('win32'));
    assert.equal(typeof installMark.lift, 'function');
    assert.equal(typeof installMark.set, 'function');
  });

  it('loads a private folder that leaves a folder as it is on Windows and where no user id is given', async () => {
    for (const facts of [factsOn('win32', 501), factsOn('linux')]) {
      assert.deepEqual((await (await loadPrivateFolder(facts)).ensure(userHome)).outcome, { kind: 'not-posix', path: userHome });
    }
  });

  it('loads git as the checkout probe, and the runtime probe of the given Node.js', async () => {
    assert.equal(await loadCheckoutProbe(), GIT_CHECKOUT);
    const runtime = await loadRuntimeProbe(factsOn('linux'));
    assert.equal(typeof runtime.path, 'function');
    assert.equal(typeof runtime.current, 'function');
  });

  it('loads owner proof adapters that prove nothing off Windows', async () => {
    const adapter = (await loadOwnerProof(factsOn('linux')))('windows-hello');
    assert.equal(adapter.id, 'windows-hello');
    assert.equal((await adapter.readiness()).kind, 'unavailable');
  });
});

describe('nodeDeferredPorts (T7036)', () => {
  it('builds every port, and a call reaches the adapter its loader builds', async () => {
    const ports = nodeDeferredPorts(factsOn('win32'));
    assert.deepEqual(await ports.overlayPackages(), PACKAGES_NOT_INSTALLED);
    assert.equal(await ports.markExecutable(join(userHome, 'no-such-file')), undefined);
    assert.equal((await ports.ownerProof('none').readiness()).kind, 'unavailable');
    for (const port of [ports.steps, ports.hooks, ports.exec.spawner]) assert.equal(typeof port.run, 'function');
    assert.equal(typeof ports.terminalPrograms.stage, 'function');
    assert.equal((await ports.terminalHosts.found({ path: join(userHome, 'no-such-host'), sha256: 'a'.repeat(64), args: [] })).kind, 'refused');
    assert.equal(typeof ports.http.send, 'function');
    assert.equal(typeof ports.releaseVerifier, 'function');
    assert.equal(typeof ports.releaseAttestations.bundlesOf, 'function');
    assert.equal(typeof ports.installMark.set, 'function');
    assert.deepEqual((await ports.privateFolder.ensure(userHome)).outcome, { kind: 'not-posix', path: userHome });
    assert.equal(typeof ports.exec.checkout.head, 'function');
    assert.equal(typeof ports.exec.runtime.current, 'function');
    assert.equal(typeof ports.webhook.post, 'function');
  });
});

describe('userIdOf (T7239)', () => {
  it('gives the POSIX id a process has, and undefined where it has none, as on Windows', () => {
    assert.equal(userIdOf({ getuid: () => 501 }), 501);
    assert.equal(userIdOf({}), undefined);
  });
});
