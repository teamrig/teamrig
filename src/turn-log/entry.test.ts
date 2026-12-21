import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseObject } from '../core/jsonl.ts';
import { cappedText, formatEntry, MAX_TEXT_CHARS, parseEntry, type TurnLogEntry } from './entry.ts';

const AT = '2030-01-08T10:00:00.000Z';
const TAB = '0123abcd-0000-4000-8000-00000000000a';

function lineOf(entry: TurnLogEntry): string {
  return formatEntry(entry).trim();
}

describe('turn log entry', () => {
  it('reads back what it wrote, with its version and optional fields', () => {
    const entry: TurnLogEntry = { at: AT, kind: 'reply', text: 'Fixed.', hostSession: TAB, truncated: true, upTo: 'a2' };
    const record = parseObject(lineOf(entry));
    assert.equal(record?.['v'], 2);
    assert.deepEqual(record === undefined ? undefined : parseEntry(record), entry);
    const plain: TurnLogEntry = { at: AT, kind: 'prompt', text: 'go', hostSession: TAB };
    const plainRecord = parseObject(lineOf(plain));
    assert.deepEqual(plainRecord === undefined ? undefined : parseEntry(plainRecord), plain);
    const woke: TurnLogEntry = { at: AT, kind: 'prompt', text: 'New work was handed to you.', hostSession: TAB, from: 'teamrig' };
    const wokeRecord = parseObject(lineOf(woke));
    assert.equal(wokeRecord?.['v'], 2);
    assert.deepEqual(wokeRecord === undefined ? undefined : parseEntry(wokeRecord), woke);
  });

  it('writes a line as version 2, naming the session hostSession (T6416)', () => {
    const entry: TurnLogEntry = { at: AT, kind: 'reply', text: 'Fixed.', hostSession: TAB, truncated: true, upTo: 'a2' };
    assert.equal(formatEntry(entry), `{"v":2,"at":"${AT}","kind":"reply","text":"Fixed.","hostSession":"${TAB}","truncated":true,"upTo":"a2"}\n`);
  });

  it('reads a line an older teamrig wrote, version 1 naming the session claude (T6416)', () => {
    const older = parseObject(`{"v":1,"at":"${AT}","kind":"prompt","text":"go","claude":"${TAB}","from":"teamrig"}`);
    assert.deepEqual(older === undefined ? undefined : parseEntry(older), { at: AT, kind: 'prompt', text: 'go', hostSession: TAB, from: 'teamrig' });
    assert.equal(parseEntry({ v: 1, at: AT, kind: 'prompt', text: 'go' }), undefined);
  });

  it('refuses a line of another version, an unknown kind or a missing field, and reads only truncated true and from teamrig', () => {
    const base = { v: 2, at: AT, kind: 'clear', text: 'context cleared (/clear)', hostSession: TAB };
    assert.equal(parseEntry({ ...base, v: 3 }), undefined);
    assert.equal(parseEntry({ ...base, v: 0 }), undefined);
    assert.equal(parseEntry({ ...base, kind: 'thought' }), undefined);
    assert.equal(parseEntry({ v: 2, at: AT, kind: 'clear', hostSession: TAB }), undefined);
    assert.deepEqual(parseEntry({ ...base, truncated: 'yes' }), { at: AT, kind: 'clear', text: 'context cleared (/clear)', hostSession: TAB });
    assert.deepEqual(parseEntry({ ...base, from: 'person' }), { at: AT, kind: 'clear', text: 'context cleared (/clear)', hostSession: TAB });
  });

  it('keeps the end of a text past the cap, where the answer is', () => {
    assert.deepEqual(cappedText('short'), { text: 'short', cut: false });
    const long = `${'a'.repeat(10)}${'b'.repeat(MAX_TEXT_CHARS)}`;
    assert.deepEqual(cappedText(long), { text: 'b'.repeat(MAX_TEXT_CHARS), cut: true });
  });
});
