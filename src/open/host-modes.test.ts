import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostModesField, modesOf, modesText, sameModes, startModesOf, withModes } from './host-modes.ts';

const MODE = 'HOST_EXPERIMENTAL_MODE';

describe('startModesOf (T6500)', () => {
  const ON = { [MODE]: '1' };

  it('takes the environment for a start that begins its host session, and for a host that names no start kind', () => {
    for (const kind of ['new', 'cleared', undefined] as const) {
      assert.deepEqual(startModesOf(ON, 'kept', kind, undefined), { modes: ON, unapplied: undefined }, String(kind));
      assert.deepEqual(startModesOf({}, 'kept', kind, undefined), { modes: {}, unapplied: undefined }, String(kind));
    }
  });

  it('keeps the recorded modes through a compaction or a resume, and names the environment ones that differ', () => {
    for (const kind of ['compacted', 'resumed', 'forked'] as const) {
      assert.deepEqual(startModesOf(ON, 'kept', kind, {}), { modes: {}, unapplied: ON }, kind);
      assert.deepEqual(startModesOf(ON, 'kept', kind, ON), { modes: ON, unapplied: undefined }, kind);
      assert.deepEqual(startModesOf({}, 'kept', kind, ON), { modes: ON, unapplied: undefined }, `${kind}: an environment that sets none is nothing unapplied`);
    }
  });

  it('knows no modes for a resume of a host session no record holds, and names the environment ones as unapplied', () => {
    assert.deepEqual(startModesOf(ON, 'kept', 'resumed', undefined), { modes: undefined, unapplied: ON });
    assert.deepEqual(startModesOf({}, 'kept', 'resumed', undefined), { modes: undefined, unapplied: undefined });
  });

  it("takes the environment's modes for every start on a host whose resumes run in them, and names none unapplied", () => {
    for (const kind of ['new', 'cleared', 'compacted', 'resumed', 'forked', undefined] as const) {
      assert.deepEqual(startModesOf(ON, 'environment', kind, {}), { modes: ON, unapplied: undefined }, String(kind));
      assert.deepEqual(startModesOf({}, 'environment', kind, ON), { modes: {}, unapplied: undefined }, String(kind));
      assert.deepEqual(startModesOf(ON, 'environment', kind, undefined), { modes: ON, unapplied: undefined }, String(kind));
    }
  });

  it('knows none on a host that declares no mode, whatever was recorded', () => {
    assert.deepEqual(startModesOf(undefined, 'kept', 'new', undefined), { modes: undefined, unapplied: undefined });
    assert.deepEqual(startModesOf(undefined, 'kept', 'resumed', ON), { modes: undefined, unapplied: undefined });
  });
});

describe('sameModes and modesText', () => {
  it('compares names and values both ways', () => {
    assert.equal(sameModes({ [MODE]: '1' }, { [MODE]: '1' }), true);
    assert.equal(sameModes({}, {}), true);
    assert.equal(sameModes({ [MODE]: '1' }, { [MODE]: '0' }), false);
    assert.equal(sameModes({ [MODE]: '1' }, {}), false);
    assert.equal(sameModes({}, { [MODE]: '1' }), false);
    assert.equal(sameModes({ [MODE]: '1' }, { OTHER_MODE: '1' }), false);
  });

  it('spells each variable, or that none is set', () => {
    assert.equal(modesText({ [MODE]: '1', OTHER_MODE: 'x' }), `${MODE}=1, OTHER_MODE=x`);
    assert.equal(modesText({}), 'no mode variable');
  });
});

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
