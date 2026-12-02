import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostModesField, modesOf, withModes } from './host-modes.ts';

const MODE = 'HOST_EXPERIMENTAL_MODE';

describe('modesOf', () => {
  it('keeps the declared variables set to a value, by their declared name, and no other', () => {
    assert.deepEqual(modesOf({ [MODE]: '1', OTHER: 'x' }, [MODE], 'linux'), { [MODE]: '1' });
  });

  it('reads a Windows name in any case, and leaves out a blank or unset one', () => {
    assert.deepEqual(modesOf({ host_experimental_mode: '1' }, [MODE], 'win32'), { [MODE]: '1' });
    assert.deepEqual(modesOf({ [MODE]: '  ' }, [MODE], 'linux'), {});
    assert.deepEqual(modesOf({}, [MODE], 'linux'), {});
  });

  it('reads a POSIX name by its exact spelling', () => {
    assert.deepEqual(modesOf({ host_experimental_mode: '1' }, [MODE], 'linux'), {});
  });
});

describe('withModes', () => {
  it('sets a recorded mode the resuming environment lacks', () => {
    assert.deepEqual(withModes({ PATH: '/bin' }, [MODE], { [MODE]: '1' }), { PATH: '/bin', [MODE]: '1' });
  });

  it('leaves out a declared mode the host session ran without, in any case', () => {
    assert.deepEqual(withModes({ PATH: '/bin', host_experimental_mode: '1' }, [MODE], {}), { PATH: '/bin' });
  });

  it('keeps the environment as it is when nothing was recorded or the host declares no mode', () => {
    const env = { PATH: '/bin', [MODE]: '1' };
    assert.deepEqual(withModes(env, [MODE], undefined), env);
    assert.deepEqual(withModes(env, [], {}), env);
  });

  it('sets no recorded variable the host no longer declares', () => {
    assert.deepEqual(withModes({}, [MODE], { [MODE]: '1', RETIRED_MODE: '1' }), { [MODE]: '1' });
  });
});

describe('hostModesField', () => {
  it('reads an object of text values', () => {
    assert.deepEqual(hostModesField({ [MODE]: '1' }), { [MODE]: '1' });
    assert.deepEqual(hostModesField({}), {});
  });

  it('reads a missing or damaged field as none', () => {
    assert.equal(hostModesField(undefined), undefined);
    assert.equal(hostModesField('1'), undefined);
    assert.equal(hostModesField([MODE]), undefined);
    assert.equal(hostModesField({ [MODE]: 1 }), undefined);
  });
});
