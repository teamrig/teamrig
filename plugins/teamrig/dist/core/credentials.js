import { errorCode, errorMessage } from "./guards.js";
import { isHostLabel } from "./host-label.js";
import { powerShellErrorText, powerShellRequest } from "./powershell.js";
/** A credential's name: letters, digits, `.`, `_` or `-`, so it never needs quoting on any command line. */
export const CREDENTIAL_NAME = /^[\w.-]{1,128}$/;
/** A token is printable ASCII with no spaces; anything else was saved some other way. */
const TOKEN_TEXT = /^[\x21-\x7e]+$/;
/** How long a store's tool may take to answer: a local read takes well under a second. */
export const CREDENTIAL_TIMEOUT_MS = 30_000;
/** `readFirst` over one read per name, for a store whose reads are quick. */
export async function readFirstOneByOne(read, names) {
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
/** The only names `write` writes under: a Jira site's OAuth sign-in, so no write reaches a GitHub key or a classic Jira token. */
export const OAUTH_CREDENTIAL_PREFIX = 'teamrig-jira-oauth-';
/** Whether `write` may write under `name`: the OAuth prefix and a site's name, one lowercase host label. */
export function isWritableCredential(name) {
    return name.startsWith(OAUTH_CREDENTIAL_PREFIX) && isHostLabel(name.slice(OAUTH_CREDENTIAL_PREFIX.length));
}
/**
 * Whether `write` may write `secret`: only an OAuth token's characters. None needs quoting on macOS' `security -i`
 * line, so a secret holding any other is refused, never escaped.
 */
export function isWritableSecret(secret) {
    return /^[A-Za-z0-9._~+/=-]+$/.test(secret);
}
/** The exit code the Windows script ends with when the credential does not exist. */
const WINDOWS_MISSING_EXIT = 3;
/**
 * Reads a generic credential through CredReadW. The secret leaves PowerShell as base64 on stdout, never in
 * argv, which other processes can read. cmdkey saves the blob as UTF-16LE and CredentialBlobSize counts bytes.
 */
export function windowsReadScript(name) {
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
export function windowsReadFirstScript(names) {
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
export function windowsWriteScript(name) {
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
const WINDOWS = {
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
const MACOS = {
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
const LINUX = {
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
function toolFor(platform) {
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
export function systemCredentials(platform, run) {
    const tool = toolFor(platform);
    const read = (name) => readWith(tool, run, name);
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
export function systemCredentialKeeper(platform, run, writers) {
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
async function writeWith(tool, run, writer, name, secret) {
    if (!isWritableCredential(name)) {
        return { kind: 'failed', reason: `${JSON.stringify(name)} is no name teamrig writes: only ${OAUTH_CREDENTIAL_PREFIX}<site>` };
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
    let result;
    try {
        result = await run(tool.writeRequest(found.path, name, secret));
    }
    catch (error) {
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
    return { kind: 'failed', reason: `${name} did not read back as written (${back.kind === 'found' ? 'it holds another value' : back.kind}); sign in again` };
}
/** The save command as a person types it; every part is a credential name or a fixed word, so none needs quoting. */
function saveCommandOf(tool, name) {
    return [tool.writer, ...tool.saveArgs(name)].join(' ');
}
async function removeWith(tool, run, writer, name) {
    if (!CREDENTIAL_NAME.test(name)) {
        return { kind: 'failed', reason: `${JSON.stringify(name)} is not a credential name: letters, digits, '.', '_' or '-'` };
    }
    const found = await writer();
    if (found.kind === 'refused') {
        return { kind: 'failed', reason: found.reason };
    }
    const request = { program: found.path, args: tool.removeArgs(name) };
    let result;
    try {
        result = await run(request);
    }
    catch (error) {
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
async function windowsReadFirst(run, names) {
    const bad = names.findIndex((name) => !CREDENTIAL_NAME.test(name));
    const asked = bad === -1 ? names : names.slice(0, bad);
    const found = asked.length === 0 ? { kind: 'missing' } : await windowsRun(run, asked);
    if (found.kind !== 'missing' || bad === -1) {
        return found;
    }
    return { kind: 'failed', index: bad, reason: `${JSON.stringify(names[bad])} is not a credential name: letters, digits, '.', '_' or '-'` };
}
/** Runs one read, and once more when it was stopped at its time limit on a store where that means a busy host (T7857). */
async function runRead(tool, run, request) {
    const result = await run(request);
    return tool.stopMeansBusy && result.end.kind === 'signal' ? run(request) : result;
}
/** Why a read that ended with no answer failed: the busy host when both its tries were stopped, else how the tool ended. */
function readFailure(tool, result) {
    if (tool.stopMeansBusy && result.end.kind === 'signal') {
        return { reason: `${tool.program} did not answer within ${CREDENTIAL_TIMEOUT_MS / 1000} s, 2 tries in a row`, busy: true };
    }
    return { reason: `${tool.program} ${endText(result.end)}: ${firstLine(tool.errorOf(result.stderr))}` };
}
async function windowsRun(run, names) {
    let result;
    try {
        result = await runRead(WINDOWS, run, powerShellRequest(windowsReadFirstScript(names)));
    }
    catch (error) {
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
async function readWith(tool, run, name, program) {
    if (!CREDENTIAL_NAME.test(name)) {
        return { kind: 'failed', reason: `${JSON.stringify(name)} is not a credential name: letters, digits, '.', '_' or '-'` };
    }
    const request = tool.request(name);
    let result;
    try {
        result = await runRead(tool, run, program === undefined ? request : { ...request, program });
    }
    catch (error) {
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
function endText(end) {
    return end.kind === 'exited' ? `exited ${end.code}` : `was stopped (${end.signal})`;
}
function firstLine(text) {
    return text.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? 'no error text';
}
