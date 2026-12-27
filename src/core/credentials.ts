import { errorCode, errorMessage } from './guards.ts';
import { isHostLabel } from './host-label.ts';
import { powerShellErrorText, powerShellRequest } from './powershell.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from './program-runner.ts';
import type { ShellEnd } from './shell-end.ts';
import type { StoreWriters, WriterLookup } from './store-program.ts';

/** A credential's name: letters, digits, `.`, `_` or `-`, so it never needs quoting on any command line. */
export const CREDENTIAL_NAME = /^[\w.-]{1,128}$/;

/** A token is printable ASCII with no spaces; anything else was saved some other way. */
const TOKEN_TEXT = /^[\x21-\x7e]+$/;

/** How long a store's tool may take to answer: a local read takes well under a second. */
export const CREDENTIAL_TIMEOUT_MS = 30_000;

/** Why a credential was not read, as a message says it. */
export interface ReadFailure {
  readonly reason: string;
  /** Set when the store's tool got no time to answer on a busy host, so neither the store nor the saved secret is at fault. */
  readonly busy?: boolean;
}

/** What reading one credential found. The secret is only ever handed on, never printed. */
export type CredentialRead =
  | { readonly kind: 'found'; readonly secret: string }
  | { readonly kind: 'missing' }
  | ({ readonly kind: 'failed' } & ReadFailure);

/**
 * What reading several credentials in order found: the first one saved, or the first the store could not read, by
 * its place in the list; missing when none is saved. No credential after that one is read.
 */
export type FirstRead =
  | { readonly kind: 'found'; readonly index: number; readonly secret: string }
  | ({ readonly kind: 'failed'; readonly index: number } & ReadFailure)
  | { readonly kind: 'missing' };

/** The operating system's store of saved secrets, read by name. Every write goes through CredentialKeeper. */
export interface CredentialStore {
  /** The store as a message names it, e.g. "the Windows Credential Manager". */
  readonly label: string;
  /** The command a person runs to save a secret under `name`: it asks for the secret and shows nothing typed. */
  saveCommand(name: string): string;
  read(name: string): Promise<CredentialRead>;
  /** Reads `names` in order, stopping at the first one saved or unreadable; a store whose reads are slow reads them all in one run. */
  readFirst(names: readonly string[]): Promise<FirstRead>;
}

/** `readFirst` over one read per name, for a store whose reads are quick. */
export async function readFirstOneByOne(read: (name: string) => Promise<CredentialRead>, names: readonly string[]): Promise<FirstRead> {
  for (const [index, name] of names.entries()) {
    const found = await read(name);
    switch (found.kind) {
      case 'found':
        return { kind: 'found', index, secret: found.secret };
      case 'failed':
        return { ...found, index };
      case 'missing':
        break;
    }
  }
  return { kind: 'missing' };
}

/** What removing one credential did. */
export type CredentialRemove = { readonly kind: 'removed' } | { readonly kind: 'failed'; readonly reason: string };

/** The store's save command, its program an absolute path, or why it will not run. */
export type SaveRequest = { readonly kind: 'ready'; readonly request: ProgramRequest } | { readonly kind: 'refused'; readonly reason: string };

/** What writing one credential with no person at a prompt did. A reason never holds the secret, nor anything the store's tool printed. */
export type CredentialWrite = { readonly kind: 'written' } | { readonly kind: 'failed'; readonly reason: string };

/** Where a Jira site's OAuth sign-in is saved: the prefix, then the site's name. */
export const OAUTH_CREDENTIAL_PREFIX = 'teamrig-jira-oauth-';

/** Where the relay's private keys are saved. It ends in `key-` so a container or folder named after the relay is no key's name. */
export const RELAY_CREDENTIAL_PREFIX = 'teamrig-relay-key-';

/** What follows the relay prefix: the store's probe, or the kit home's 16 hex digits and its home key or one seal key by id. */
const RELAY_KEY = /^(?:probe|[0-9a-f]{16}-(?:home|seal-[0-9a-f]{32}))$/;

/**
 * Whether `write` may write under `name`: a Jira site's OAuth sign-in, the site one lowercase host label, or one of the
 * relay's own keys. No other name is written, so no write reaches a GitHub key or a classic Jira token.
 */
export function isWritableCredential(name: string): boolean {
  if (name.startsWith(RELAY_CREDENTIAL_PREFIX)) {
    return RELAY_KEY.test(name.slice(RELAY_CREDENTIAL_PREFIX.length));
  }
  return name.startsWith(OAUTH_CREDENTIAL_PREFIX) && isHostLabel(name.slice(OAUTH_CREDENTIAL_PREFIX.length));
}

/**
 * Whether `write` may write `secret`: only an OAuth token's characters, base64url's among them. None needs quoting on
 * macOS' `security -i` line, so a secret holding any other is refused, never escaped.
 */
export function isWritableSecret(secret: string): boolean {
  return /^[A-Za-z0-9._~+/=-]+$/.test(secret);
}

/**
 * The store's writes. `saveRequest` and `remove` are made only by a person's own `teamrig key` command: saving runs
 * the store's own tool in the person's terminal, which asks for the secret and shows nothing typed, so the secret
 * never passes teamrig. `write` saves a secret teamrig holds, a Jira OAuth sign-in it refreshed or a relay key it made,
 * with no person at a prompt; it is neither a CLI verb nor in the plugin API.
 */
export interface CredentialKeeper {
  readonly label: string;
  /** The store's own save command for `name`, run with the person's terminal as its stdin and stdout. */
  saveRequest(name: string): Promise<SaveRequest>;
  remove(name: string): Promise<CredentialRemove>;
  /**
   * Saves `secret` under `name`, handing it to the store's tool on stdin only, then reads it back and compares. Only a
   * name `isWritableCredential` takes and a secret `isWritableSecret` takes are written.
   */
  write(name: string, secret: string): Promise<CredentialWrite>;
}


/** One operating system's store: the tool that reads it, and how that tool says "no such credential". */
interface StoreTool {
  readonly label: string;
  /** The program, for a message when it cannot start. */
  readonly program: string;
  /** The tool that saves and removes a secret, by the name a person types; it runs only from its absolute path. */
  readonly writer: string;
  /** The writer's arguments to save a secret, asking for it with nothing shown. */
  saveArgs(name: string): readonly string[];
  removeArgs(name: string): readonly string[];
  /** The input writer at `program` saving `secret` under `name`, the secret only in the request's stdin. */
  writeRequest(program: string, name: string, secret: string): ProgramRequest;
  /** The longest secret the store holds, in characters. */
  readonly maxSecret: number;
  request(name: string): ProgramRequest;
  missing(result: ProgramResult): boolean;
  secretOf(stdout: string): string;
  /** The reader's error text out of what it wrote on stderr. */
  errorOf(stderr: string): string;
  /**
   * Whether a read stopped at its time limit means a busy host, so it is worth one more try. Elsewhere the read may be
   * waiting for the person to unlock the store, and another try would only ask them again.
   */
  readonly stopMeansBusy: boolean;
}

/** The exit code the Windows script ends with when the credential does not exist. */
const WINDOWS_MISSING_EXIT = 3;

/**
 * Reads a generic credential through CredReadW. The secret leaves PowerShell as base64 on stdout, never in
 * argv, which other processes can read. cmdkey saves the blob as UTF-16LE and CredentialBlobSize counts bytes.
 */
export function windowsReadScript(name: string): string {
  return `${WINDOWS_CRED_TYPE}
$secret = [TeamrigCredentials.Cred]::Read('${name}')
if ($null -eq $secret) { exit ${WINDOWS_MISSING_EXIT} }
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($secret)))
`;
}

/**
 * Reads `names` in order in one PowerShell run, which takes most of a second to start: the first one saved leaves as
 * `<index> <base64>`, and none saved ends with the missing exit. Each name was checked against CREDENTIAL_NAME first,
 * so it sits in single quotes with nothing to escape.
 */
export function windowsReadFirstScript(names: readonly string[]): string {
  const list = names.map((name) => `'${name}'`).join(', ');
  return `${WINDOWS_CRED_TYPE}
$names = @(${list})
for ($index = 0; $index -lt $names.Count; $index++) {
  $secret = [TeamrigCredentials.Cred]::Read($names[$index])
  if ($null -ne $secret) {
    [Console]::Out.Write("$index " + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($secret)))
    exit 0
  }
}
exit ${WINDOWS_MISSING_EXIT}
`;
}

/**
 * Saves a generic credential through CredWriteW as cmdkey does, so the reads find it: UserName teamrig, the blob
 * UTF-16LE, persisted on this machine. The secret arrives on stdin as base64 of its UTF-8 and is decoded with no
 * serializer, whose errors could echo it; the script holds only the name, checked by `isWritableCredential` first.
 * It ends with CredWriteW's error code, 0 when saved.
 */
export function windowsWriteScript(name: string): string {
  return `${WINDOWS_CRED_TYPE}
$secret = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
exit [TeamrigCredentials.Cred]::Write('${name}', $secret)
`;
}

/** CredWriteW refuses a blob past CRED_MAX_CREDENTIAL_BLOB_SIZE, 2560 bytes: 1280 UTF-16 characters. */
const WINDOWS_MAX_SECRET = 1280;

/** The CredReadW and CredWriteW wrapper the Windows scripts load. */
const WINDOWS_CRED_TYPE = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace TeamrigCredentials {
  public static class Cred {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL {
      public int Flags; public int Type; public IntPtr TargetName; public IntPtr Comment;
      public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
      public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
      public int AttributeCount; public IntPtr Attributes; public IntPtr TargetAlias; public IntPtr UserName;
    }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr credential);
    public static string Read(string target) {
      IntPtr pointer;
      if (!CredReadW(target, 1, 0, out pointer)) return null;
      try {
        CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
        return Marshal.PtrToStringUni(credential.CredentialBlob, credential.CredentialBlobSize / 2);
      } finally { CredFree(pointer); }
    }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWriteW(ref CREDENTIAL credential, int flags);
    public static int Write(string target, string secret) {
      CREDENTIAL credential = new CREDENTIAL();
      credential.Type = 1;
      credential.Persist = 2;
      credential.TargetName = Marshal.StringToCoTaskMemUni(target);
      credential.UserName = Marshal.StringToCoTaskMemUni("teamrig");
      credential.CredentialBlob = Marshal.StringToCoTaskMemUni(secret);
      credential.CredentialBlobSize = secret.Length * 2;
      try {
        return CredWriteW(ref credential, 0) ? 0 : Marshal.GetLastWin32Error();
      } finally {
        Marshal.ZeroFreeCoTaskMemUnicode(credential.CredentialBlob);
        Marshal.FreeCoTaskMem(credential.UserName);
        Marshal.FreeCoTaskMem(credential.TargetName);
      }
    }
  }
}
'@`;

const WINDOWS: StoreTool = {
  label: 'the Windows Credential Manager',
  program: 'powershell.exe',
  writer: 'cmdkey',
  saveArgs: (name) => [`/generic:${name}`, '/user:teamrig', '/pass'],
  removeArgs: (name) => [`/delete:${name}`],
  writeRequest: (program, name, secret) => ({
    program,
    args: powerShellRequest(windowsWriteScript(name)).args,
    input: Buffer.from(secret, 'utf8').toString('base64'),
  }),
  maxSecret: WINDOWS_MAX_SECRET,
  request: (name) => powerShellRequest(windowsReadScript(name)),
  missing: (result) => result.end.kind === 'exited' && result.end.code === WINDOWS_MISSING_EXIT,
  secretOf: (stdout) => Buffer.from(stdout.trim(), 'base64').toString('utf8'),
  errorOf: powerShellErrorText,
  stopMeansBusy: true,
};

/** `security` exits 44 when the keychain has no such item. */
const MACOS_MISSING_EXIT = 44;

const MACOS: StoreTool = {
  label: 'the macOS keychain',
  program: 'security',
  writer: 'security',
  saveArgs: (name) => ['add-generic-password', '-U', '-s', name, '-a', 'teamrig', '-w'],
  // By service name alone, as the read finds it, so a key saved under another account name goes too.
  removeArgs: (name) => ['delete-generic-password', '-s', name],
  // `-i` reads commands from stdin, so the secret stays out of argv; the line ends with the newline that runs it.
  writeRequest: (program, name, secret) => ({ program, args: ['-i'], input: `add-generic-password -U -s ${name} -a teamrig -w ${secret}\n` }),
  maxSecret: Number.POSITIVE_INFINITY,
  request: (name) => ({ program: 'security', args: ['find-generic-password', '-s', name, '-w'] }),
  missing: (result) => result.end.kind === 'exited' && result.end.code === MACOS_MISSING_EXIT,
  secretOf: (stdout) => stdout.trimEnd(),
  errorOf: (stderr) => stderr,
  stopMeansBusy: false,
};

/** libsecret's `secret-tool` exits 1 and prints nothing when no item matches; an error (no keyring running) prints why. */
const LINUX: StoreTool = {
  label: 'the Secret Service keyring',
  program: 'secret-tool',
  writer: 'secret-tool',
  saveArgs: (name) => ['store', `--label=${name}`, 'service', name],
  removeArgs: (name) => ['clear', 'service', name],
  // With no terminal on stdin, secret-tool saves all it reads there, so no newline follows the secret.
  writeRequest: (program, name, secret) => ({ program, args: ['store', `--label=${name}`, 'service', name], input: secret }),
  maxSecret: Number.POSITIVE_INFINITY,
  request: (name) => ({ program: 'secret-tool', args: ['lookup', 'service', name] }),
  missing: (result) => result.end.kind === 'exited' && result.end.code === 1 && result.stdout === '' && result.stderr.trim() === '',
  secretOf: (stdout) => stdout.trimEnd(),
  errorOf: (stderr) => stderr,
  stopMeansBusy: false,
};

function toolFor(platform: NodeJS.Platform): StoreTool {
  switch (platform) {
    case 'win32':
      return WINDOWS;
    case 'darwin':
      return MACOS;
    default:
      return LINUX;
  }
}

/** The store of the operating system teamrig runs on, read through its own command-line tool. */
export function systemCredentials(platform: NodeJS.Platform, run: ProgramRunner): CredentialStore {
  const tool = toolFor(platform);
  const read = (name: string): Promise<CredentialRead> => readWith(tool, run, name);
  return {
    label: tool.label,
    saveCommand: (name) => saveCommandOf(tool, name),
    read,
    readFirst: (names) => (tool === WINDOWS ? windowsReadFirst(run, names) : readFirstOneByOne(read, names)),
  };
}

/**
 * The writes to the store of the operating system teamrig runs on, through its own command-line tool, started from the
 * absolute path `writer` finds and never by its bare name.
 */
export function systemCredentialKeeper(platform: NodeJS.Platform, run: ProgramRunner, writers: StoreWriters): CredentialKeeper {
  const tool = toolFor(platform);
  return {
    label: tool.label,
    saveRequest: async (name) => {
      const found = await writers.prompting();
      return found.kind === 'found' ? { kind: 'ready', request: { program: found.path, args: tool.saveArgs(name) } } : found;
    },
    remove: (name) => removeWith(tool, run, writers.prompting, name),
    write: (name, secret) => writeWith(tool, run, writers.input, name, secret),
  };
}

/**
 * Writes with the input writer, then reads the credential back with the same program and compares in this process.
 * Nothing the tool printed goes into a reason, since `security -i` echoes a line it cannot parse, secret and all.
 */
async function writeWith(tool: StoreTool, run: ProgramRunner, writer: WriterLookup, name: string, secret: string): Promise<CredentialWrite> {
  if (!isWritableCredential(name)) {
    return { kind: 'failed', reason: `${JSON.stringify(name)} is no name teamrig writes: only ${OAUTH_CREDENTIAL_PREFIX}<site> and the relay's keys` };
  }
  if (!isWritableSecret(secret)) {
    return { kind: 'failed', reason: `the secret for ${name} holds characters a token does not, so nothing was written` };
  }
  if (secret.length > tool.maxSecret) {
    return { kind: 'failed', reason: `the secret for ${name} is longer than ${tool.label} holds (${tool.maxSecret} characters), so nothing was written` };
  }
  const found = await writer();
  if (found.kind === 'refused') {
    return { kind: 'failed', reason: found.reason };
  }
  let result: ProgramResult;
  try {
    result = await run(tool.writeRequest(found.path, name, secret));
  } catch (error) {
    return { kind: 'failed', reason: `${found.path} could not start: ${errorMessage(error)}` };
  }
  if (result.end.kind !== 'exited' || result.end.code !== 0) {
    return { kind: 'failed', reason: `${found.path} ${endText(result.end)} while saving ${name}; what it printed is not shown, since it can hold the secret` };
  }
  // The read-back runs the same absolute program: the read's own request names its tool by its bare name.
  const back = await readWith(tool, run, name, found.path);
  if (back.kind === 'found' && back.secret === secret) {
    return { kind: 'written' };
  }
  const advice = name.startsWith(OAUTH_CREDENTIAL_PREFIX) ? '; sign in again' : '';
  return { kind: 'failed', reason: `${name} did not read back as written (${back.kind === 'found' ? 'it holds another value' : back.kind})${advice}` };
}

/** The save command as a person types it; every part is a credential name or a fixed word, so none needs quoting. */
function saveCommandOf(tool: StoreTool, name: string): string {
  return [tool.writer, ...tool.saveArgs(name)].join(' ');
}

async function removeWith(tool: StoreTool, run: ProgramRunner, writer: WriterLookup, name: string): Promise<CredentialRemove> {
  if (!CREDENTIAL_NAME.test(name)) {
    return { kind: 'failed', reason: `${JSON.stringify(name)} is not a credential name: letters, digits, '.', '_' or '-'` };
  }
  const found = await writer();
  if (found.kind === 'refused') {
    return { kind: 'failed', reason: found.reason };
  }
  const request: ProgramRequest = { program: found.path, args: tool.removeArgs(name) };
  let result: ProgramResult;
  try {
    result = await run(request);
  } catch (error) {
    return { kind: 'failed', reason: `${request.program} could not start: ${errorMessage(error)}` };
  }
  if (result.end.kind === 'exited' && result.end.code === 0) {
    return { kind: 'removed' };
  }
  // cmdkey prints its errors on stdout.
  return { kind: 'failed', reason: `${request.program} ${endText(result.end)}: ${firstLine(result.stderr === '' ? result.stdout : result.stderr)}` };
}

/**
 * `readFirst` in one PowerShell run. A name that is no credential name fails at its place, and only the names before
 * it are read, so the order still decides; a run that fails is a failure at the first name, so no wider key stands in.
 */
async function windowsReadFirst(run: ProgramRunner, names: readonly string[]): Promise<FirstRead> {
  const bad = names.findIndex((name) => !CREDENTIAL_NAME.test(name));
  const asked = bad === -1 ? names : names.slice(0, bad);
  const found = asked.length === 0 ? ({ kind: 'missing' } satisfies FirstRead) : await windowsRun(run, asked);
  if (found.kind !== 'missing' || bad === -1) {
    return found;
  }
  return { kind: 'failed', index: bad, reason: `${JSON.stringify(names[bad])} is not a credential name: letters, digits, '.', '_' or '-'` };
}

/** Runs one read, and once more when it was stopped at its time limit on a store where that means a busy host (T7857). */
async function runRead(tool: StoreTool, run: ProgramRunner, request: ProgramRequest): Promise<ProgramResult> {
  const result = await run(request);
  return tool.stopMeansBusy && result.end.kind === 'signal' ? run(request) : result;
}

/** Why a read that ended with no answer failed: the busy host when both its tries were stopped, else how the tool ended. */
function readFailure(tool: StoreTool, result: ProgramResult): ReadFailure {
  if (tool.stopMeansBusy && result.end.kind === 'signal') {
    return { reason: `${tool.program} did not answer within ${CREDENTIAL_TIMEOUT_MS / 1000} s, 2 tries in a row`, busy: true };
  }
  return { reason: `${tool.program} ${endText(result.end)}: ${firstLine(tool.errorOf(result.stderr))}` };
}

async function windowsRun(run: ProgramRunner, names: readonly string[]): Promise<FirstRead> {
  let result: ProgramResult;
  try {
    result = await runRead(WINDOWS, run, powerShellRequest(windowsReadFirstScript(names)));
  } catch (error) {
    return { kind: 'failed', index: 0, reason: `${WINDOWS.program} could not start: ${errorMessage(error)}` };
  }
  if (WINDOWS.missing(result)) {
    return { kind: 'missing' };
  }
  if (result.end.kind !== 'exited' || result.end.code !== 0) {
    return { kind: 'failed', index: 0, ...readFailure(WINDOWS, result) };
  }
  const answer = /^(\d+) ([A-Za-z0-9+/=]*)$/u.exec(result.stdout.trim());
  const index = answer?.[1] === undefined ? -1 : Number(answer[1]);
  const name = names[index];
  if (answer?.[2] === undefined || name === undefined) {
    return { kind: 'failed', index: 0, reason: `${WINDOWS.program} gave no answer teamrig reads` };
  }
  const secret = WINDOWS.secretOf(answer[2]);
  return TOKEN_TEXT.test(secret)
    ? { kind: 'found', index, secret }
    : { kind: 'failed', index, reason: `credential ${name} does not hold a token: save it again with ${saveCommandOf(WINDOWS, name)}` };
}

/** Reads `name` with the store's read request, run from `program` when one is given in place of the request's own. */
async function readWith(tool: StoreTool, run: ProgramRunner, name: string, program?: string): Promise<CredentialRead> {
  if (!CREDENTIAL_NAME.test(name)) {
    return { kind: 'failed', reason: `${JSON.stringify(name)} is not a credential name: letters, digits, '.', '_' or '-'` };
  }
  const request = tool.request(name);
  let result: ProgramResult;
  try {
    result = await runRead(tool, run, program === undefined ? request : { ...request, program });
  } catch (error) {
    // With no tool to save one (Linux without libsecret's secret-tool), no credential can exist.
    return errorCode(error) === 'ENOENT' ? { kind: 'missing' } : { kind: 'failed', reason: `${tool.program} could not start: ${errorMessage(error)}` };
  }
  if (tool.missing(result)) {
    return { kind: 'missing' };
  }
  if (result.end.kind !== 'exited' || result.end.code !== 0) {
    return { kind: 'failed', ...readFailure(tool, result) };
  }
  const secret = tool.secretOf(result.stdout);
  if (!TOKEN_TEXT.test(secret)) {
    return { kind: 'failed', reason: `credential ${name} does not hold a token: save it again with ${saveCommandOf(tool, name)}` };
  }
  return { kind: 'found', secret };
}

function endText(end: ShellEnd): string {
  return end.kind === 'exited' ? `exited ${end.code}` : `was stopped (${end.signal})`;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? 'no error text';
}
