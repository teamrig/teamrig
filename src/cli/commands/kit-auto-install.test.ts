import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { ProgramRequest, ProgramResult } from '../../core/program-runner.ts';
import { clientFileHash } from '../../exec/client-integrity.ts';
import { readKitAutoInstall, takeKitAutoInstalledNote } from '../../kit/kit-auto-install.ts';
import { attestedListName } from '../../kit/kit-attestation.ts';
import { channelListingArgs } from '../../kit/kit-release.ts';
import { kitCurrentPath } from '../../kit/kit-versions.ts';
import { restoreLogPath } from '../../restore/registry.ts';
import { CLI_PID, CliHarness, KIT, type RunOptions } from '../../testing/cli-harness.ts';
import { FakePathProbe } from '../../testing/fake-processes.ts';
import { writeKeptKitVersion, writeKitRelease } from '../../testing/kit-release.ts';
import { MemoryKitTree } from '../../testing/memory-kit-tree.ts';
import { EXIT } from '../runtime.ts';

const GIT = '/usr/bin/git';
const GH = '/usr/bin/gh';
const HEAD = 'a'.repeat(40);
const NEWER = '0.510.0';
const CURRENT = '0.509.0';
const CLONE = join(KIT, 'install', `kit-update-${CLI_PID}`);

function exited(code: number, stdout = '', stderr = ''): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr };
}

describe('teamrig kit auto-install (T6180)', () => {
  let kit: CliHarness;
  let asked: ProgramRequest[];
  let tag: string;

  /** git lists `tag` at the head of both channels and clones it; gh verifies the copied list as attested under its name. */
  async function program(request: ProgramRequest): Promise<ProgramResult> {
    asked.push(request);
    if (request.program === GH) {
      const list = kit.files.get(request.args[2] ?? '');
      if (list === undefined) return exited(1, '', 'no attestations found');
      return exited(0, JSON.stringify([{ verificationResult: { statement: { subject: [{ name: attestedListName(tag), digest: { sha256: clientFileHash(list) } }] } } }]));
    }
    const [first] = request.args;
    if (first === 'ls-remote') return exited(0, [`${HEAD}\trefs/heads/release`, `${HEAD}\trefs/heads/preview`, `${HEAD}\trefs/tags/v${tag}`].join('\n'));
    if (first === '-C') return exited(0, `${HEAD}\n`);
    if (request.args.includes('clone')) {
      await writeKitRelease(kit.files, join(CLONE, 'plugins', 'teamrig'), tag);
      return exited(0);
    }
    return exited(1, '', `unexpected git ${request.args.join(' ')}`);
  }

  /** As a session start's hidden child runs it: under an agent's environment. */
  function options(probe = new FakePathProbe({ files: [GIT, GH] })): RunOptions {
    return { kitTree: new MemoryKitTree(kit.files), program, probe, env: { PATH: '/usr/bin', CLAUDECODE: '1' } };
  }

  async function turnOn(...channel: string[]): Promise<void> {
    const on = await kit.run(['kit', 'auto-update', 'on', ...channel, '--yes'], { env: {} });
    assert.equal(on.code, EXIT.ok, on.stdout.join('\n'));
  }

  beforeEach(async () => {
    kit = new CliHarness();
    asked = [];
    tag = NEWER;
    await writeKeptKitVersion(kit.files, KIT, CURRENT);
    const use = await kit.run(['kit', 'use', '--latest', '--yes'], { kitTree: new MemoryKitTree(kit.files), env: {} });
    assert.equal(use.code, EXIT.ok, use.stdout.join('\n'));
  });

  it('checks nothing while auto-update is off', async () => {
    const result = await kit.run(['kit', 'auto-install'], options());
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['UNCHANGED auto-update is off: nothing checked']]);
    assert.deepEqual(asked, []);
  });

  it("installs the chosen channel's verified release under an agent's environment, records it for the next start and logs it", async () => {
    await turnOn('--channel', 'preview');
    const result = await kit.run(['kit', 'auto-install'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^WROTE current 0\.510\.0 \(was 0\.509\.0\): teamrig 0\.510\.0 \(github-release v0\.510\.0 a{40}\)$/u);
    assert.equal(kit.files.get(kitCurrentPath(KIT)), `${NEWER}\n`);
    assert.deepEqual(asked[0]?.args, channelListingArgs('preview'));
    assert.ok(asked.some((request) => request.program === GH), 'the attestation is always checked');
    assert.deepEqual((await readKitAutoInstall(kit.files, KIT)).installed, { version: NEWER, previous: CURRENT });
    assert.match(kit.files.get(restoreLogPath(KIT)) ?? '', /kit auto-install: installed 0\.510\.0 \(was 0\.509\.0\) from v0\.510\.0, attested sha256 [0-9a-f]{64}\n$/u);
    assert.match((await takeKitAutoInstalledNote(kit.files, KIT)) ?? '', /to go back: teamrig kit use 0\.509\.0$/u);
  });

  it('fails, never skipping the attestation, where no gh is on PATH', async () => {
    await turnOn();
    const result = await kit.run(['kit', 'auto-install'], options(new FakePathProbe({ files: [GIT] })));
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout[0] ?? '', /^FAILED teamrig kit auto-install: no gh program is on PATH, .*; nothing written$/u);
    assert.deepEqual(asked, []);
    assert.match(kit.files.get(restoreLogPath(KIT)) ?? '', /kit auto-install: failed: no gh program/u);
  });

  it('never moves current down, and records nothing at current', async () => {
    await turnOn();
    for (const older of ['0.508.0', CURRENT]) {
      tag = older;
      const result = await kit.run(['kit', 'auto-install'], options());
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.match(result.stdout[0] ?? '', /^UNCHANGED current 0\.509\.0 is at or past the stable channel's newest release /u);
    }
    assert.equal(kit.files.get(kitCurrentPath(KIT)), `${CURRENT}\n`);
    assert.equal((await readKitAutoInstall(kit.files, KIT)).installed, undefined);
  });

  it('leaves a kit use pin in place, and records no install', async () => {
    await turnOn();
    const pin = await kit.run(['kit', 'use', CURRENT, '--yes'], { kitTree: new MemoryKitTree(kit.files), env: {} });
    assert.equal(pin.code, EXIT.ok, pin.stdout.join('\n'));
    const result = await kit.run(['kit', 'auto-install'], options());
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.ok((result.stdout[0] ?? '').startsWith(`NOTE teamrig pinned at ${CURRENT}; `), result.stdout.join('\n'));
    assert.equal(kit.files.get(kitCurrentPath(KIT)), `${CURRENT}\n`);
    assert.equal((await readKitAutoInstall(kit.files, KIT)).installed, undefined);
  });
});
