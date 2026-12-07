import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SecretScanner } from '../core/secrets.ts';
import { SecretShapes } from '../core/secret-shapes.ts';
import { fileSecretFindersOf, secretFindersOf } from './finders.ts';
import { DEFAULT_SECRET_ENV_NAMES, SecretNames } from './names.ts';
import type { SecretFinder } from './redactor.ts';

/** Secret-shaped strings are assembled at runtime so none sits in the source for the scrub to flag. */
const join = (...parts: readonly string[]): string => parts.join('');
const VALUE = join('Xk29', 'fjq0Lm', '7Pqa');

const found = (finders: readonly SecretFinder[], text: string): string[] => finders.flatMap((finder) => finder.hitsIn(text).map(({ id }) => id));

describe('secretFindersOf', () => {
  it("finds by the rules' shapes, then a secret variable's value", () => {
    const finders = secretFindersOf({ shapes: new SecretShapes(['INTERNAL-[0-9]+']), names: new SecretNames(DEFAULT_SECRET_ENV_NAMES) });
    assert.deepEqual(found(finders, join('INTERNAL-1234 DB_PASS', 'WORD=', VALUE)), ['config-1', 'env-assignment']);
  });
});

describe('fileSecretFindersOf', () => {
  const finders = fileSecretFindersOf(['INTERNAL-[0-9]+'], ['^MY_VAULT_']);

  it('passes prose naming a secret variable or a password key, which the register text scan refuses (T6722)', () => {
    const prose = [
      'Usage: DB_PASSWORD=x sets the store login',
      'the filter flags env-style keys (DB_PASSWORD=, CLIENT_SECRET=, api_secret=<value>)',
      "a login's password: `user` stays in the vault",
    ];
    for (const line of prose) {
      assert.notEqual(new SecretScanner().find(line), undefined, line);
      assert.deepEqual(found(finders, line), [], line);
    }
  });

  it("finds a default secret variable's value, a quoted literal and a team's pattern", () => {
    assert.deepEqual(found(finders, join('DB_PASS', 'WORD=', VALUE)), ['env-assignment']);
    assert.deepEqual(found(finders, `${join('pass', 'word')}: "${VALUE}"`), ['assigned-secret']);
    assert.deepEqual(found(finders, 'ticket INTERNAL-1234'), ['config-1']);
  });

  it("finds the value of a variable only a team's envNames call secret", () => {
    const named = join('MY_VAULT_', 'LOGIN=', VALUE);
    assert.deepEqual(found(fileSecretFindersOf([], []), named), []);
    assert.deepEqual(found(finders, named), ['env-assignment']);
  });
});
