import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfigValue, GitConfigReader } from './invocations.ts';
import { bareMirror, gitBoolean, pushRemoteOf } from './mirror-remote.ts';

const DIR = '/work/app';

/** A config reader over fixed values; `unreadable` keys fail as a git that cannot run. */
function fakeConfig(values: Readonly<Record<string, string>>, unreadable: readonly string[] = []) {
  return {
    config: mock.fn((_dir: string, key: string): ConfigValue => {
      if (unreadable.includes(key)) {
        return { kind: 'unreadable', reason: 'exit 128: fatal: bad config line 1' };
      }
      const value = values[key];
      return value === undefined ? { kind: 'unset' } : { kind: 'set', value };
    }),
  } satisfies GitConfigReader;
}

describe('gitBoolean', () => {
  it('reads the words and integers git reads, in any case', () => {
    for (const text of ['true', 'TRUE', 'yes', 'on', ' On ', '1', '2', '-1', '+3']) {
      assert.equal(gitBoolean(text), true, text);
    }
    for (const text of ['false', 'No', 'off', '0', '-0', '+0', '00']) {
      assert.equal(gitBoolean(text), false, text);
    }
  });

  it('leaves an empty answer and any other word unknown', () => {
    // `git config --get` prints the same empty line for `mirror` (true) and `mirror =` (false).
    for (const text of ['', '  ', 'maybe', '1k', 'truee']) {
      assert.equal(gitBoolean(text), undefined, JSON.stringify(text));
    }
  });
});

describe('pushRemoteOf', () => {
  const ORIGIN = { 'remote.origin.url': 'https://example.test/app.git' };

  it("takes the branch's pushRemote, then remote.pushDefault, then the branch's remote, then origin", () => {
    const all = { 'branch.b.pushRemote': 'one', 'remote.pushDefault': 'two', 'branch.b.remote': 'three' };
    assert.deepEqual(pushRemoteOf(fakeConfig(all), DIR, 'b'), { kind: 'name', name: 'one' });
    assert.deepEqual(pushRemoteOf(fakeConfig({ ...all, 'branch.b.pushRemote': '' }), DIR, 'b'), { kind: 'name', name: 'two' });
    assert.deepEqual(pushRemoteOf(fakeConfig({ 'branch.b.remote': 'three' }), DIR, 'b'), { kind: 'name', name: 'three' });
    assert.deepEqual(pushRemoteOf(fakeConfig(ORIGIN), DIR, 'b'), { kind: 'name', name: 'origin' });
    assert.deepEqual(pushRemoteOf(fakeConfig({ 'remote.origin.pushurl': 'https://example.test/app.git' }), DIR, 'b'), { kind: 'name', name: 'origin' });
  });

  it('reads only remote.pushDefault with no branch checked out', () => {
    const reader = fakeConfig({ 'remote.pushDefault': 'two' });
    assert.deepEqual(pushRemoteOf(reader, DIR, undefined), { kind: 'name', name: 'two' });
    assert.deepEqual(
      reader.config.mock.calls.map((call) => call.arguments),
      [[DIR, 'remote.pushDefault']],
    );
    assert.deepEqual(pushRemoteOf(fakeConfig(ORIGIN), DIR, undefined), { kind: 'name', name: 'origin' });
  });

  it('is a doubt with no origin address, as git then pushes to the only remote whatever its name', () => {
    for (const reader of [fakeConfig({}), fakeConfig({ 'remote.origin.url': ' ' }), fakeConfig({ 'remote.up.url': 'https://example.test/app.git' })]) {
      for (const branch of ['b', undefined]) {
        const reading = pushRemoteOf(reader, DIR, branch);
        assert.equal(reading.kind, 'doubt');
        assert.match(reading.kind === 'doubt' ? reading.doubt : '', /no origin remote/);
      }
    }
    const unreadable = pushRemoteOf(fakeConfig({}, ['remote.origin.pushurl']), DIR, 'b');
    assert.match(unreadable.kind === 'doubt' ? unreadable.doubt : '', /git cannot read remote\.origin\.pushurl \(exit 128: fatal: bad config line 1\)/);
  });

  it('is a doubt at the first key git cannot read', () => {
    const reading = pushRemoteOf(fakeConfig({ 'branch.b.remote': 'three' }, ['remote.pushDefault']), DIR, 'b');
    assert.equal(reading.kind, 'doubt');
    assert.match(reading.kind === 'doubt' ? reading.doubt : '', /git cannot read remote\.pushDefault \(exit 128: fatal: bad config line 1\)/);
  });
});

describe('bareMirror', () => {
  it('names the remote a push mirrors to, and reads the remote the line names before any config', () => {
    const reader = fakeConfig({ 'remote.backup.mirror': 'true', 'remote.pushDefault': 'origin' });
    assert.deepEqual(bareMirror(reader, DIR, 'backup', 'b'), { kind: 'mirror', remote: 'backup' });
    assert.deepEqual(bareMirror(reader, DIR, undefined, 'b'), { kind: 'plain' });
    assert.deepEqual(bareMirror(fakeConfig({ 'remote.origin.mirror': 'false' }), DIR, 'origin', undefined), { kind: 'plain' });
  });

  it('is a doubt for a value git may read as true and for a key git cannot read', () => {
    for (const reader of [fakeConfig({ 'remote.origin.mirror': '' }), fakeConfig({ 'remote.origin.mirror': 'maybe' }), fakeConfig({}, ['remote.origin.mirror'])]) {
      const reading = bareMirror(reader, DIR, 'origin', undefined);
      assert.equal(reading.kind, 'doubt');
      assert.match(reading.kind === 'doubt' ? reading.doubt : '', /remote\.origin\.mirror/);
    }
    const missing = bareMirror(
      { config: () => ({ kind: 'unreadable', reason: 'the working folder does not exist: /gone' }) },
      '/gone',
      'origin',
      undefined,
    );
    assert.equal(missing.kind, 'doubt');
    assert.match(missing.kind === 'doubt' ? missing.doubt : '', /the working folder does not exist: \/gone/);
  });
});
