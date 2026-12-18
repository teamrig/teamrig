import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import {
  judgePosixFolder,
  judgeWindowsAcl,
  posixFolderPrivacy,
  privacyProblem,
  windowsAclScript,
  windowsFolderPrivacy,
  type PosixFolderFacts,
} from './folder-privacy.ts';
import type { ProgramRequest, ProgramResult } from './program-runner.ts';

const USER = 'S-1-5-21-1-2-3-1001';
const SYSTEM = 'S-1-5-18';
const ADMINS = 'S-1-5-32-544';
const USERS = 'S-1-5-32-545';
const CREATOR_OWNER = 'S-1-3-0';
const FULL = 0x1f01ff;
const READ_EXECUTE = 0x1200a9;
const GENERIC_READ_SIGNED = -2_147_483_648;
const READ_ATTRIBUTES = 0x80;
const HOME = 'D:\\kits\\team';

interface Rule {
  readonly sid: string;
  readonly name?: string;
  readonly allow?: boolean;
  readonly rights?: number;
  readonly inheritOnly?: boolean;
}

function rule({ sid, name = sid, allow = true, rights = FULL, inheritOnly = false }: Rule): Rule {
  return { sid, name, allow, rights, inheritOnly };
}

function isRuleList(rules: readonly Rule[] | Rule): rules is readonly Rule[] {
  return Array.isArray(rules);
}

function aclJson(rules: readonly Rule[] | Rule | null, owner: string = USER): string {
  const listed = rules === null ? null : isRuleList(rules) ? rules.map(rule) : rule(rules);
  return JSON.stringify({ user: USER, owner, rules: listed });
}

const HOME_DEFAULT = [rule({ sid: SYSTEM }), rule({ sid: ADMINS }), rule({ sid: USER })];

describe('judgeWindowsAcl', () => {
  it('passes the default kit home: the user, SYSTEM and Administrators alone', () => {
    assert.deepEqual(judgeWindowsAcl(HOME, aclJson(HOME_DEFAULT)), { kind: 'private', path: HOME });
  });

  it('flags a moved home that inherits Users read and execute, naming the account and an icacls line that removes it', () => {
    const verdict = judgeWindowsAcl(HOME, aclJson([...HOME_DEFAULT, rule({ sid: USERS, name: 'BUILTIN\\Users', rights: READ_EXECUTE })]));
    assert.deepEqual(verdict, {
      kind: 'open',
      path: HOME,
      who: ['BUILTIN\\Users'],
      fix: [`icacls "${HOME}" /inheritance:r /grant:r "*${USER}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" /remove:g "*${USERS}"`],
    });
  });

  it('counts an inherit-only entry, which every file inside gets', () => {
    assert.equal(judgeWindowsAcl(HOME, aclJson([...HOME_DEFAULT, rule({ sid: USERS, rights: READ_EXECUTE, inheritOnly: true })])).kind, 'open');
  });

  it('skips an inherit-only CREATOR OWNER entry, and counts one on the folder itself', () => {
    assert.equal(judgeWindowsAcl(HOME, aclJson([...HOME_DEFAULT, rule({ sid: CREATOR_OWNER, inheritOnly: true })])).kind, 'private');
    assert.equal(judgeWindowsAcl(HOME, aclJson([...HOME_DEFAULT, rule({ sid: CREATOR_OWNER })])).kind, 'open');
  });

  it('never takes a deny entry as making the folder private', () => {
    const verdict = judgeWindowsAcl(HOME, aclJson([rule({ sid: USERS, allow: false }), ...HOME_DEFAULT, rule({ sid: USERS, rights: READ_EXECUTE })]));
    assert.equal(verdict.kind, 'open');
  });

  it('reads generic read, which PowerShell writes as a negative number', () => {
    assert.equal(judgeWindowsAcl(HOME, aclJson([...HOME_DEFAULT, rule({ sid: USERS, rights: GENERIC_READ_SIGNED })])).kind, 'open');
  });

  it('passes an entry that only reads attributes, which shows no file and no name', () => {
    assert.equal(judgeWindowsAcl(HOME, aclJson([...HOME_DEFAULT, rule({ sid: USERS, rights: READ_ATTRIBUTES })])).kind, 'private');
  });

  it('flags a folder another account owns, with a step that takes ownership first', () => {
    const verdict = judgeWindowsAcl(HOME, aclJson(HOME_DEFAULT, 'S-1-5-21-1-2-3-1002'));
    assert.equal(verdict.kind, 'open');
    assert.ok(verdict.kind === 'open' && verdict.who[0] === 'its owner S-1-5-21-1-2-3-1002');
    assert.ok(verdict.kind === 'open' && verdict.fix[0] === `icacls "${HOME}" /setowner "*${USER}"`);
  });

  it('passes a folder Administrators own, as an elevated start leaves one', () => {
    assert.equal(judgeWindowsAcl(HOME, aclJson(HOME_DEFAULT, ADMINS)).kind, 'private');
  });

  it('reads one entry Windows PowerShell 5.1 unwrapped from its array, and null for no entries', () => {
    assert.equal(judgeWindowsAcl(HOME, aclJson(rule({ sid: USERS }))).kind, 'open');
    assert.equal(judgeWindowsAcl(HOME, aclJson(null)).kind, 'private');
  });

  it('fails closed on output that is no JSON, or JSON of another shape', () => {
    assert.deepEqual(judgeWindowsAcl(HOME, 'Get-Acl : denied'), { kind: 'unknown', path: HOME, why: 'its access list came back as no JSON' });
    for (const text of ['[]', JSON.stringify({ user: USER, owner: USER, rules: [{ sid: USERS }] }), JSON.stringify({ owner: USER, rules: [] })]) {
      assert.equal(judgeWindowsAcl(HOME, text).kind, 'unknown', text);
    }
  });
});

describe('windowsAclScript', () => {
  it('carries the path as base64 UTF-8, so a quote or a non-ASCII name needs no escaping', () => {
    const path = "E:\\people\\O'Neil\\קיט";
    const script = windowsAclScript(path);
    const payload = /FromBase64String\('([^']+)'\)/u.exec(script)?.[1] ?? '';
    assert.equal(Buffer.from(payload, 'base64').toString('utf8'), path);
    assert.ok(!script.includes("O'Neil"));
  });
});

const SYSTEM_ROOT = 'C:\\Windows';
const POWERSHELL = win32.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function exited(code: number, stdout: string, stderr = ''): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr };
}

describe('windowsFolderPrivacy', () => {
  it('reads the access list of the folder a junction resolves to, through PowerShell at its absolute path', async () => {
    const asked: ProgramRequest[] = [];
    const privacy = windowsFolderPrivacy({
      realPath: (path) => Promise.resolve(path === HOME ? 'D:\\target' : undefined),
      run: (request) => {
        asked.push(request);
        return Promise.resolve(exited(0, `${aclJson([...HOME_DEFAULT, rule({ sid: USERS })])}\r\n`));
      },
      systemRoot: SYSTEM_ROOT,
    });
    const verdict = await privacy.judge(HOME);
    assert.equal(verdict.kind, 'open');
    assert.equal(verdict.path, 'D:\\target');
    assert.equal(asked[0]?.program, POWERSHELL);
    const encoded = asked[0]?.args.at(-1) ?? '';
    assert.ok(Buffer.from(encoded, 'base64').toString('utf16le').includes(Buffer.from('D:\\target', 'utf8').toString('base64')));
  });

  it('fails closed when PowerShell exits with an error, naming the error', async () => {
    const stderr = '#< CLIXML\r\n<Objs><S S="Error">Access is denied._x000D__x000A_</S></Objs>';
    const privacy = windowsFolderPrivacy({ realPath: (path) => Promise.resolve(path), run: () => Promise.resolve(exited(1, '', stderr)), systemRoot: SYSTEM_ROOT });
    assert.deepEqual(await privacy.judge(HOME), { kind: 'unknown', path: HOME, why: 'its access list could not be read (Access is denied.)' });
  });

  it('fails closed when PowerShell cannot start', async () => {
    const privacy = windowsFolderPrivacy({ realPath: (path) => Promise.resolve(path), run: () => Promise.reject(new Error('spawn ENOENT')), systemRoot: SYSTEM_ROOT });
    assert.deepEqual(await privacy.judge(HOME), { kind: 'unknown', path: HOME, why: 'Windows PowerShell did not run (spawn ENOENT)' });
  });

  it('fails closed on a folder that does not exist or does not resolve, running nothing', async () => {
    const run = (): Promise<ProgramResult> => Promise.reject(new Error('ran'));
    const missing = windowsFolderPrivacy({ realPath: () => Promise.resolve(undefined), run, systemRoot: SYSTEM_ROOT });
    assert.deepEqual(await missing.judge(HOME), { kind: 'unknown', path: HOME, why: 'it does not exist' });
    const looped = windowsFolderPrivacy({ realPath: () => Promise.reject(new Error('ELOOP')), run, systemRoot: SYSTEM_ROOT });
    assert.deepEqual(await looped.judge(HOME), { kind: 'unknown', path: HOME, why: 'it could not be resolved (ELOOP)' });
  });
});

const OWN_UID = 1000;
const KIT = '/home/me/.teamrig';

describe('judgePosixFolder', () => {
  it('passes 0700 the user owns', () => {
    assert.deepEqual(judgePosixFolder(KIT, { mode: 0o40700, uid: OWN_UID }, OWN_UID), { kind: 'private', path: KIT });
  });

  it('flags 0755 for its group and every other account, with chmod 700 as the fix', () => {
    assert.deepEqual(judgePosixFolder(KIT, { mode: 0o40755, uid: OWN_UID }, OWN_UID), {
      kind: 'open',
      path: KIT,
      who: ['its group', 'every other account'],
      fix: [`chmod 700 '${KIT}'`],
    });
  });

  it("writes a ' in the path as '\\'' so the printed chmod line stays one word", () => {
    const quoted = "/srv/o'neil/.teamrig";
    const verdict = judgePosixFolder(quoted, { mode: 0o40755, uid: OWN_UID }, OWN_UID);
    assert.deepEqual(verdict.kind === 'open' ? verdict.fix : [], ["chmod 700 '/srv/o'\\''neil/.teamrig'"]);
  });

  it('flags a group bit alone, and execute alone', () => {
    assert.equal(judgePosixFolder(KIT, { mode: 0o40750, uid: OWN_UID }, OWN_UID).kind, 'open');
    assert.equal(judgePosixFolder(KIT, { mode: 0o40701, uid: OWN_UID }, OWN_UID).kind, 'open');
  });

  it('flags 0700 another account owns, whose fix is a folder of the user own', () => {
    const verdict = judgePosixFolder(KIT, { mode: 0o40700, uid: 0 }, OWN_UID);
    assert.equal(verdict.kind, 'open');
    assert.ok(verdict.kind === 'open' && verdict.who[0] === 'its owner, uid 0' && !verdict.fix[0]?.startsWith('chmod'));
  });
});

describe('posixFolderPrivacy', () => {
  const facts = new Map<string, PosixFolderFacts>([
    ['/srv/shared/kit', { mode: 0o40755, uid: OWN_UID }],
    [KIT, { mode: 0o40700, uid: OWN_UID }],
  ]);
  const statOf = (path: string): Promise<PosixFolderFacts> => {
    const found = facts.get(path);
    return found === undefined ? Promise.reject(new Error(`EACCES: ${path}`)) : Promise.resolve(found);
  };

  it('judges a symbolic link at its open target', async () => {
    const privacy = posixFolderPrivacy({ realPath: () => Promise.resolve('/srv/shared/kit'), statOf, uid: OWN_UID });
    const verdict = await privacy.judge(KIT);
    assert.equal(verdict.kind, 'open');
    assert.equal(verdict.path, '/srv/shared/kit');
  });

  it('passes the default home at 0700', async () => {
    const privacy = posixFolderPrivacy({ realPath: (path) => Promise.resolve(path), statOf, uid: OWN_UID });
    assert.equal((await privacy.judge(KIT)).kind, 'private');
  });

  it('fails closed on a mode it cannot read, a missing folder, and no user id', async () => {
    const unreadable = posixFolderPrivacy({ realPath: () => Promise.resolve('/elsewhere'), statOf, uid: OWN_UID });
    assert.deepEqual(await unreadable.judge(KIT), { kind: 'unknown', path: '/elsewhere', why: 'its mode could not be read (EACCES: /elsewhere)' });
    const missing = posixFolderPrivacy({ realPath: () => Promise.resolve(undefined), statOf, uid: OWN_UID });
    assert.equal((await missing.judge(KIT)).kind, 'unknown');
    const noUid = posixFolderPrivacy({ realPath: (path) => Promise.resolve(path), statOf, uid: undefined });
    assert.equal((await noUid.judge(KIT)).kind, 'unknown');
  });
});

describe('privacyProblem', () => {
  it('names who else reaches an open folder, and why an unknown one could not be told', () => {
    assert.equal(
      privacyProblem({ kind: 'open', path: KIT, who: ['its group', 'every other account'], fix: [] }),
      `${KIT} can be read by more than your account (its group, every other account)`,
    );
    assert.equal(privacyProblem({ kind: 'unknown', path: KIT, why: 'it does not exist' }), `teamrig could not tell who can read ${KIT}: it does not exist`);
  });
});
