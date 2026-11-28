import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { ProgramRequest, ProgramResult, ProgramRunner } from '../core/program-runner.ts';
import { WINDOWS_HELLO_SCRIPT_SHA256 } from '../owner-proof/windows-hello.ts';
import type { OwnerProofWorld } from './fake-owner-proof.ts';

export const FAKE_SYSTEM_ROOT = 'C:\\Windows';
export const FAKE_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

/** A fake Windows Hello: the runner the adapter calls, each request it got, and the RSA keys it made by name. */
export interface FakeWindowsHello {
  readonly run: ProgramRunner;
  readonly requests: ProgramRequest[];
  /** The RSA modulus a new key gets; a spec sets it small to prove a short key is never pinned. */
  modulusLength: number;
}

function answer(value: Readonly<Record<string, string>>): ProgramResult {
  return { end: { kind: 'exited', code: 0 }, stdout: `${JSON.stringify(value)}\r\n`, stderr: '' };
}

const refused: ProgramResult = { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'not the pinned call' };

/** The script an -EncodedCommand call carries, or undefined when the call is not that shape. */
function encodedScript(args: readonly string[]): string | undefined {
  const [noProfile, nonInteractive, noLogo, encoded, base64, ...rest] = args;
  const shape = noProfile === '-NoProfile' && nonInteractive === '-NonInteractive' && noLogo === '-NoLogo' && encoded === '-EncodedCommand';
  return shape && base64 !== undefined && rest.length === 0 ? Buffer.from(base64, 'base64').toString('utf16le') : undefined;
}

/**
 * Plays Windows PowerShell running the pinned Windows Hello script over the world's owner: it answers only the call
 * from System32 with the pinned script's bytes and the short environment, records a prompt for each gesture it asks,
 * and signs RSASSA-PKCS1-v1_5 over SHA-256 of the digest bytes, as KeyCredential.RequestSignAsync does.
 */
export function fakeWindowsHello(world: OwnerProofWorld): FakeWindowsHello {
  const keys = new Map<string, KeyObject>();
  const requests: ProgramRequest[] = [];
  const hello: FakeWindowsHello = {
    requests,
    modulusLength: 2048,
    run: (request) => {
      requests.push(request);
      const script = encodedScript(request.args);
      const env = request.env ?? {};
      const pinned = script !== undefined && createHash('sha256').update(script, 'utf8').digest('hex') === WINDOWS_HELLO_SCRIPT_SHA256;
      if (request.program !== FAKE_POWERSHELL || !pinned || env['SystemRoot'] !== FAKE_SYSTEM_ROOT) return Promise.resolve(refused);
      const verb = env['TEAMRIG_PROOF_VERB'];
      const name = env['TEAMRIG_PROOF_KEY'] ?? '';
      const digest = env['TEAMRIG_PROOF_DIGEST'] ?? '';
      if (!world.ready) return Promise.resolve(answer({ kind: 'unavailable', why: 'Windows Hello is not set up for this account' }));
      if (verb === 'available') return Promise.resolve(answer({ kind: 'ready' }));
      if (verb === 'enrol') {
        if (keys.has(name)) return Promise.resolve(answer({ kind: 'unavailable', why: 'Windows Hello did not make the key: CredentialAlreadyExists' }));
        world.prompts.push(`enrol ${name}`);
        if (world.gesture === 'decline') return Promise.resolve(answer({ kind: 'declined' }));
        const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: hello.modulusLength });
        keys.set(name, privateKey);
        return Promise.resolve(answer({ kind: 'enrolled', publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }));
      }
      if (verb !== 'sign') return Promise.resolve(answer({ kind: 'unavailable', why: 'unknown verb' }));
      const key = keys.get(name);
      if (key === undefined) return Promise.resolve(answer({ kind: 'unavailable', why: 'Windows Hello holds no key it can open by that name: NotFound' }));
      world.prompts.push(digest);
      if (world.gesture === 'decline') return Promise.resolve(answer({ kind: 'declined' }));
      return Promise.resolve(answer({ kind: 'signed', signature: sign('sha256', Buffer.from(digest, 'hex'), key).toString('base64') }));
    },
  };
  return hello;
}
