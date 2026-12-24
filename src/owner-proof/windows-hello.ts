import { createHash, createPublicKey } from 'node:crypto';
import { win32 } from 'node:path';
import type { ProgramRequest, ProgramRunner } from '../core/program-runner.ts';
import { isHex64 } from './challenge-shape.ts';
import { pinKeyProblem } from './pin.ts';
import type { EnrolOutcome, OwnerProofAdapter, OwnerProofReadiness, OwnerProofUnavailable, SignOutcome } from './port.ts';
import { driveFolderProblem } from './system-root.ts';

/**
 * The one script the Windows Hello adapter runs (T4758 security read, C5). It reads its verb, key name and digest only
 * from the environment, checks each again before any prompt, and prints one JSON line. Windows Hello's
 * KeyCredentialManager keeps the key (TPM-held where the machine has one) and signs RSASSA-PKCS1-v1_5 over SHA-256 of
 * the 32 digest bytes, which is what verifyProof checks for an `rsa-pkcs1-sha256` pin. OpenAsync shows no prompt, so a
 * key it never made answers unavailable with none; RequestCreateAsync and RequestSignAsync are the owner's gestures.
 * An enrolment never replaces a key of the same name: a lost or rotated key is the owner's audited hand step.
 */
export const WINDOWS_HELLO_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'function Write-Answer([hashtable]$answer) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $answer -Compress)) }',
  "function Write-Unavailable([string]$why) { Write-Answer @{ kind = 'unavailable'; why = $why } }",
  'try {',
  '  $verb = $env:TEAMRIG_PROOF_VERB',
  '  $name = $env:TEAMRIG_PROOF_KEY',
  '  $digest = $env:TEAMRIG_PROOF_DIGEST',
  "  if ($verb -cnotmatch '\\A(available|enrol|sign)\\z') { Write-Unavailable 'unknown verb'; exit 0 }",
  "  if ($verb -ne 'available' -and $name -cnotmatch '\\A[A-Za-z0-9._-]{1,64}\\z') { Write-Unavailable 'the key name is not in form'; exit 0 }",
  "  if ($verb -eq 'sign' -and $digest -cnotmatch '\\A[0-9a-f]{64}\\z') { Write-Unavailable 'the challenge is not 64 lowercase hex digits'; exit 0 }",
  '  Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '  $null = [Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType = WindowsRuntime]',
  '  $null = [Windows.Security.Cryptography.CryptographicBuffer, Windows.Security.Cryptography, ContentType = WindowsRuntime]',
  "  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  '  function Wait-Operation($operation, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); [void]$task.Wait(-1); $task.Result }',
  '  $manager = [Windows.Security.Credentials.KeyCredentialManager]',
  '  if (-not (Wait-Operation ($manager::IsSupportedAsync()) ([bool]))) { Write-Unavailable "Windows Hello is not set up for this account"; exit 0 }',
  "  if ($verb -eq 'available') { Write-Answer @{ kind = 'ready' }; exit 0 }",
  '  $retrieval = [Windows.Security.Credentials.KeyCredentialRetrievalResult]',
  "  if ($verb -eq 'enrol') {",
  '    $made = Wait-Operation ($manager::RequestCreateAsync($name, [Windows.Security.Credentials.KeyCredentialCreationOption]::FailIfExists)) $retrieval',
  "    $status = [string]$made.Status",
  "    if ($status -eq 'Success') {",
  '      $spki = $made.Credential.RetrievePublicKey([Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType]::X509SubjectPublicKeyInfo)',
  "      Write-Answer @{ kind = 'enrolled'; publicKey = [Windows.Security.Cryptography.CryptographicBuffer]::EncodeToBase64String($spki) }; exit 0",
  '    }',
  "    if ($status -eq 'UserCanceled' -or $status -eq 'UserPrefersPassword') { Write-Answer @{ kind = 'declined' }; exit 0 }",
  '    Write-Unavailable "Windows Hello did not make the key: $status"; exit 0',
  '  }',
  '  $opened = Wait-Operation ($manager::OpenAsync($name)) $retrieval',
  "  if ([string]$opened.Status -ne 'Success') { Write-Unavailable \"Windows Hello holds no key it can open by that name: $($opened.Status)\"; exit 0 }",
  '  $data = [Windows.Security.Cryptography.CryptographicBuffer]::DecodeFromHexString($digest)',
  '  $signed = Wait-Operation ($opened.Credential.RequestSignAsync($data)) ([Windows.Security.Credentials.KeyCredentialOperationResult])',
  '  $status = [string]$signed.Status',
  "  if ($status -eq 'Success') { Write-Answer @{ kind = 'signed'; signature = [Windows.Security.Cryptography.CryptographicBuffer]::EncodeToBase64String($signed.Result) }; exit 0 }",
  "  if ($status -eq 'UserCanceled' -or $status -eq 'UserPrefersPassword') { Write-Answer @{ kind = 'declined' }; exit 0 }",
  '  Write-Unavailable "Windows Hello did not sign: $status"',
  '} catch {',
  "  Write-Unavailable 'the Windows Hello script failed'",
  '}',
].join('\n');

/**
 * The SHA-256 of WINDOWS_HELLO_SCRIPT's UTF-8 bytes as the security reviewer read them. A change to the script changes
 * this pin in the same commit, and so asks for the reviewer's audit again; a script that no longer matches its pin is
 * never run.
 */
export const WINDOWS_HELLO_SCRIPT_SHA256 = '4ecdb19af5594697a5b32510a83f8858c456596b54179955399ce4ae249e2d34';

/** How long one run may take: a signature waits for the owner's gesture, which the challenge's own life bounds too. */
export const WINDOWS_HELLO_TIMEOUT_MS = 300_000;

/** The most one run may print, stdout and stderr together: one JSON line holding an RSA key or signature. */
export const WINDOWS_HELLO_MAX_BYTES = 16_384;

const KEY_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface WindowsHelloPorts {
  /** Runs PowerShell with no shell; the caller gives it WINDOWS_HELLO_TIMEOUT_MS and WINDOWS_HELLO_MAX_BYTES. */
  readonly run: ProgramRunner;
  /**
   * The Windows folder, a drive-letter folder read from a source the environment cannot set (systemRootOfLoadedModules);
   * PowerShell is taken from it, never from PATH. Undefined when it could not be read: the adapter is then unavailable.
   */
  readonly systemRoot: string | undefined;
  /** The script it runs; only a spec passes another, to prove a script off its pin is never run. */
  readonly script?: string;
}

type Verb = 'available' | 'enrol' | 'sign';

/** One answer the script printed, read from its one JSON line. */
type Answer =
  | { readonly kind: 'ready' }
  | { readonly kind: 'enrolled'; readonly publicKey: string }
  | { readonly kind: 'signed'; readonly signature: string }
  | { readonly kind: 'declined' }
  | { readonly kind: 'unavailable'; readonly why: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function base64Of(value: unknown): string | undefined {
  return typeof value === 'string' && value.length % 4 === 0 && BASE64.test(value) ? value : undefined;
}

/** The answer one line of the script's output holds, or undefined for anything else. */
export function windowsHelloAnswerOf(stdout: string): Answer | undefined {
  const lines = stdout.split(/\r?\n/).filter((line) => line !== '');
  const [line, ...rest] = lines;
  if (line === undefined || rest.length > 0) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  switch (value['kind']) {
    case 'ready':
      return { kind: 'ready' };
    case 'declined':
      return { kind: 'declined' };
    case 'unavailable':
      return typeof value['why'] === 'string' ? { kind: 'unavailable', why: value['why'] } : undefined;
    case 'enrolled': {
      const publicKey = base64Of(value['publicKey']);
      return publicKey === undefined ? undefined : { kind: 'enrolled', publicKey };
    }
    case 'signed': {
      const signature = base64Of(value['signature']);
      return signature === undefined ? undefined : { kind: 'signed', signature };
    }
    default:
      return undefined;
  }
}

function unavailable(why: string): { readonly kind: 'unavailable'; readonly why: string } {
  return { kind: 'unavailable', why };
}

/**
 * What the person does about each reason the script gives that they can mend, by the script's own words. A reason not
 * listed (a script that failed or answered out of form) has no fix to name.
 */
const FIXES: ReadonlyMap<string, Pick<OwnerProofUnavailable, 'fix' | 'keyTaken'>> = new Map([
  ['Windows Hello is not set up for this account', { fix: 'set a Windows Hello PIN in Settings > Accounts > Sign-in options' }],
  ['Windows Hello did not make the key: CredentialAlreadyExists', { fix: 'Windows holds a key of that name already, so make one of another name', keyTaken: true }],
  ['Windows Hello did not make the key: SecurityDeviceLocked', { fix: 'restart Windows, as its security chip is locked after wrong PINs' }],
]);

/** An unavailable answer with the fix its reason has, if any. */
function withFix(answer: { readonly kind: 'unavailable'; readonly why: string }): OwnerProofUnavailable {
  return { ...answer, ...FIXES.get(answer.why) };
}

/** The PEM a pin keeps for the DER SubjectPublicKeyInfo Windows Hello answered, or why it cannot be pinned. */
function pemOf(spkiBase64: string): string | { readonly why: string } {
  let pem: string;
  try {
    pem = createPublicKey({ key: Buffer.from(spkiBase64, 'base64'), format: 'der', type: 'spki' }).export({ type: 'spki', format: 'pem' }).toString();
  } catch {
    return { why: 'Windows Hello answered a public key that does not read' };
  }
  const problem = pinKeyProblem(pem, 'rsa-pkcs1-sha256');
  return problem === undefined ? pem : { why: `Windows Hello answered a key teamrig cannot pin: ${problem}` };
}

/**
 * The owner's proof adapter on Windows Hello (T4758 plan, security read C5). Windows PowerShell 5.1 runs from its
 * absolute System32 path with no profile, no prompts of its own and a short environment (SystemRoot, PSModulePath
 * reset to System32's modules, and the three values the script reads). The script's bytes are checked against their
 * pin before each run; the key name and the digest are checked here and again in the script, so nothing but those
 * forms reaches a prompt. Its output is one JSON line; anything else, a run that does not exit 0, or one that cannot
 * start, answers unavailable.
 */
export function windowsHelloOwnerProof(ports: WindowsHelloPorts): OwnerProofAdapter {
  const script = ports.script ?? WINDOWS_HELLO_SCRIPT;
  const root = (ports.systemRoot ?? '').replace(/[\\/]+$/u, '');
  const rootProblem = ports.systemRoot === undefined ? 'it could not be read' : driveFolderProblem(root);
  const program = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  const ask = async (verb: Verb, keyId?: string, digestHex?: string): Promise<Answer> => {
    if (rootProblem !== undefined) return unavailable(`the Windows folder PowerShell is taken from is not in form: ${rootProblem}`);
    if (createHash('sha256').update(script, 'utf8').digest('hex') !== WINDOWS_HELLO_SCRIPT_SHA256) {
      return unavailable('the Windows Hello script does not match its pinned sha256');
    }
    const request: ProgramRequest = {
      program,
      args: ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      env: {
        SystemRoot: root,
        PSModulePath: win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'),
        TEAMRIG_PROOF_VERB: verb,
        ...(keyId === undefined ? {} : { TEAMRIG_PROOF_KEY: keyId }),
        ...(digestHex === undefined ? {} : { TEAMRIG_PROOF_DIGEST: digestHex }),
      },
    };
    let stdout: string;
    try {
      const result = await ports.run(request);
      if (result.end.kind !== 'exited' || result.end.code !== 0) return unavailable('the Windows Hello script did not end cleanly');
      stdout = result.stdout;
    } catch {
      return unavailable('the Windows Hello script could not run');
    }
    return windowsHelloAnswerOf(stdout) ?? unavailable('the Windows Hello script answered something other than one JSON line');
  };

  return {
    id: 'windows-hello',
    readiness: async (): Promise<OwnerProofReadiness> => {
      const answer = await ask('available');
      if (answer.kind === 'ready') return answer;
      return answer.kind === 'unavailable' ? withFix(answer) : unavailable(`the Windows Hello script answered ${answer.kind} to whether it is ready`);
    },
    enrol: async (keyId): Promise<EnrolOutcome> => {
      if (!KEY_NAME.test(keyId)) return unavailable('the key name is not in form');
      const answer = await ask('enrol', keyId);
      if (answer.kind === 'declined') return answer;
      if (answer.kind === 'unavailable') return withFix(answer);
      if (answer.kind !== 'enrolled') return unavailable(`the Windows Hello script answered ${answer.kind} to an enrolment`);
      const pem = pemOf(answer.publicKey);
      if (typeof pem !== 'string') return unavailable(pem.why);
      return { kind: 'enrolled', key: { keyId, algorithm: 'rsa-pkcs1-sha256', publicKeyPem: pem } };
    },
    sign: async (keyId, digestHex): Promise<SignOutcome> => {
      if (!isHex64(digestHex)) return unavailable('the challenge is not 64 lowercase hex digits');
      if (!KEY_NAME.test(keyId)) return unavailable('the key name is not in form');
      const answer = await ask('sign', keyId, digestHex);
      if (answer.kind === 'declined' || answer.kind === 'unavailable') return answer;
      if (answer.kind !== 'signed') return unavailable(`the Windows Hello script answered ${answer.kind} to a signature`);
      return { kind: 'signed', signature: Buffer.from(answer.signature, 'base64') };
    },
  };
}
