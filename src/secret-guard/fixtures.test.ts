import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ASSIGNED_SECRET } from '../core/secret-patterns.ts';
import { fixtureKinds, holdsMarker, isTestPath, MAX_FIXTURE_LENGTH, type FixtureSource } from './fixtures.ts';
import type { FoundSecret } from './redactor.ts';

const join = (...parts: string[]): string => parts.join('');
const KIND = ASSIGNED_SECRET.description;
const FIXTURE = join('fake', '_signing_', 'value_42');
const REAL = join('hunter', '2Prod', 'Value9x');
const SPEC = 'src/auth/login.spec.ts';
const noSecretFiles = (): boolean => false;

const assigned = (value: string, shapes: readonly string[] = [ASSIGNED_SECRET.id]): FoundSecret => ({ value, kind: KIND, shapes });
const read = (path: string, resolved: string = path): FixtureSource => ({ from: 'file', path, resolved });
/** A file whose links did not resolve: its own helper, since an `undefined` argument would take `read`'s default. */
const unresolved = (path: string): FixtureSource => ({ from: 'file', path, resolved: undefined });
const search = (...texts: string[]): FixtureSource => ({ from: 'search', texts });

describe('fixtureKinds', () => {
  it('skips the assigned-secret kind for a marked short value read from a spec file', () => {
    assert.deepEqual([...fixtureKinds([assigned(FIXTURE)], read(SPEC), noSecretFiles)], [KIND]);
  });

  it('skips none for a shell result, which names no source', () => {
    assert.equal(fixtureKinds([assigned(FIXTURE)], undefined, noSecretFiles).size, 0);
  });

  it('skips none for a read of a non-test path', () => {
    assert.equal(fixtureKinds([assigned(FIXTURE)], read('src/auth/login.ts'), noSecretFiles).size, 0);
  });

  it('skips none for a link in a test folder that resolves outside one, nor for a file whose links did not resolve', () => {
    assert.equal(fixtureKinds([assigned(FIXTURE)], read('test/prod.yaml', 'config/prod.yaml'), noSecretFiles).size, 0);
    assert.equal(fixtureKinds([assigned(FIXTURE)], unresolved(SPEC), noSecretFiles).size, 0);
    assert.equal(fixtureKinds([assigned(FIXTURE)], read('test/a.ts', 'r/fixtures/a.ts'), noSecretFiles).size, 1);
  });

  it('skips none for a value with no whole-word marker', () => {
    assert.equal(fixtureKinds([assigned(REAL)], read(SPEC), noSecretFiles).size, 0);
    assert.equal(fixtureKinds([assigned(join('at', 'testation_value_9'))], read(SPEC), noSecretFiles).size, 0);
  });

  it('skips none for a value past the length bound', () => {
    const long = join('test_', 'x'.repeat(MAX_FIXTURE_LENGTH));
    assert.equal(fixtureKinds([assigned(long)], read(SPEC), noSecretFiles).size, 0);
    assert.equal(fixtureKinds([assigned(long.slice(0, MAX_FIXTURE_LENGTH))], read(SPEC), noSecretFiles).size, 1);
  });

  it('skips none for a value another shape also found', () => {
    assert.equal(fixtureKinds([assigned(FIXTURE, [ASSIGNED_SECRET.id, 'env-assignment'])], read(SPEC), noSecretFiles).size, 0);
  });

  it('skips none when one hit of the kind qualifies and another does not', () => {
    assert.equal(fixtureKinds([assigned(FIXTURE), assigned(REAL)], read(SPEC), noSecretFiles).size, 0);
  });

  it('never skips another kind', () => {
    const token: FoundSecret = { value: FIXTURE, kind: 'GitHub token', shapes: ['github-token'] };
    assert.equal(fixtureKinds([token], read(SPEC), noSecretFiles).size, 0);
  });

  it('skips a search hit only when every line holding it opens with a test path', () => {
    const line = (prefix: string): string => join(prefix, 'const password = "', FIXTURE, '";');
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(line(`${SPEC}:12:`)), noSecretFiles).size, 1);
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(line('C:\\r\\tests\\a.ts:3:')), noSecretFiles).size, 1);
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(line(`${SPEC}:12:`), line('src/app.ts:4:')), noSecretFiles).size, 0);
  });

  it('skips no search hit whose test path stands only after the line own prefix', () => {
    const text = join('notes.md:3: see ', SPEC, ': password = "', FIXTURE, '"');
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(text), noSecretFiles).size, 0);
  });

  it('skips no search context line, whose prefix is no path', () => {
    const text = join(`${SPEC}-12-`, 'password = "', FIXTURE, '"');
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(text), noSecretFiles).size, 0);
    const dashed = join('p/prod.yaml-12-db.test.password: "', FIXTURE, '"');
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(dashed), noSecretFiles).size, 0);
  });

  it('skips no search line with no line number, whose own text may open like a test path', () => {
    const text = join('tests/a:password = "', FIXTURE, '"');
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(text), noSecretFiles).size, 0);
  });

  it('skips no search whose texts never hold the value', () => {
    assert.equal(fixtureKinds([assigned(FIXTURE)], search(`${SPEC}:1: nothing`), noSecretFiles).size, 0);
  });
});

describe('holdsMarker', () => {
  it('finds a marker bounded by the value edges, separators or a case change', () => {
    for (const value of ['test_value_1', 'value-dummy', 'a.fake.b', 'myMockSecret', 'SAMPLEKey', 'EXAMPLE_KEY', 'fixtureValue']) {
      assert.equal(holdsMarker(value), true, value);
    }
  });

  it('finds none inside a longer word', () => {
    for (const value of ['attestation_key', 'latest-value', 'contest.prize', 'mockingbird9', 'testing_value', 'test1value']) {
      assert.equal(holdsMarker(value), false, value);
    }
  });
});

describe('isTestPath', () => {
  it('takes a test folder or a test file name', () => {
    for (const path of ['a/__tests__/b.ts', 'a/test/b.ts', 'C:\\r\\tests\\b.ts', 'spec/b.rb', 'r/fixtures/b.json', 'src/b.test.ts', 'b.spec.js']) {
      assert.equal(isTestPath(path, noSecretFiles), true, path);
    }
  });

  it('refuses other paths and a folder named only like a test file', () => {
    for (const path of ['src/b.ts', 'src/testing/b.ts', 'src/test', 'contest/b.ts', 'src/b.tests.ts']) {
      assert.equal(isTestPath(path, noSecretFiles), false, path);
    }
  });

  it('refuses a secret file in a test folder, by its name or by the guard rules', () => {
    for (const path of ['test/.env', 'tests/.env.local', 'spec/secrets.json', 'fixtures/credentials.yml']) {
      assert.equal(isTestPath(path, noSecretFiles), false, path);
    }
    assert.equal(isTestPath('test/key.pem', (path) => path.endsWith('.pem')), false);
  });
});
