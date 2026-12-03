import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PACKAGES_NOT_INSTALLED, packagesNotInstalled } from './overlay-ports.ts';

describe('packagesNotInstalled', () => {
  it('answers that the packages are not installed, so every run goes plain until the delivery step lands', async () => {
    assert.deepEqual(await packagesNotInstalled(), PACKAGES_NOT_INSTALLED);
    assert.equal(PACKAGES_NOT_INSTALLED.kind, 'missing');
  });
});
