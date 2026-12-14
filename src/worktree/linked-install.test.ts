import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { installDrift, linkedInstallCheck } from './linked-install.ts';

const TREE = join('/', 'wt', 'feat');
const MAIN_MODULES = join('/', 'main', 'node_modules');

/** A package-lock.json, or npm's install record, holding `packages` beside the root entry. */
function lock(packages: Readonly<Record<string, Readonly<Record<string, unknown>>>>): string {
  return JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' }, ...packages } });
}

const LEFT_PAD = { 'node_modules/left-pad': { version: '1.3.0' } };
const BOTH = { ...LEFT_PAD, 'node_modules/@scope/kit/node_modules/semver': { version: '7.6.0' } };

/** A worktree whose node_modules links to the main checkout's install, as worktreeSetup lays it out. */
function linkedTree(lockPackages: Parameters<typeof lock>[0], installed: Parameters<typeof lock>[0]): MemoryFiles {
  const files = new MemoryFiles({
    [join(TREE, 'package-lock.json')]: lock(lockPackages),
    [join(MAIN_MODULES, '.package-lock.json')]: lock(installed),
  });
  files.link(join(TREE, 'node_modules'), MAIN_MODULES);
  return files;
}

describe('installDrift', () => {
  it('claims nothing when the install holds every locked package at its version', () => {
    assert.equal(installDrift(lock(BOTH), lock(BOTH)), undefined);
  });

  it('names a locked package the install lacks by its name and version, a nested one by its own name', () => {
    assert.deepEqual(installDrift(lock(BOTH), lock(LEFT_PAD)), { missing: ['semver@7.6.0'], differing: [] });
  });

  it('names a package installed at another version as differing, not missing', () => {
    const drift = installDrift(lock(LEFT_PAD), lock({ 'node_modules/left-pad': { version: '1.2.0' } }));
    assert.deepEqual(drift, { missing: [], differing: ['left-pad 1.3.0 locked, 1.2.0 installed'] });
  });

  it('skips the root, a workspace folder, a linked package and an optional one, none an installed copy', () => {
    const locked = lock({
      ...LEFT_PAD,
      'packages/ui': { version: '0.0.1' },
      'node_modules/ui': { link: true, resolved: 'packages/ui' },
      'node_modules/@esbuild/darwin-arm64': { version: '0.24.0', optional: true },
    });
    assert.equal(installDrift(locked, lock(LEFT_PAD)), undefined);
  });

  it('claims nothing when either text is no lockfile', () => {
    assert.equal(installDrift('{ not json', lock(LEFT_PAD)), undefined);
    assert.equal(installDrift(lock(LEFT_PAD), JSON.stringify({ packages: 'none' })), undefined);
  });
});

describe('linkedInstallCheck', () => {
  it('refuses a folder whose linked install lacks a locked package, naming the link target and its refresh', async () => {
    const check = await linkedInstallCheck(linkedTree(BOTH, LEFT_PAD), TREE);
    assert.equal(check.warning, undefined);
    assert.match(check.refusal ?? '', /1 package\(s\) missing from the install its node_modules links to \(\/main\/node_modules\): semver@7\.6\.0/);
    assert.match(check.refusal ?? '', /reinstall there \(such as npm ci\); every worktree linking to it shares the install/);
  });

  it('only warns when a linked package is installed at another version', async () => {
    const check = await linkedInstallCheck(linkedTree(LEFT_PAD, { 'node_modules/left-pad': { version: '1.2.0' } }), TREE);
    assert.equal(check.refusal, undefined);
    assert.match(check.warning ?? '', /holds 1 package\(s\) at another version .*: left-pad 1\.3\.0 locked, 1\.2\.0 installed/);
  });

  it('tells a folder with its own install to reinstall in the folder itself', async () => {
    const files = new MemoryFiles({
      [join(TREE, 'package-lock.json')]: lock(BOTH),
      [join(TREE, 'node_modules', '.package-lock.json')]: lock(LEFT_PAD),
    });
    const check = await linkedInstallCheck(files, TREE);
    assert.match(check.refusal ?? '', /missing from its install/);
    assert.match(check.refusal ?? '', /Refresh: reinstall in /);
  });

  it('claims nothing with no lockfile, no install record or no install at all', async () => {
    const noLock = new MemoryFiles({ [join(MAIN_MODULES, '.package-lock.json')]: lock(LEFT_PAD) });
    noLock.link(join(TREE, 'node_modules'), MAIN_MODULES);
    const noRecord = new MemoryFiles({ [join(TREE, 'package-lock.json')]: lock(BOTH), [join(MAIN_MODULES, 'left-pad', 'index.js')]: '' });
    noRecord.link(join(TREE, 'node_modules'), MAIN_MODULES);
    const noInstall = new MemoryFiles({ [join(TREE, 'package-lock.json')]: lock(BOTH) });
    for (const files of [noLock, noRecord, noInstall]) {
      assert.deepEqual(await linkedInstallCheck(files, TREE), { refusal: undefined, warning: undefined });
    }
  });

  it('lists five missing packages, then counts the rest', async () => {
    const many = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => [`node_modules/${name}`, { version: '1.0.0' }]));
    const check = await linkedInstallCheck(linkedTree(many, {}), TREE);
    assert.match(check.refusal ?? '', /: a@1\.0\.0, b@1\.0\.0, c@1\.0\.0, d@1\.0\.0, e@1\.0\.0 and 2 more;/);
  });
});
