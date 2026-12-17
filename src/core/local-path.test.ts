import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { localPath, slashed } from './local-path.ts';

describe('slashed', () => {
  it('turns every backslash to a slash', () => {
    assert.equal(slashed('C:\\Work\\x/y.ts'), 'C:/Work/x/y.ts');
  });
});

describe('localPath', () => {
  it('keeps a path absolute on a drive or a single root, normalised, and refuses a relative, UNC or device path', () => {
    assert.equal(localPath('C:\\Work\\x\\..\\y.ts'), 'C:/Work/y.ts');
    assert.equal(localPath('/opt/kit/d.sh'), '/opt/kit/d.sh');
    for (const path of ['hostA/s/x.js', '../x.js', 'C:x.js', '//host/s/x.js', '\\\\host\\s\\x.js', '\\\\?\\UNC\\h\\s\\x.js', '\\\\.\\pipe\\p', '/\\host\\s\\x.js', 'C:/../x.js']) {
      assert.equal(localPath(path), undefined, path);
    }
  });
});
