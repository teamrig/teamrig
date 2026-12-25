import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { ProgramResult, ProgramRunner } from '../core/program-runner.ts';
import { ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { FAKE_POWERSHELL, FAKE_SYSTEM_ROOT, fakeWindowsHello } from '../testing/fake-windows-hello.ts';
import { describeOwnerProofContract } from '../testing/owner-proof-contract.ts';
import {
  WINDOWS_HELLO_SCRIPT,
  WINDOWS_HELLO_SCRIPT_SHA256,
  windowsHelloAnswerOf,
  windowsHelloOwnerProof,
} from './windows-hello.ts';

const DIGEST = 'a'.repeat(64);

describeOwnerProofContract('the Windows Hello adapter', (world) =>
  windowsHelloOwnerProof({ run: fakeWindowsHello(world).run, systemRoot: FAKE_SYSTEM_ROOT }),
);

/** A runner that answers every call with one result and counts the calls. */
function answering(result: ProgramResult): { readonly run: ProgramRunner; readonly calls: () => number } {
  let calls = 0;
  return {
    run: () => {
      calls += 1;
      return Promise.resolve(result);
    },
    calls: () => calls,
  };
}

function printed(stdout: string, code = 0): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr: '' };
}

describe('the Windows Hello script', () => {
  it('matches its pinned sha256', () => {
    assert.equal(createHash('sha256').update(WINDOWS_HELLO_SCRIPT, 'utf8').digest('hex'), WINDOWS_HELLO_SCRIPT_SHA256);
  });
});

describe('windowsHelloOwnerProof', () => {
  it('runs System32 PowerShell with no profile, the encoded pinned script and only the short environment', async () => {
    const hello = fakeWindowsHello(ownerProofWorld());
    const adapter = windowsHelloOwnerProof({ run: hello.run, systemRoot: `${FAKE_SYSTEM_ROOT}\\` });
    assert.equal((await adapter.enrol('teamrig-owner')).kind, 'enrolled');
    assert.equal((await adapter.sign('teamrig-owner', DIGEST)).kind, 'signed');
    const [enrol, sign] = hello.requests;
    assert.equal(enrol?.program, FAKE_POWERSHELL);
    assert.deepEqual(enrol?.args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand']);
    assert.equal(Buffer.from(enrol?.args[4] ?? '', 'base64').toString('utf16le'), WINDOWS_HELLO_SCRIPT);
    assert.equal(enrol?.input, undefined);
    assert.deepEqual(enrol?.env, {
      SystemRoot: FAKE_SYSTEM_ROOT,
      PSModulePath: `${FAKE_SYSTEM_ROOT}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
      TEAMRIG_PROOF_VERB: 'enrol',
      TEAMRIG_PROOF_KEY: 'teamrig-owner',
    });
    assert.deepEqual(sign?.env, {
      SystemRoot: FAKE_SYSTEM_ROOT,
      PSModulePath: `${FAKE_SYSTEM_ROOT}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
      TEAMRIG_PROOF_VERB: 'sign',
      TEAMRIG_PROOF_KEY: 'teamrig-owner',
      TEAMRIG_PROOF_DIGEST: DIGEST,
    });
  });

  it('pins the RSA key Windows Hello made as rsa-pkcs1-sha256', async () => {
    const adapter = windowsHelloOwnerProof({ run: fakeWindowsHello(ownerProofWorld()).run, systemRoot: FAKE_SYSTEM_ROOT });
    const outcome = await adapter.enrol('teamrig-owner');
    assert.equal(outcome.kind, 'enrolled');
    if (outcome.kind !== 'enrolled') return;
    assert.equal(outcome.key.keyId, 'teamrig-owner');
    assert.equal(outcome.key.algorithm, 'rsa-pkcs1-sha256');
    assert.match(outcome.key.publicKeyPem, /^-----BEGIN PUBLIC KEY-----/);
  });

  it('never runs a script off its pin', async () => {
    const runner = answering(printed('{"kind":"ready"}'));
    const adapter = windowsHelloOwnerProof({ run: runner.run, systemRoot: FAKE_SYSTEM_ROOT, script: `${WINDOWS_HELLO_SCRIPT}\n` });
    assert.equal((await adapter.readiness()).kind, 'unavailable');
    assert.equal((await adapter.enrol('teamrig-owner')).kind, 'unavailable');
    assert.equal((await adapter.sign('teamrig-owner', DIGEST)).kind, 'unavailable');
    assert.equal(runner.calls(), 0);
  });

  it('never runs when the Windows folder is unread or not a drive-letter folder', async () => {
    const runner = answering(printed('{"kind":"ready"}'));
    const roots = [undefined, '', 'Windows', '.\\Windows', '\\Windows', '\\\\srv\\share', '//srv/share', '\\\\?\\C:\\Windows', '\\\\.\\C:\\Windows'];
    for (const systemRoot of roots) {
      const adapter = windowsHelloOwnerProof({ run: runner.run, systemRoot });
      assert.equal((await adapter.readiness()).kind, 'unavailable', String(systemRoot));
    }
    assert.equal(runner.calls(), 0);
  });

  it('says why it is not ready or made no key, with the fix for each reason the person can mend', async () => {
    const mends: readonly (readonly [string, RegExp])[] = [
      ['Windows Hello is not set up for this account', /PIN in Settings > Accounts > Sign-in options/],
      ['Windows Hello did not make the key: CredentialAlreadyExists', /a key of that name already/],
      ['Windows Hello did not make the key: SecurityDeviceLocked', /restart Windows/],
    ];
    for (const [why, mend] of mends) {
      assert.ok(WINDOWS_HELLO_SCRIPT.includes(why.replace(/: \w+$/, ': ')), `the script says: ${why}`);
      const adapter = windowsHelloOwnerProof({ run: answering(printed(JSON.stringify({ kind: 'unavailable', why }))).run, systemRoot: FAKE_SYSTEM_ROOT });
      for (const outcome of [await adapter.readiness(), await adapter.enrol('teamrig-owner')]) {
        assert.ok(outcome.kind === 'unavailable');
        assert.equal(outcome.why, why);
        assert.match(outcome.fix ?? '', mend);
        assert.equal(outcome.keyTaken, why.endsWith('CredentialAlreadyExists') ? true : undefined);
      }
    }
  });

  it('names no fix for a reason the person cannot mend, nor for an answer out of turn', async () => {
    const failed = windowsHelloOwnerProof({ run: answering(printed('{"kind":"unavailable","why":"the Windows Hello script failed"}')).run, systemRoot: FAKE_SYSTEM_ROOT });
    assert.deepEqual(await failed.readiness(), { kind: 'unavailable', why: 'the Windows Hello script failed' });
    const odd = windowsHelloOwnerProof({ run: answering(printed('{"kind":"declined"}')).run, systemRoot: FAKE_SYSTEM_ROOT });
    assert.deepEqual(await odd.readiness(), { kind: 'unavailable', why: 'the Windows Hello script answered declined to whether it is ready' });
  });

  it('never runs for a key name out of form, nor a sign of a digest out of form', async () => {
    const runner = answering(printed('{"kind":"ready"}'));
    const adapter = windowsHelloOwnerProof({ run: runner.run, systemRoot: FAKE_SYSTEM_ROOT });
    for (const name of ['', 'a b', 'a'.repeat(65), 'key;rm', 'key\n', 'kéy']) {
      assert.equal((await adapter.enrol(name)).kind, 'unavailable', name);
      assert.equal((await adapter.sign(name, DIGEST)).kind, 'unavailable', name);
    }
    assert.equal((await adapter.sign('teamrig-owner', 'A'.repeat(64))).kind, 'unavailable');
    assert.equal(runner.calls(), 0);
  });

  it('answers unavailable for output that is not one JSON line of a known answer', async () => {
    const outputs = [
      '',
      'not json',
      '{"kind":"ready"}\n{"kind":"ready"}',
      '[]',
      '"ready"',
      '{"kind":"maybe"}',
      '{"kind":"unavailable"}',
      '{"kind":"signed","signature":"not base64!"}',
      '{"kind":"signed","signature":"abc"}',
      '{"kind":"enrolled","publicKey":7}',
    ];
    for (const stdout of outputs) {
      const adapter = windowsHelloOwnerProof({ run: answering(printed(stdout)).run, systemRoot: FAKE_SYSTEM_ROOT });
      assert.equal((await adapter.sign('teamrig-owner', DIGEST)).kind, 'unavailable', stdout);
      assert.equal((await adapter.enrol('teamrig-owner')).kind, 'unavailable', stdout);
    }
  });

  it('answers unavailable for a run that exits non-zero, ends on a signal, or cannot start', async () => {
    const signed = '{"kind":"signed","signature":"AAAA"}';
    const runners: ProgramRunner[] = [
      answering(printed(signed, 1)).run,
      answering({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: signed, stderr: '' }).run,
      () => Promise.reject(new Error('spawn ENOENT')),
    ];
    for (const run of runners) {
      const adapter = windowsHelloOwnerProof({ run, systemRoot: FAKE_SYSTEM_ROOT });
      assert.equal((await adapter.sign('teamrig-owner', DIGEST)).kind, 'unavailable');
      assert.equal((await adapter.readiness()).kind, 'unavailable');
    }
  });

  it('answers unavailable for an answer of the wrong kind for its verb', async () => {
    const adapter = windowsHelloOwnerProof({ run: answering(printed('{"kind":"ready"}')).run, systemRoot: FAKE_SYSTEM_ROOT });
    assert.equal((await adapter.enrol('teamrig-owner')).kind, 'unavailable');
    assert.equal((await adapter.sign('teamrig-owner', DIGEST)).kind, 'unavailable');
  });

  it('never pins a public key that does not read, nor an RSA key under the pin floor', async () => {
    const unreadable = windowsHelloOwnerProof({
      run: answering(printed('{"kind":"enrolled","publicKey":"AAAA"}')).run,
      systemRoot: FAKE_SYSTEM_ROOT,
    });
    assert.equal((await unreadable.enrol('teamrig-owner')).kind, 'unavailable');

    const hello = fakeWindowsHello(ownerProofWorld());
    hello.modulusLength = 1024;
    const short = await windowsHelloOwnerProof({ run: hello.run, systemRoot: FAKE_SYSTEM_ROOT }).enrol('teamrig-owner');
    assert.equal(short.kind, 'unavailable');
    if (short.kind === 'unavailable') assert.match(short.why, /cannot pin/);
  });

  it('never replaces a key of the same name at a second enrolment', async () => {
    const world = ownerProofWorld();
    const adapter = windowsHelloOwnerProof({ run: fakeWindowsHello(world).run, systemRoot: FAKE_SYSTEM_ROOT });
    assert.equal((await adapter.enrol('teamrig-owner')).kind, 'enrolled');
    assert.equal((await adapter.enrol('teamrig-owner')).kind, 'unavailable');
    assert.deepEqual(world.prompts, ['enrol teamrig-owner']);
  });
});

describe('windowsHelloAnswerOf', () => {
  it('reads each answer the script prints, with a CRLF end', () => {
    assert.deepEqual(windowsHelloAnswerOf('{"kind":"ready"}\r\n'), { kind: 'ready' });
    assert.deepEqual(windowsHelloAnswerOf('{"kind":"declined"}'), { kind: 'declined' });
    assert.deepEqual(windowsHelloAnswerOf('{"kind":"unavailable","why":"no"}'), { kind: 'unavailable', why: 'no' });
    assert.deepEqual(windowsHelloAnswerOf('{"kind":"enrolled","publicKey":"AAAA"}'), { kind: 'enrolled', publicKey: 'AAAA' });
    assert.deepEqual(windowsHelloAnswerOf('{"kind":"signed","signature":"AA=="}'), { kind: 'signed', signature: 'AA==' });
  });
});
