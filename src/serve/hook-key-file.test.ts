import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hookEnvListOf } from './hook-env.ts';
import { hookKeyFileText, parseHookKeyFile } from './hook-key-file.ts';

const LIST = hookEnvListOf(['CLAUDECODE'], 'win32');

describe('hook key file (T7731, C1)', () => {
  it('reads back the key and the allowlist it was written with, on one line', () => {
    const text = hookKeyFileText({ key: 'a-hook-key', env: LIST });
    assert.equal(text.split('\n').length, 2);
    assert.deepEqual(parseHookKeyFile(text), { key: 'a-hook-key', env: LIST });
  });

  it('takes no file without a key and a whole list: a torn one, a key-only one an older start wrote', () => {
    for (const text of [
      '',
      '{"key":',
      'a-hook-key\n',
      '[]',
      JSON.stringify({ key: 'a-hook-key' }),
      JSON.stringify({ key: '', env: LIST }),
      JSON.stringify({ key: 7, env: LIST }),
      JSON.stringify({ key: 'a-hook-key', env: { ...LIST, foldCase: 'yes' } }),
    ]) {
      assert.equal(parseHookKeyFile(text), undefined, text);
    }
  });
});
