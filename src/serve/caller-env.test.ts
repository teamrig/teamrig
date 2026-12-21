import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { callerEnv } from './caller-env.ts';

describe('callerEnv', () => {
  it('on Windows reads, finds, sets and deletes a name case-blind', () => {
    const env = callerEnv({ Path: 'C:\\bin' }, 'win32');
    assert.equal(env['PATH'], 'C:\\bin');
    assert.equal('path' in env, true);
    env['PATH'] = 'D:\\bin';
    assert.deepEqual(Object.entries(env), [['Path', 'D:\\bin']]);
    delete env['PATH'];
    assert.equal(env['Path'], undefined);
    env['TEAMRIG_TEAM'] = 'app';
    assert.equal(env['teamrig_team'], 'app');
  });

  it('on Windows holds no symbol-keyed variable: reads none, sets none, deletes as a no-op', () => {
    const env = callerEnv({ Path: 'C:\\bin' }, 'win32');
    const key = Symbol('key');
    assert.equal(Reflect.get(env, key), undefined);
    assert.equal(Reflect.has(env, key), false);
    assert.equal(Reflect.set(env, key, 'x'), false);
    assert.equal(Reflect.deleteProperty(env, key), true);
    assert.equal(Reflect.getOwnPropertyDescriptor(env, key), undefined);
    assert.deepEqual(Object.entries(env), [['Path', 'C:\\bin']]);
  });

  it('on Windows gives a sent name its descriptor under any case', () => {
    const env = callerEnv({ Path: 'C:\\bin' }, 'win32');
    assert.equal(Reflect.getOwnPropertyDescriptor(env, 'PATH')?.value, 'C:\\bin');
  });

  it('elsewhere reads a name exactly as sent', () => {
    const env = callerEnv({ Path: '/usr/bin' }, 'linux');
    assert.deepEqual([env['Path'], env['PATH']], ['/usr/bin', undefined]);
  });

  it('is a copy: a run that sets a variable leaves what was sent alone', () => {
    const sent = { PATH: '/usr/bin' };
    for (const platform of ['win32', 'linux'] as const) {
      const env = callerEnv(sent, platform);
      env['PATH'] = '/elsewhere';
      assert.equal(sent.PATH, '/usr/bin');
    }
  });
});
