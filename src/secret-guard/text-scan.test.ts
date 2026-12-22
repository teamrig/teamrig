import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SecretShapeHit } from '../core/secret-shapes.ts';
import { SecretShapes } from '../core/secret-shapes.ts';
import { EnvAssignments } from './env-assignments.ts';
import { DEFAULT_SECRET_ENV_NAMES, SecretNames } from './names.ts';
import type { SecretFinder } from './redactor.ts';
import { secretFindersOf } from './finders.ts';
import { textFindings } from './text-scan.ts';

// Secret-shaped values are built at run time, so none sits in this file.
const glue = (...parts: string[]): string => parts.join('');
const TOKEN = glue('gh', 'p_', 'b2'.repeat(18));
const VALUE = glue('Qx7mRt', '_Lp4wZn');

/** A finder that gives the hits it was made with, whatever the text, to hold the line mapping alone. */
class FixedFinder implements SecretFinder {
  private readonly hits: readonly SecretShapeHit[];

  constructor(hits: readonly SecretShapeHit[]) {
    this.hits = hits;
  }

  hitsIn(): readonly SecretShapeHit[] {
    return this.hits;
  }
}

const hit = (value: string, description = 'test kind'): SecretShapeHit => ({ id: 'test', description, value });

describe('textFindings', () => {
  it('names each line a value starts on, the first being 1, once per line and kind, in line order', () => {
    const text = ['clean', `a ${VALUE}`, 'clean', `${VALUE} and ${VALUE}`].join('\n');
    const finders = [new FixedFinder([hit(VALUE), hit(VALUE)]), new FixedFinder([hit(VALUE, 'other kind')])];

    assert.deepEqual(textFindings(text, finders), [
      { line: 2, description: 'test kind' },
      { line: 2, description: 'other kind' },
      { line: 4, description: 'test kind' },
      { line: 4, description: 'other kind' },
    ]);
  });

  it('names a value spanning lines by the line it starts on', () => {
    const value = glue('first', '\n', 'second');

    assert.deepEqual(textFindings(`top\n${value}\nend`, [new FixedFinder([hit(value)])]), [{ line: 2, description: 'test kind' }]);
  });

  it('keeps a hit whose value the text does not hold as written, with no line, so no secret drops unnamed', () => {
    assert.deepEqual(textFindings('plain text', [new FixedFinder([hit(VALUE)])]), [{ line: undefined, description: 'test kind' }]);
  });

  it('finds nothing in a clean text, and nothing from an empty value', () => {
    assert.deepEqual(textFindings('const port = 8080;\n', secretFindersOf({ shapes: new SecretShapes(), names: new SecretNames(DEFAULT_SECRET_ENV_NAMES) })), []);
    assert.deepEqual(textFindings('any', [new FixedFinder([hit('')])]), []);
  });

  it("finds by the redactor's finders a built-in shape and a secret variable's value, by line", () => {
    const text = ['# notes', `token ${TOKEN}`, glue('API_', 'KEY=', VALUE)].join('\n');
    const finders = secretFindersOf({ shapes: new SecretShapes(), names: new SecretNames(DEFAULT_SECRET_ENV_NAMES) });

    assert.deepEqual(
      textFindings(text, finders).map(({ line }) => line),
      [2, 3],
    );
    assert.equal(textFindings(glue('API_', 'KEY=', VALUE), [new EnvAssignments(new SecretNames(DEFAULT_SECRET_ENV_NAMES))]).length, 1);
  });
});
