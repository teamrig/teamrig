import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hookEnvListOf } from './hook-env.ts';
import { HOOK_CONTRACT, hookKeyFileText, parseHookKeyFile } from './hook-key-file.ts';

const LIST = hookEnvListOf(['CLAUDECODE'], 'win32');

describe('hook key file (T7731, C1)', () => {
  it('reads back the key and the allowlist it was written with, on one line', () => {
    const text = hookKeyFileText({ key: 'a-hook-key', env: LIST });
    assert.equal(text.split('\n').length, 2);
    assert.deepEqual(parseHookKeyFile(text), { key: 'a-hook-key', env: LIST });
  });

  it('takes only the contract this version keeps: none named, an older or newer number and its text are no file (T8481, C2)', () => {
    const file = { key: 'a-hook-key', env: LIST };
    assert.deepEqual(parseHookKeyFile(JSON.stringify({ contract: HOOK_CONTRACT, ...file })), file);
    for (const contract of [undefined, null, HOOK_CONTRACT - 1, HOOK_CONTRACT + 1, String(HOOK_CONTRACT)]) {
      assert.equal(parseHookKeyFile(JSON.stringify({ contract, ...file })), undefined, String(contract));
    }
  });

  it('takes no file without a key and a whole list: a torn one, a key-only one', () => {
    for (const text of [
      '',
      '{"key":',
      'a-hook-key\n',
      '[]',
      JSON.stringify({ contract: HOOK_CONTRACT, key: 'a-hook-key' }),
      JSON.stringify({ contract: HOOK_CONTRACT, key: '', env: LIST }),
      JSON.stringify({ contract: HOOK_CONTRACT, key: 7, env: LIST }),
      JSON.stringify({ contract: HOOK_CONTRACT, key: 'a-hook-key', env: { ...LIST, foldCase: 'yes' } }),
    ]) {
      assert.equal(parseHookKeyFile(text), undefined, text);
    }
  });
});
