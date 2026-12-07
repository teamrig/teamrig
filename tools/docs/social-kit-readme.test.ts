import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { kitFiles, kitTable } from './social-kit.ts';

const BRAND = new URL('../../docs/images/brand/', import.meta.url);

describe('the brand README\'s social kit', () => {
  it('holds the kit table as it is drawn now', () => {
    assert.ok(readFileSync(fileURLToPath(new URL('README.md', BRAND)), 'utf8').includes(kitTable()), 'run npm run docs:social and paste kitTable() into the brand README');
  });

  it('links only files that are in the repo', () => {
    const missing = kitFiles().map(({ file }) => file).filter((file) => !existsSync(fileURLToPath(new URL(`social/${file}`, BRAND))));
    assert.deepEqual(missing, [], 'run npm run docs:social');
  });
});
