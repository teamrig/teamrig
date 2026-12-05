import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { KIT_OVERLAY_FOLDER } from '../core/home.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { OVERLAY_PINS, overlayFolderName } from './delivery-lock.ts';
import { installedPackages, installedPackagesSource, installedRecordOf, installProblem, overlayFolderOf, overlayHomeOf, recordProblem } from './installed.ts';
import { NOT_INSTALLED_WHY, PACKAGES_NOT_INSTALLED } from './overlay-ports.ts';
import type { PackagesLoad } from './packages.ts';

const HOME = join('home', '.teamrig');
const FOLDER = overlayFolderOf(HOME);

/** npm's record of an install holding `entries`, as npm ci writes it. */
function recordText(entries: Readonly<Record<string, { readonly version: string; readonly integrity: string }>>): string {
  return JSON.stringify({ name: 'teamrig-overlay', lockfileVersion: 3, requires: true, packages: entries });
}

const PINNED = Object.fromEntries(OVERLAY_PINS.map((pin) => [`node_modules/${pin.name}`, { version: pin.version, integrity: pin.integrity }]));

/** A loader that records the folders it was asked to load and answers `answer`. */
function loader(answer: PackagesLoad): { readonly load: (folder: string) => Promise<PackagesLoad>; readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    load: async (folder) => {
      asked.push(folder);
      return answer;
    },
  };
}

const LOADED_ELSEWHERE: PackagesLoad = { kind: 'missing', why: 'the loader ran' };

describe('the overlay install folder', () => {
  it('sits under the kit home, named by the lock hash', () => {
    assert.equal(overlayHomeOf(HOME), join(HOME, 'overlay'));
    assert.equal(FOLDER, join(HOME, 'overlay', overlayFolderName()));
  });

  it('is the kit home folder the install guard keeps from sessions', () => {
    assert.equal(overlayHomeOf(HOME), join(HOME, KIT_OVERLAY_FOLDER));
    assert.equal(installedRecordOf(FOLDER), join(FOLDER, 'node_modules', '.package-lock.json'));
  });
});

describe('recordProblem', () => {
  it('accepts a record holding exactly the pinned versions and integrity', () => {
    assert.equal(recordProblem(recordText(PINNED)), undefined);
  });

  it('accepts the root entry npm may add', () => {
    assert.equal(recordProblem(JSON.stringify({ packages: { '': { name: 'teamrig-overlay' }, ...PINNED } })), undefined);
  });

  it('refuses a record that is no JSON or lists no packages', () => {
    assert.equal(recordProblem('{'), 'its install record is not JSON');
    assert.equal(recordProblem('[]'), 'its install record lists no packages');
    assert.equal(recordProblem('{"packages":[]}'), 'its install record lists no packages');
  });

  it('refuses a package the lock does not pin', () => {
    assert.equal(recordProblem(recordText({ ...PINNED, 'node_modules/left-pad': { version: '1.0.0', integrity: 'sha512-x' } })), 'it holds a package teamrig does not pin: node_modules/left-pad');
  });

  it('refuses a missing pinned package', () => {
    const { ['node_modules/node-addon-api']: _dropped, ...rest } = PINNED;
    assert.equal(recordProblem(recordText(rest)), 'node-addon-api is not installed in it');
  });

  it('refuses another version or another integrity of a pinned package', () => {
    const pty = PINNED['node_modules/node-pty'];
    assert.ok(pty !== undefined);
    assert.equal(recordProblem(recordText({ ...PINNED, 'node_modules/node-pty': { ...pty, version: '1.2.0' } })), 'its node-pty is not the 1.1.0 teamrig pins');
    assert.equal(recordProblem(recordText({ ...PINNED, 'node_modules/node-pty': { ...pty, integrity: 'sha512-other' } })), 'its node-pty is not the 1.1.0 teamrig pins');
  });
});

describe('installProblem', () => {
  it('says the packages are not installed when npm left no record', async () => {
    assert.equal(await installProblem(new MemoryFiles(), FOLDER), NOT_INSTALLED_WHY);
  });

  it('names the folder, the problem and the install command for a record that does not match', async () => {
    const files = new MemoryFiles({ [installedRecordOf(FOLDER)]: '{' });
    assert.equal(await installProblem(files, FOLDER), `the overlay install at ${FOLDER} is not the pinned one: its install record is not JSON; run \`teamrig overlay install --yes\``);
  });
});

describe('installedPackages', () => {
  it('loads from the folder once its record matches the pins', async () => {
    const files = new MemoryFiles({ [installedRecordOf(FOLDER)]: recordText(PINNED) });
    const { load, asked } = loader(LOADED_ELSEWHERE);
    assert.deepEqual(await installedPackages(files, FOLDER, load), LOADED_ELSEWHERE);
    assert.deepEqual(asked, [FOLDER]);
  });

  it('loads nothing from a folder whose record does not match', async () => {
    const files = new MemoryFiles({ [installedRecordOf(FOLDER)]: recordText({}) });
    const { load, asked } = loader(LOADED_ELSEWHERE);
    const result = await installedPackages(files, FOLDER, load);
    assert.equal(result.kind, 'missing');
    assert.deepEqual(asked, []);
  });
});

describe('installedPackagesSource', () => {
  it('reads this teamrig lock folder under the kit home at each call', async () => {
    const files = new MemoryFiles();
    const { load, asked } = loader(LOADED_ELSEWHERE);
    const source = installedPackagesSource(files, HOME, load);
    assert.deepEqual(await source(), PACKAGES_NOT_INSTALLED);
    await files.write(installedRecordOf(FOLDER), recordText(PINNED));
    assert.deepEqual(await source(), LOADED_ELSEWHERE);
    assert.deepEqual(asked, [FOLDER]);
  });
});
