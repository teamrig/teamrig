import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FolderNames } from './folder-names.ts';
import { modeRecordingsOf } from './recorded-modes.ts';

const NAMES = new FolderNames({ cwd: '/work/app', temp: '/tmp', home: '/u' });

describe('modeRecordingsOf', () => {
  it('gives each input by its launch word, its placeholders filled', () => {
    const text = JSON.stringify({ host: 'claude-code', version: '9.8.7', inputs: { plan: { cwd: '{{cwd}}', permission_mode: 'plan' } } });
    assert.deepEqual(modeRecordingsOf(text, NAMES), { version: '9.8.7', inputs: { plan: { cwd: '/work/app', permission_mode: 'plan' } } });
  });

  it('refuses a file that is not JSON, lacks its facts or holds a mode with no input', () => {
    assert.throws(() => modeRecordingsOf('{', NAMES), /^Error: modes\.json is not JSON: /);
    for (const facts of [[], {}, { version: '9.8.7' }, { inputs: {} }]) {
      assert.throws(() => modeRecordingsOf(JSON.stringify(facts), NAMES), { message: 'modes.json needs a text "version" and an object "inputs"' });
    }
    assert.throws(() => modeRecordingsOf(JSON.stringify({ version: '9.8.7', inputs: { plan: 'plan' } }), NAMES), { message: 'modes.json gives plan no hook input' });
  });
});
