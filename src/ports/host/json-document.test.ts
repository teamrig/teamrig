import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatJsonObject, jsonSettingsDocument, NOT_A_JSON_OBJECT, parseJsonObject } from './json-document.ts';

describe('JSON settings document', () => {
  it('reads an object, a leading byte order mark skipped', () => {
    assert.deepEqual(parseJsonObject('\ufeff{"permissions":{"allow":["Read"]}}'), { ok: true, value: { permissions: { allow: ['Read'] } } });
  });

  it('refuses text that is not JSON, or JSON that is not an object, without quoting it', () => {
    for (const text of ['{"token":"s3cret"', '["s3cret"]', '"s3cret"', 'null']) {
      const answer = parseJsonObject(text);
      assert.deepEqual(answer, { ok: false, problem: NOT_A_JSON_OBJECT }, text);
      assert.doesNotMatch(answer.ok ? '' : answer.problem, /s3cret/);
    }
  });

  it('writes two-space JSON with a final line break, which reads back as the same record', () => {
    const record = { permissions: { allow: ['Read'], deny: [] }, theme: 'dark' };
    const text = formatJsonObject(record);
    assert.equal(text, `${JSON.stringify(record, null, 2)}\n`);
    assert.deepEqual(parseJsonObject(text), { ok: true, value: record });
  });

  it('puts the file where it is told, with a .json backup under the given name', () => {
    const document = jsonSettingsDocument((home) => `${home}/.host/settings.json`, 'host-settings');
    assert.equal(document.path('/people/sam'), '/people/sam/.host/settings.json');
    assert.equal(document.backupName, 'host-settings');
    assert.equal(document.backupExtension, '.json');
    assert.equal(document.parse, parseJsonObject);
    assert.equal(document.format, formatJsonObject);
  });
});
