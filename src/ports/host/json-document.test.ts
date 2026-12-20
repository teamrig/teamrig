import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatJsonObject, jsonDenyListEdit, jsonSettingsDocument, NOT_A_JSON_OBJECT, parseJsonObject } from './json-document.ts';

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

describe('JSON deny list edit', () => {
  const edit = jsonDenyListEdit('permissions', 'deny');
  const own = { theme: 'dark', permissions: { allow: ['Read'], deny: ['Read(./own)'], mode: 'plan' } };

  it('adds the missing lines after the person\'s own, every other key kept', () => {
    const answer = edit.add(formatJsonObject(own), ['Read(~/.ssh/**)', 'Read(./own)', 'Read(~/.aws/**)', 'Read(~/.ssh/**)']);
    assert.deepEqual(answer.ok && JSON.parse(answer.value), {
      theme: 'dark',
      permissions: { allow: ['Read'], deny: ['Read(./own)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'], mode: 'plan' },
    });
  });

  it('writes a new file when there is none, and a list into an object that has none', () => {
    const created = edit.add(undefined, ['Read(~/.ssh/**)']);
    assert.deepEqual(created, { ok: true, value: formatJsonObject({ permissions: { deny: ['Read(~/.ssh/**)'] } }) });
    const listed = edit.add('{"theme":"dark"}', ['Read(~/.ssh/**)']);
    assert.deepEqual(listed.ok && JSON.parse(listed.value), { theme: 'dark', permissions: { deny: ['Read(~/.ssh/**)'] } });
  });

  it('keeps the text as it is, byte for byte, when every line is held or none is taken out', () => {
    const text = '{ "permissions": { "deny": ["Read(~/.ssh/**)"] } }';
    assert.deepEqual(edit.add(text, ['Read(~/.ssh/**)']), { ok: true, value: text });
    assert.deepEqual(edit.remove(text, ['Read(~/.aws/**)']), { ok: true, value: text });
  });

  it('takes out exactly the given lines, the person\'s own kept', () => {
    const added = edit.add(formatJsonObject(own), ['Read(~/.ssh/**)']);
    assert.ok(added.ok);
    assert.deepEqual(edit.remove(added.value, ['Read(~/.ssh/**)']), { ok: true, value: formatJsonObject(own) });
  });

  it('refuses a file it cannot read, or whose object or list has another shape, without quoting it', () => {
    assert.deepEqual(edit.add('{"token":"s3cret"', ['x']), { ok: false, problem: NOT_A_JSON_OBJECT });
    assert.deepEqual(edit.add('{"permissions":"s3cret"}', ['x']), { ok: false, problem: 'permissions is not an object' });
    assert.deepEqual(edit.remove('{"permissions":{"deny":"s3cret"}}', ['x']), { ok: false, problem: 'permissions.deny is not a list of texts' });
    assert.deepEqual(edit.remove('{"permissions":{"deny":[1]}}', ['x']), { ok: false, problem: 'permissions.deny is not a list of texts' });
  });
});
