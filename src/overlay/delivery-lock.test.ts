import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { OVERLAY_PINS, overlayFolderName, overlayLockText, overlayPackageText } from './delivery-lock.ts';

// The pins as the security read checked them, written out here rather than read from the module, so
// a lock regenerated with any other version, hash or package fails this spec instead of passing it with itself.
const CHECKED = {
  'node_modules/node-pty': {
    version: '1.1.0',
    resolved: 'https://registry.npmjs.org/node-pty/-/node-pty-1.1.0.tgz',
    integrity: 'sha512-20JqtutY6JPXTUnL0ij1uad7Qe1baT46lyolh2sSENDd4sTzKZ4nmAFkeAARDKwmlLjPx6XKRlwRUxwjOy+lUg==',
  },
  'node_modules/@xterm/headless': {
    version: '6.0.0',
    resolved: 'https://registry.npmjs.org/@xterm/headless/-/headless-6.0.0.tgz',
    integrity: 'sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==',
  },
  'node_modules/node-addon-api': {
    version: '7.1.1',
    resolved: 'https://registry.npmjs.org/node-addon-api/-/node-addon-api-7.1.1.tgz',
    integrity: 'sha512-5m3bsyrjFWE1xf7nz7YXdN4udnVtXK6/Yfgn5qnahL6bCkf2yKt4k3nuTKAtT4r3IG8JNR2ncsIMdZuAzJjHQQ==',
  },
} as const;

function recordOf(value: unknown): JsonRecord {
  assert.ok(isRecord(value), `expected an object, got ${JSON.stringify(value)}`);
  return value;
}

describe('the overlay packages lock', () => {
  it('holds exactly the three checked packages, each at its checked version, registry tarball and integrity', () => {
    const lock = recordOf(JSON.parse(overlayLockText()));
    assert.equal(lock['lockfileVersion'], 3);
    const packages = recordOf(lock['packages']);
    assert.deepEqual(Object.keys(packages).sort(), ['', ...Object.keys(CHECKED)].sort());
    for (const [path, checked] of Object.entries(CHECKED)) {
      const entry = recordOf(packages[path]);
      assert.equal(entry['version'], checked.version, path);
      assert.equal(entry['resolved'], checked.resolved, path);
      assert.equal(entry['integrity'], checked.integrity, path);
    }
  });

  it('lets only node-pty depend on anything, and only on node-addon-api, which the lock pins', () => {
    const packages = recordOf(recordOf(JSON.parse(overlayLockText()))['packages']);
    assert.deepEqual(recordOf(packages['node_modules/node-pty'])['dependencies'], { 'node-addon-api': '^7.1.0' });
    assert.equal(recordOf(packages['node_modules/@xterm/headless'])['dependencies'], undefined);
    assert.equal(recordOf(packages['node_modules/node-addon-api'])['dependencies'], undefined);
  });

  it('roots the lock on the same two exact pins the package.json names', () => {
    const root = recordOf(recordOf(recordOf(JSON.parse(overlayLockText()))['packages'])['']);
    assert.deepEqual(root['dependencies'], { '@xterm/headless': '6.0.0', 'node-pty': '1.1.0' });
  });

  it('writes a package.json with the two exact pins and no other dependency of any kind', () => {
    const manifest = recordOf(JSON.parse(overlayPackageText()));
    assert.deepEqual(manifest['dependencies'], { '@xterm/headless': '6.0.0', 'node-pty': '1.1.0' });
    for (const kind of ['devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'overrides', 'scripts']) {
      assert.equal(manifest[kind], undefined, kind);
    }
  });

  it('names the pins it exports exactly as the lock holds them', () => {
    assert.deepEqual(
      OVERLAY_PINS.map((pin) => [`node_modules/${pin.name}`, pin.version, pin.integrity]).sort(),
      Object.entries(CHECKED)
        .map(([path, checked]) => [path, checked.version, checked.integrity])
        .sort(),
    );
  });

  it('names the install folder by the sha256 of the lock bytes', () => {
    assert.equal(overlayFolderName(), createHash('sha256').update(overlayLockText(), 'utf8').digest('hex'));
    assert.match(overlayFolderName(), /^[0-9a-f]{64}$/);
  });
});
