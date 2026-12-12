import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PathKind, PathProbe } from './path-probe.ts';
import { processStoreWriters, storeInputWriter, storeWriter, storeWriters, type StoreProgramDeps } from './store-program.ts';

/** A filesystem holding only `files` as files and `folders` as folders. */
function holding(files: readonly string[], folders: readonly string[] = []): PathProbe {
  return {
    async kind(path): Promise<PathKind> {
      return files.includes(path) ? 'file' : folders.includes(path) ? 'folder' : 'none';
    },
  };
}

const windows = (cwd: string, files: readonly string[], env: StoreProgramDeps['env'] = { SystemRoot: 'C:\\Windows' }, folders: readonly string[] = []): StoreProgramDeps => ({
  platform: 'win32',
  env,
  cwd,
  probe: holding(files, folders),
});

const SYSTEM_CMDKEY = 'C:\\Windows\\System32\\cmdkey.exe';

describe('storeWriter', () => {
  it("takes Windows' cmdkey from System32, never the one in the current folder", async () => {
    const found = await storeWriter(windows('C:\\repo', [SYSTEM_CMDKEY, 'C:\\repo\\cmdkey.exe']));
    assert.deepEqual(found, { kind: 'found', path: SYSTEM_CMDKEY });
  });

  it('reads SystemRoot in any case, and refuses one that is missing or relative', async () => {
    assert.deepEqual(await storeWriter(windows('C:\\repo', [SYSTEM_CMDKEY], { SYSTEMROOT: 'C:\\Windows' })), { kind: 'found', path: SYSTEM_CMDKEY });
    assert.equal((await storeWriter(windows('C:\\repo', [SYSTEM_CMDKEY], {}))).kind, 'refused');
    assert.equal((await storeWriter(windows('C:\\repo', ['Windows\\System32\\cmdkey.exe'], { SystemRoot: 'Windows' }))).kind, 'refused');
  });

  it('refuses a SystemRoot pointing into the current folder, or into the repo or worktree holding it', async () => {
    const planted = 'C:\\repo\\sub\\System32\\cmdkey.exe';
    const inCwd = await storeWriter(windows('C:\\repo\\sub', [planted], { SystemRoot: 'C:\\repo\\sub' }));
    assert.equal(inCwd.kind, 'refused');
    const inRepo = await storeWriter(windows('C:\\Repo\\sub', ['C:\\repo\\System32\\cmdkey.exe'], { SystemRoot: 'C:\\repo' }, ['C:\\Repo\\.git']));
    assert.deepEqual(inRepo, {
      kind: 'refused',
      reason: "C:\\repo\\System32\\cmdkey.exe is inside C:\\Repo, where a session could have put it; teamrig runs the store's tool only from outside it",
    });
  });

  it('refuses a cmdkey.exe System32 does not hold', async () => {
    assert.deepEqual(await storeWriter(windows('C:\\repo', [])), { kind: 'refused', reason: `${SYSTEM_CMDKEY} is not there` });
  });

  it("takes macOS' security from /usr/bin, whatever PATH says", async () => {
    const deps: StoreProgramDeps = { platform: 'darwin', env: { PATH: '.:/repo/bin' }, cwd: '/repo', probe: holding(['/usr/bin/security', '/repo/security', '/repo/bin/security']) };
    assert.deepEqual(await storeWriter(deps), { kind: 'found', path: '/usr/bin/security' });
  });

  it("takes Linux' secret-tool from PATH's absolute folders only, skipping empty and relative ones", async () => {
    const deps: StoreProgramDeps = {
      platform: 'linux',
      env: { PATH: '::.:bin:/usr/local/bin:/usr/bin' },
      cwd: '/srv/work/repo',
      probe: holding(['/srv/work/repo/secret-tool', '/srv/work/repo/bin/secret-tool', '/usr/bin/secret-tool']),
    };
    assert.deepEqual(await storeWriter(deps), { kind: 'found', path: '/usr/bin/secret-tool' });
  });

  it('refuses a secret-tool on PATH inside the repo holding the current folder, and none on PATH', async () => {
    const inRepo: StoreProgramDeps = {
      platform: 'linux',
      env: { PATH: '/srv/work/repo/node_modules/.bin:/usr/bin' },
      cwd: '/srv/work/repo/src',
      probe: holding(['/srv/work/repo/node_modules/.bin/secret-tool', '/usr/bin/secret-tool'], ['/srv/work/repo/.git']),
    };
    assert.equal((await storeWriter(inRepo)).kind, 'refused');
    const none: StoreProgramDeps = { platform: 'linux', env: { PATH: '/usr/bin' }, cwd: '/srv/work', probe: holding([]) };
    assert.deepEqual(await storeWriter(none), { kind: 'refused', reason: "secret-tool is in none of PATH's absolute folders: install libsecret's tools" });
  });

  it('names the program a missing SystemRoot leaves unfound', async () => {
    assert.deepEqual(await storeWriter(windows('C:\\repo', [SYSTEM_CMDKEY], {})), {
      kind: 'refused',
      reason: 'SystemRoot is not an absolute folder, so cmdkey.exe cannot be found under it',
    });
  });

  it('takes a worktree whose .git is a file as the folder to stay out of', async () => {
    const deps: StoreProgramDeps = {
      platform: 'linux',
      env: { PATH: '/wt/bin' },
      cwd: '/wt/src',
      probe: holding(['/wt/bin/secret-tool', '/wt/.git']),
    };
    assert.equal((await storeWriter(deps)).kind, 'refused');
  });
});

const SYSTEM_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('storeInputWriter', () => {
  it('takes Windows PowerShell from SystemRoot, never one in the current folder or on PATH', async () => {
    const deps = windows('C:\\repo', [SYSTEM_POWERSHELL, 'C:\\repo\\powershell.exe', SYSTEM_CMDKEY], { SystemRoot: 'C:\\Windows', PATH: 'C:\\repo' });
    assert.deepEqual(await storeInputWriter(deps), { kind: 'found', path: SYSTEM_POWERSHELL });
  });

  it('refuses a SystemRoot that is missing, relative or inside the repo, and a PowerShell that is not there', async () => {
    assert.deepEqual(await storeInputWriter(windows('C:\\repo', [SYSTEM_POWERSHELL], {})), {
      kind: 'refused',
      reason: 'SystemRoot is not an absolute folder, so powershell.exe cannot be found under it',
    });
    const planted = 'C:\\repo\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    assert.equal((await storeInputWriter(windows('C:\\repo\\sub', [planted], { SystemRoot: 'C:\\repo' }, ['C:\\repo\\.git']))).kind, 'refused');
    assert.deepEqual(await storeInputWriter(windows('C:\\repo', [SYSTEM_CMDKEY])), { kind: 'refused', reason: `${SYSTEM_POWERSHELL} is not there` });
  });

  it('takes the same tool as storeWriter on macOS and Linux', async () => {
    const mac: StoreProgramDeps = { platform: 'darwin', env: { PATH: '/repo/bin' }, cwd: '/repo', probe: holding(['/usr/bin/security', '/repo/bin/security']) };
    assert.deepEqual(await storeInputWriter(mac), { kind: 'found', path: '/usr/bin/security' });
    const linux: StoreProgramDeps = { platform: 'linux', env: { PATH: 'bin:/usr/bin' }, cwd: '/srv/repo', probe: holding(['/srv/repo/bin/secret-tool', '/usr/bin/secret-tool']) };
    assert.deepEqual(await storeInputWriter(linux), { kind: 'found', path: '/usr/bin/secret-tool' });
  });
});

describe('storeWriters', () => {
  it('finds through each lookup what storeWriter and storeInputWriter find', async () => {
    const writers = storeWriters(() => windows('C:\\repo', [SYSTEM_CMDKEY, SYSTEM_POWERSHELL]));
    assert.deepEqual(await writers.prompting(), { kind: 'found', path: SYSTEM_CMDKEY });
    assert.deepEqual(await writers.input(), { kind: 'found', path: SYSTEM_POWERSHELL });
  });

  it('reads the deps at each lookup, not when built, so a later current folder holding the tool is refused', async () => {
    let calls = 0;
    let cwd = '/home/me';
    const probe = holding(['/srv/repo/bin/secret-tool'], ['/srv/repo/.git']);
    const writers = storeWriters(() => {
      calls += 1;
      return { platform: 'linux', env: { PATH: '/srv/repo/bin' }, cwd, probe };
    });
    assert.equal(calls, 0);
    assert.deepEqual(await writers.prompting(), { kind: 'found', path: '/srv/repo/bin/secret-tool' });
    cwd = '/srv/repo/src';
    assert.equal((await writers.prompting()).kind, 'refused');
    assert.equal((await writers.input()).kind, 'refused');
    assert.equal(calls, 3);
  });
});

describe('processStoreWriters', () => {
  it("reads the running process's current folder at each lookup, so moving into the repo holding the tool refuses it", async () => {
    let folder = '/home/me';
    const running = { env: { PATH: '/srv/repo/bin' }, platform: 'linux' as const, cwd: () => folder };
    const writers = processStoreWriters(running, holding(['/srv/repo/bin/secret-tool'], ['/srv/repo/.git']));
    assert.deepEqual(await writers.prompting(), { kind: 'found', path: '/srv/repo/bin/secret-tool' });
    folder = '/srv/repo/src';
    assert.equal((await writers.input()).kind, 'refused');
  });
});
