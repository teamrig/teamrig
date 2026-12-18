import { stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { isRecord } from "./guards.js";
import { powerShellErrorText, powerShellRequest, UTF8_OUTPUT } from "./powershell.js";
/** The folder a path resolves to, or the reason it does not resolve. */
async function resolved(realPath, path) {
    try {
        const target = await realPath(path);
        return target === undefined ? { why: 'it does not exist' } : { path: target };
    }
    catch (error) {
        return { why: `it could not be resolved (${error instanceof Error ? error.message : String(error)})` };
    }
}
/** The group's and every other account's bits: any of them lets an account besides the owner list, read or write. */
const POSIX_GROUP_BITS = 0o070;
const POSIX_OTHER_BITS = 0o007;
/** A POSIX folder is private when the user owns it and no group or other bit is set; 0700 passes, 0755 does not. */
export function judgePosixFolder(path, facts, ownUid) {
    const who = [];
    if (facts.uid !== ownUid) {
        who.push(`its owner, uid ${facts.uid}`);
    }
    if ((facts.mode & POSIX_GROUP_BITS) !== 0) {
        who.push('its group');
    }
    if ((facts.mode & POSIX_OTHER_BITS) !== 0) {
        who.push('every other account');
    }
    if (who.length === 0) {
        return { kind: 'private', path };
    }
    // A `'` in the path closes the quote, so it is written as `'\''` and the printed line still runs as one word.
    const fix = facts.uid === ownUid ? [`chmod 700 '${path.replaceAll("'", "'\\''")}'`] : [`move the kit home to a folder your own account owns, then chmod 700 it`];
    return { kind: 'open', path, who, fix };
}
/** POSIX: stat of the resolved folder, judged by `judgePosixFolder`. */
export function posixFolderPrivacy(ports) {
    return {
        async judge(path) {
            const target = await resolved(ports.realPath, path);
            if ('why' in target) {
                return { kind: 'unknown', path, why: target.why };
            }
            if (ports.uid === undefined) {
                return { kind: 'unknown', path: target.path, why: 'this platform gives no user id to compare its owner with' };
            }
            try {
                return judgePosixFolder(target.path, await ports.statOf(target.path), ports.uid);
            }
            catch (error) {
                return { kind: 'unknown', path: target.path, why: `its mode could not be read (${error instanceof Error ? error.message : String(error)})` };
            }
        },
    };
}
/** SYSTEM and BUILTIN\Administrators: the accounts that hold every folder on Windows anyway, so they leave it private. */
const WINDOWS_TRUSTED_SIDS = new Set(['S-1-5-18', 'S-1-5-32-544']);
/** CREATOR OWNER: an inherit-only entry for it gives each new child's creator rights, and grants no one the folder itself. */
const CREATOR_OWNER_SID = 'S-1-3-0';
/**
 * The rights that let an account read the folder or change it ("read or more", A3): list or read, add files or folders,
 * delete children, delete, change the access list or the owner, and the generic read, write and all rights.
 */
const WINDOWS_READ_OR_MORE = 0x1 | 0x2 | 0x4 | 0x40 | 0x1_00_00 | 0x4_00_00 | 0x8_00_00 | 0x1000_0000 | 0x4000_0000 | 0x8000_0000;
/**
 * The PowerShell script that prints a folder's owner, the user's SID and every access entry (explicit and inherited) as
 * one JSON line, the path given as base64 UTF-8 so it needs no quoting. Each entry carries its account's SID and name,
 * whether it allows, its rights as a number, and whether it is inherit-only. Any error stops it with a non-zero exit.
 */
export function windowsAclScript(path) {
    const payload = Buffer.from(path, 'utf8').toString('base64');
    return [
        `${UTF8_OUTPUT}$ErrorActionPreference = 'Stop'`,
        "$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + payload + "'))",
        '$acl = Get-Acl -LiteralPath $path',
        '$sidType = [Security.Principal.SecurityIdentifier]',
        '$rules = @(foreach ($r in $acl.GetAccessRules($true, $true, $sidType)) {',
        '  $name = try { $r.IdentityReference.Translate([Security.Principal.NTAccount]).Value } catch { $r.IdentityReference.Value }',
        "  [pscustomobject]@{ sid = $r.IdentityReference.Value; name = $name; allow = ($r.AccessControlType -eq 'Allow'); rights = [int64]$r.FileSystemRights.value__; inheritOnly = (($r.PropagationFlags -band 2) -ne 0) }",
        '})',
        '[pscustomobject]@{ user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; owner = $acl.GetOwner($sidType).Value; rules = $rules } | ConvertTo-Json -Compress -Depth 3',
    ].join('\n');
}
function isAclRule(value) {
    return (isRecord(value) &&
        typeof value['sid'] === 'string' &&
        typeof value['name'] === 'string' &&
        typeof value['allow'] === 'boolean' &&
        typeof value['rights'] === 'number' &&
        typeof value['inheritOnly'] === 'boolean');
}
/** The rules as ConvertTo-Json writes them: an array, one object when Windows PowerShell 5.1 unwraps a single entry, or null for none. */
function rulesOf(value) {
    if (value === null) {
        return [];
    }
    const list = Array.isArray(value) ? value : [value];
    return list.every(isAclRule) ? list.filter(isAclRule) : undefined;
}
/**
 * The icacls line that leaves the folder to the user and SYSTEM, inherited by everything inside: inheritance cut, both
 * granted full control, and every other account's own entry removed. Each account is quoted, so the line runs the same
 * in cmd and PowerShell, where a bare `(OI)` would be read as an expression.
 */
function windowsFix(path, user, open, foreignOwner) {
    const removes = [...new Set(open.map((rule) => rule.sid))].map((sid) => `"*${sid}"`);
    const remove = removes.length === 0 ? '' : ` /remove:g ${removes.join(' ')}`;
    const steps = [`icacls "${path}" /inheritance:r /grant:r "*${user}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"${remove}`];
    return foreignOwner ? [`icacls "${path}" /setowner "*${user}"`, ...steps] : steps;
}
/**
 * Judges the JSON `windowsAclScript` printed (A3): the folder is open when an allow entry gives read or more to any
 * account besides the user, SYSTEM and Administrators, inherited and inherit-only entries included (the files inside
 * get them), or when another account owns it. A deny entry never makes a folder private, and output that is not the
 * expected JSON is `unknown`.
 */
export function judgeWindowsAcl(path, stdout) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        return { kind: 'unknown', path, why: 'its access list came back as no JSON' };
    }
    const rules = isRecord(parsed) ? rulesOf(parsed['rules']) : undefined;
    if (!isRecord(parsed) || typeof parsed['user'] !== 'string' || typeof parsed['owner'] !== 'string' || rules === undefined) {
        return { kind: 'unknown', path, why: 'its access list came back in a shape teamrig does not read' };
    }
    const user = parsed['user'];
    const owner = parsed['owner'];
    const trusted = (sid) => sid === user || WINDOWS_TRUSTED_SIDS.has(sid);
    const open = rules.filter((rule) => rule.allow && (rule.rights & WINDOWS_READ_OR_MORE) !== 0 && !trusted(rule.sid) && !(rule.sid === CREATOR_OWNER_SID && rule.inheritOnly));
    const foreignOwner = !trusted(owner);
    if (open.length === 0 && !foreignOwner) {
        return { kind: 'private', path };
    }
    const who = [...new Set(open.map((rule) => rule.name))];
    return { kind: 'open', path, who: foreignOwner ? [`its owner ${owner}`, ...who] : who, fix: windowsFix(path, user, open, foreignOwner) };
}
/** Windows: the resolved folder's access list read by Windows PowerShell, judged by `judgeWindowsAcl`; any failure is `unknown`. */
export function windowsFolderPrivacy(ports) {
    const program = win32.join(ports.systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return {
        async judge(path) {
            const target = await resolved(ports.realPath, path);
            if ('why' in target) {
                return { kind: 'unknown', path, why: target.why };
            }
            try {
                const result = await ports.run({ program, args: powerShellRequest(windowsAclScript(target.path)).args });
                if (result.end.kind !== 'exited' || result.end.code !== 0) {
                    const said = powerShellErrorText(result.stderr).trim() || 'no output';
                    return { kind: 'unknown', path: target.path, why: `its access list could not be read (${said})` };
                }
                return judgeWindowsAcl(target.path, result.stdout.trim());
            }
            catch (error) {
                return { kind: 'unknown', path: target.path, why: `Windows PowerShell did not run (${error instanceof Error ? error.message : String(error)})` };
            }
        },
    };
}
/** How long reading one access list may take: Windows PowerShell's start alone is about half a second. */
export const FOLDER_PRIVACY_TIMEOUT_MS = 30_000;
/** The judge of this platform: Windows access lists, else POSIX owner and mode. */
export function nodeFolderPrivacy(deps) {
    const realPath = (path) => deps.files.realPath(path);
    if (deps.platform === 'win32') {
        return windowsFolderPrivacy({ realPath, run: deps.run, systemRoot: deps.systemRoot ?? 'C:\\Windows' });
    }
    return posixFolderPrivacy({
        realPath,
        statOf: async (path) => {
            const facts = await stat(path);
            return { mode: facts.mode, uid: facts.uid };
        },
        uid: process.getuid?.(),
    });
}
/** One line naming who else can reach the folder, or why it could not be told, for a refusal or a finding. */
export function privacyProblem(verdict) {
    return verdict.kind === 'open'
        ? `${verdict.path} can be read by more than your account (${verdict.who.join(', ')})`
        : `teamrig could not tell who can read ${verdict.path}: ${verdict.why}`;
}
