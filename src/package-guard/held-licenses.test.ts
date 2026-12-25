import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { DEFAULT_LICENSES } from '../config/defaults.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { licensesHeldFor } from './held-licenses.ts';
import { packageLicenseProblem } from './licenses.ts';

const APP = resolve('/', 'work', 'app');
const OTHER = resolve('/', 'work', 'other');
const LOCK = join(APP, 'package-lock.json');

function lockOf(licenses: Readonly<Record<string, string>>): string {
  return JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries(Object.entries(licenses).map(([name, license]) => [`node_modules/${name}`, { version: '1.0.0', license }])) });
}

/** Whether the project the line installs into already holds `name` under MPL-2.0, which no built-in name allows. */
async function holds(line: string, files: MemoryFiles | FaultyFiles, name = 'left', cwd: string | undefined = APP): Promise<boolean> {
  const held = await licensesHeldFor([line], { cwd, home: resolve('/', 'u'), dialect: 'bash' }, files);
  return packageLicenseProblem({ name, version: '2.0.0', license: 'MPL-2.0' }, DEFAULT_LICENSES, held) === undefined;
}

describe('licensesHeldFor', () => {
  const files = new MemoryFiles({ [LOCK]: lockOf({ left: 'MPL-2.0', right: 'MPL-2.0' }), [join(OTHER, 'package-lock.json')]: lockOf({ left: 'MPL-2.0' }) });

  it('reads the lockfile of the folder the install runs in, or the nearest above it', async () => {
    assert.equal(await holds('npm i left@2.0.0', files), true);
    assert.equal(await holds('npm i left@2.0.0', files, 'left', join(APP, 'packages', 'web')), true);
    assert.equal(await holds('npm i left@2.0.0', files, 'left', resolve('/', 'work')), false);
    assert.equal(await holds('cd ../other && npm i right@2.0.0', files, 'right'), false);
  });

  it('reads the lockfile of the folder an option names', async () => {
    for (const line of ['npm i --prefix ../other right@2.0.0', 'pnpm -C ../other add right@2.0.0', 'yarn --cwd ../other add right@2.0.0']) {
      assert.equal(await holds(line, files, 'right'), false, line);
      assert.equal(await holds(line, files, 'left'), true, line);
    }
  });

  it('holds only what every folder the line installs into holds', async () => {
    const line = 'npm i left@2.0.0 right@2.0.0 && npm i --prefix ../other left@2.0.0 right@2.0.0';
    assert.equal(await holds(line, files, 'left'), true);
    assert.equal(await holds(line, files, 'right'), false);
  });

  it('holds nothing for a global install, or a folder only known when the line runs', async () => {
    assert.equal(await holds('npm i -g left@2.0.0', files), false);
    assert.equal(await holds('npm i --prefix "$DIR" left@2.0.0', files), false);
  });

  it('holds nothing with no lockfile, one that lists no packages, or one that cannot be read', async () => {
    assert.equal(await holds('npm i left@2.0.0', new MemoryFiles()), false);
    assert.equal(await holds('npm i left@2.0.0', new MemoryFiles({ [LOCK]: '{ not json' })), false);
    assert.equal(await holds('npm i left@2.0.0', new FaultyFiles(files).fail('read', LOCK, systemError('EACCES'))), false);
  });
});
