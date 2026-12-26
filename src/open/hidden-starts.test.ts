import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HIDDEN_STARTS } from './hidden-starts.ts';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
const NAMED_START = /\.startHidden\(\s*'([^']+)'/g;

/** The names given to `startHidden` in a source text, in order. */
function namedStarts(text: string): readonly string[] {
  return [...text.matchAll(NAMED_START)].flatMap((match) => match[1] ?? []);
}

/** The text of every source file under src, the specs left out. */
function sources(): readonly string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => readFileSync(join(SRC, file), 'utf8'));
}

describe('HIDDEN_STARTS', () => {
  // The compiler holds each call to a name of the list; this holds the list to the calls.
  it('lists each hidden start once in the code, and none that nothing starts', () => {
    assert.deepEqual(sources().flatMap(namedStarts).sort(), Object.keys(HIDDEN_STARTS).sort());
  });

  it('says every rule of each start in words', () => {
    for (const [name, rules] of Object.entries(HIDDEN_STARTS)) {
      for (const [rule, text] of Object.entries(rules)) {
        assert.notEqual(text.trim(), '', `${name}: ${rule}`);
      }
    }
  });

  it('reads the name of a start on the line of the call or the next', () => {
    assert.deepEqual(namedStarts("await processes.startHidden('one', request);\nprocesses.startHidden(\n  'two',\n  {"), ['one', 'two']);
  });
});
