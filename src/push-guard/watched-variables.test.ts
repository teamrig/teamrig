import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isAssignment } from './launchers.ts';
import { parseShell } from './tokenizer.ts';
import { maySet, setsUnseenValue, watchedVariables } from './watched-variables.ts';

const HOME = watchedVariables('HOME');

/** The first command of a bash `line`, its leading assignments apart. */
function commandOf(line: string): Parameters<typeof maySet> {
  const words = parseShell(line, 'bash').commands[0]?.words ?? [];
  const program = words.findIndex((word) => !isAssignment(word.text));
  const at = program < 0 ? words.length : program;
  return [HOME, words.slice(0, at), words.slice(at)];
}

describe('maySet', () => {
  it('tells every form that leaves the variable with another value', () => {
    for (const line of [
      'HOME=/srv',
      'HOME+=/srv',
      'HOME[0]=/srv',
      'export HOME=/srv',
      'declare -x HOME=/srv',
      'HOME=/srv :',
      'read -r HOME',
      'printf -v HOME x',
      'printf -vHOME x',
      'for HOME in a',
      'echo ${HOME:=/srv}',
      'unset HOME',
    ]) {
      assert.equal(maySet(...commandOf(line)), true, line);
    }
  });

  it('leaves out a value for one program, another name, and a word that only prints', () => {
    for (const line of ['HOME=/srv git status', 'HOMES=/srv', 'export HOME', 'export MY_HOME=/srv', 'printf HOME', 'set HOME', 'grep HOME f', 'echo $HOME', 'unset MY_HOME']) {
      assert.equal(maySet(...commandOf(line)), false, line);
    }
  });
});

describe('setsUnseenValue', () => {
  it('tells only the forms that show no plain value', () => {
    assert.equal(setsUnseenValue(...commandOf('read HOME')), true);
    assert.equal(setsUnseenValue(...commandOf('HOME=/srv')), false);
    assert.equal(setsUnseenValue(...commandOf('export HOME=/srv')), false);
  });

  it('watches every name it was given', () => {
    const [, assignments, words] = commandOf('read cdpath');
    assert.equal(setsUnseenValue(watchedVariables('CDPATH', 'cdpath'), assignments, words), true);
    assert.equal(setsUnseenValue(HOME, assignments, words), false);
  });
});
