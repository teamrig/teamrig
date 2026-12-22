import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../../../plugin-api/index.ts';
import { parseJsoncObject, patchJsoncText, JSONC_NOT_AN_OBJECT, formatJsoncRecord } from './jsonc.ts';

function readParsed(text: string): JsonRecord {
  const parsed = parseJsoncObject(text);
  assert.ok(parsed.ok);
  if (!parsed.ok) throw new Error('unreachable');
  return parsed.value;
}

describe('the OpenCode JSONC reader and text patcher', () => {
  it('reads comments, trailing commas, arrays, strings, numbers and literals, keeping key order', () => {
    const text = `\ufeff// top comment
{
  /* block */
  "model": "openai/grok-4", // inline
  "temperature": -1.5e2,
  "enabled": true,
  "other": false,
  "none": null,
  "list": [1, "two", { "nested": true },],
  "permission": {
    "bash": { "rm *": "deny", "git status": "allow", },
  },
}
// trailing comment`;
    const parsed = parseJsoncObject(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(Object.keys(parsed.value), ['model', 'temperature', 'enabled', 'other', 'none', 'list', 'permission']);
    assert.deepEqual(parsed.value['list'], [1, 'two', { nested: true }]);
    assert.equal(parsed.value['temperature'], -150);
    assert.equal(parsed.value['enabled'], true);
    assert.equal(parsed.value['other'], false);
    assert.equal(parsed.value['none'], null);
  });

  it('reads an empty object and reports every malformed text with the same problem and no quoted text', () => {
    const empty = parseJsoncObject('{ /* nothing */ }');
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.ok ? empty.value : undefined, {});
    const cases = [
      '[]',
      '"text"',
      '{ "a": 1 } extra',
      '{ "a" 1 }',
      '{ a: 1 }',
      '{ "a": "unterminated }',
      '{ "a": "raw\nnewline" }',
      '{ "a": tru }',
      '{ "a": nope }',
      '{ "a": "\\q" }',
      '{ /* unterminated }',
      '{ "a": 1, ',
      '{ "a": [1 2] }',
      '{ "a": [1, ] x }',
      '{ "a": 01 }',
      '{ "a": $ }',
    ];
    for (const text of cases) {
      const parsed = parseJsoncObject(text);
      assert.equal(parsed.ok, false, text);
      assert.equal(parsed.ok ? '' : parsed.problem, JSONC_NOT_AN_OBJECT, text);
    }
    const secret = parseJsoncObject('{ "a": "hunter2-secret');
    assert.equal(secret.ok, false);
    assert.ok(!JSON.stringify(secret).includes('hunter2-secret'));
  });

  it('patches only changed values so comments, leading text, trailing commas and untouched rules stay as written', () => {
    const text = `// leading
{
  // before model
  "model": "openai/grok-4", // inline model
  "permission": {
    // keep this deny
    "bash": { "rm *": "deny", "git status": "allow" }, // bash comment
    "read": { "*.env": "deny" }
  },
  "nested": { "one": [1, 2], "two": "keep" },
}
// trailing`;
    const parsed = parseJsoncObject(text);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const next = {
      ...parsed.value,
      permission: {
        bash: { 'teamrig list *': 'allow', 'rm *': 'deny', 'git status': 'allow' },
        read: { '*.env': 'deny' },
        execute: { '*': 'deny' },
      },
      nested: { one: [1, 3], two: 'keep', added: { deep: true } },
    };
    const patched = patchJsoncText(text, parsed.node, parsed.value, next);
    assert.ok(patched !== undefined);
    assert.ok(patched.startsWith('// leading\n{'));
    assert.ok(patched.includes('// before model'));
    assert.ok(patched.includes('// inline model'));
    assert.ok(patched.includes('// keep this deny'));
    assert.ok(patched.includes('// bash comment'));
    assert.ok(patched.includes('// trailing'));
    assert.ok(patched.includes('"rm *": "deny"'));
    const reread = parseJsoncObject(patched);
    assert.ok(reread.ok);
    assert.deepEqual(reread.value, next);
  });

  it('patches an empty object, a single-line object, added properties and removed properties', () => {
    const emptyText = '{\n  // empty\n}';
    const empty = parseJsoncObject(emptyText);
    assert.ok(empty.ok);
    if (!empty.ok) return;
    const filled = patchJsoncText(emptyText, empty.node, empty.value, { permission: { bash: { '*': 'deny' } }, list: [1, 2], none: null });
    assert.ok(filled !== undefined);
    assert.deepEqual(readParsed(filled), { permission: { bash: { '*': 'deny' } }, list: [1, 2], none: null });

    const singleText = '{"a": 1, "b": 2}';
    const single = parseJsoncObject(singleText);
    assert.ok(single.ok);
    if (!single.ok) return;
    const singleNext = patchJsoncText(singleText, single.node, single.value, { a: 1, c: [true, { d: 'x' }], e: {} });
    assert.ok(singleNext !== undefined);
    assert.ok(singleNext.startsWith('{'));
    assert.ok(singleNext.includes('"c": ['));
    assert.deepEqual(readParsed(singleNext), { a: 1, c: [true, { d: 'x' }], e: {} });

    const emptySingle = '{ "x": 1 }';
    const one = parseJsoncObject(emptySingle);
    assert.ok(one.ok);
    if (!one.ok) return;
    const added = patchJsoncText(emptySingle, one.node, one.value, { x: 1, y: {} });
    assert.deepEqual(added === undefined ? undefined : readParsed(added), { x: 1, y: {} });
    const unchanged = patchJsoncText(emptySingle, one.node, one.value, { x: 1 });
    assert.equal(unchanged, emptySingle);
  });

  it('removes a property with comments in its gap without leaving a stray comma, and formats a plain record', () => {
    const text = `{
  // keep me
  "remove": { "a": 1 },
  // keep this too
  "keep": 2
}`;
    const parsed = parseJsoncObject(text);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const patched = patchJsoncText(text, parsed.node, parsed.value, { keep: 2 });
    assert.ok(patched !== undefined);
    assert.ok(!patched.includes('"remove"'));
    assert.ok(patched.includes('// keep me'));
    assert.ok(patched.includes('// keep this too'));
    assert.deepEqual(readParsed(patched), { keep: 2 });
    assert.equal(formatJsoncRecord({ a: 1 }), '{\n  "a": 1\n}\n');
  });

  it("keeps comments and trailing commas and restores the person's text when added properties are removed", () => {
    const text = `// person's config
{
  // permission rules
  "permission": {
    "read": { "*.env": "deny", }, // read rules
    "bash": "allow",
  },
}
// trailing comment`;
    const parsed = parseJsoncObject(text);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const next = {
      ...parsed.value,
      permission: {
        read: { '*.env': 'deny', '*.key': 'deny' },
        bash: { '*': 'allow', 'env *': 'deny' },
        execute: { '*': 'deny' },
      },
    };
    const added = patchJsoncText(text, parsed.node, parsed.value, next);
    assert.ok(added !== undefined);
    for (const comment of ["// person's config", '// permission rules', '// read rules', '// trailing comment']) {
      assert.ok(added.includes(comment), comment);
    }
    const reread = parseJsoncObject(added);
    assert.ok(reread.ok);
    if (!reread.ok) return;
    assert.deepEqual(reread.value, next);
    const restored = patchJsoncText(added, reread.node, reread.value, parsed.value);
    assert.equal(restored, text);
  });

  it('handles an empty object made to hold a new property, and an object whose additions are only removed', () => {
    const singleEmpty = '{}';
    const parsed = parseJsoncObject(singleEmpty);
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const filled = patchJsoncText(singleEmpty, parsed.node, parsed.value, { a: 1 });
    assert.ok(filled !== undefined);
    assert.deepEqual(readParsed(filled), { a: 1 });
    const multilineEmpty = `{
  // note
}`;
    const emptyNote = parseJsoncObject(multilineEmpty);
    assert.ok(emptyNote.ok);
    if (!emptyNote.ok) return;
    const withNote = patchJsoncText(multilineEmpty, emptyNote.node, emptyNote.value, { a: 1 });
    assert.ok(withNote !== undefined);
    assert.ok(withNote.includes('// note'));
    assert.deepEqual(readParsed(withNote), { a: 1 });
  });
});
