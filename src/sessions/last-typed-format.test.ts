import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { formatLastTyped, LAST_TYPED_FILE, parseLastTyped, type LastTyped } from './last-typed-format.ts';

const TYPED: LastTyped = { team: 'alpha', session: 'dev', tab: 'tab-1', at: '2026-11-22T18:00:00.000Z' };

describe('parseLastTyped', () => {
  it('round-trips a record', () => {
    assert.deepEqual(parseLastTyped(formatLastTyped(TYPED)), TYPED);
  });

  it('reads the line the prompt hook writes, with its trailing newline', () => {
    assert.deepEqual(parseLastTyped(`{"v":1,"team":"alpha","session":"dev","tab":"tab-1","at":"${TYPED.at}"}\n`), TYPED);
  });

  it('reads a damaged file, another format or a missing field as no record', () => {
    assert.equal(parseLastTyped('{not json'), undefined);
    assert.equal(parseLastTyped(JSON.stringify({ v: 2, team: 'alpha', session: 'dev', tab: 'tab-1', at: TYPED.at })), undefined);
    assert.equal(parseLastTyped(JSON.stringify({ v: 1, team: 'alpha', session: 'dev', at: TYPED.at })), undefined);
  });
});

describe('the last-typed format module (T5126)', () => {
  it('names the file the UI reads', () => {
    assert.equal(LAST_TYPED_FILE, 'last-typed.json');
  });

  it("imports no node: module and not core/files.ts, which teamrig-pane's sync of it refuses", () => {
    const source = readFileSync(new URL('./last-typed-format.ts', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/^import[^;]*from '([^']+)';$/gm)].map((match) => match[1]);
    assert.deepEqual(imports, ['../core/guards.ts', '../core/jsonl.ts']);
  });
});
