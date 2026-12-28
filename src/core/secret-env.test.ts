import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PARKED_VARIABLES } from './child-env.ts';
import { ENV } from './home.ts';
import { SECRET_ENV_LIMITS } from './secret-env-limits.ts';
import { OWN_VARIABLES, secretEnvInForce, SYSTEM_VARIABLES, takenSecretEnv, type ReliedVariables } from './secret-env.ts';

/** What the adapters declare, as a caller hands it over. */
const RELIED: ReliedVariables = { names: ['AGENT_RUN', 'Agent_Home'], terminals: ['Pane_Host'] };
const NONE: ReliedVariables = { names: [], terminals: [] };

function droppedOf(names: readonly string[], relied: ReliedVariables = RELIED): readonly (readonly [string, string])[] {
  return takenSecretEnv(names, relied).dropped.map(({ name, why }) => [name, why]);
}

describe('takenSecretEnv', () => {
  it('takes each variable name once, in the order given, whatever its case', () => {
    assert.deepEqual(takenSecretEnv(['TERM_KEY', '_socket', 'Pane9', 'term_key', 'TERM_KEY'], RELIED), { taken: ['TERM_KEY', '_socket', 'Pane9'], dropped: [] });
    assert.deepEqual(takenSecretEnv([], RELIED), { taken: [], dropped: [] });
  });

  it('drops what is no variable name and takes the rest', () => {
    const longest = 'A'.repeat(SECRET_ENV_LIMITS.nameLength);
    const bad = ['', ' ', '9KEY', 'TERM-KEY', 'TERM KEY', 'TERM_KEY=x', 'TERM_KEY\n', 'TÉRM', '*', `${longest}A`];
    const { taken, dropped } = takenSecretEnv(['FIRST', ...bad, longest], RELIED);
    assert.deepEqual(taken, ['FIRST', longest]);
    assert.deepEqual(dropped, bad.map((name) => ({ name, why: 'name' })));
  });

  it('takes the first good names up to the cap: a dropped or repeated one uses up no place', () => {
    const good = Array.from({ length: SECRET_ENV_LIMITS.names + 2 }, (_, index) => `KEY_${index}`);
    const { taken, dropped } = takenSecretEnv(['NOT A NAME', 'PATH', 'KEY_0', ...good], RELIED);
    assert.deepEqual(taken, good.slice(0, SECRET_ENV_LIMITS.names));
    assert.deepEqual(dropped, [
      { name: 'NOT A NAME', why: 'name' },
      { name: 'PATH', why: 'needed' },
      { name: 'KEY_16', why: 'count' },
      { name: 'KEY_17', why: 'count' },
    ]);
  });

  for (const name of [...SYSTEM_VARIABLES, ...OWN_VARIABLES, ...PARKED_VARIABLES]) {
    it(`never takes ${name}, in any case`, () => {
      assert.deepEqual(droppedOf([name]), [[name, 'needed']]);
      assert.deepEqual(droppedOf([name.toLowerCase()]), [[name.toLowerCase(), 'needed']]);
    });
  }

  it("never takes a variable of teamrig's own, nor one of the locale", () => {
    for (const name of [...Object.values(ENV), 'TEAMRIG_', 'teamrig_anything', 'LC_MESSAGES', 'lc_time']) {
      assert.deepEqual(droppedOf([name]), [[name, 'needed']], name);
    }
    assert.deepEqual(droppedOf(['TEAMRIGS', 'MY_TEAMRIG_KEY', 'LCD_KEY']), []);
  });

  it('never takes a variable that tells git or gh where to work, in any case', () => {
    const git = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_SSH', 'GIT_SSH_COMMAND', 'git_dir'];
    for (const name of [...git, 'GH_CONFIG_DIR', 'gh_config_dir']) {
      assert.deepEqual(droppedOf([name]), [[name, 'needed']], name);
    }
    assert.deepEqual(droppedOf(['GITHUB_KEY', 'MY_GIT_KEY', 'GH_CONFIG_DIR_KEY']), []);
  });

  it('never takes a variable a host adapter declares, in any case', () => {
    assert.deepEqual(droppedOf(['agent_run', 'AGENT_HOME', 'AGENT_KEY']), [['agent_run', 'needed'], ['AGENT_HOME', 'needed']]);
    assert.deepEqual(droppedOf(['AGENT_RUN'], NONE), []);
  });

  it('never takes the variable a terminal declares nor one that begins with it and _, in any case', () => {
    for (const name of ['Pane_Host', 'PANE_HOST', 'PANE_HOST_PANE', 'pane_host_pane']) {
      assert.deepEqual(droppedOf([name]), [[name, 'needed']], name);
    }
    assert.deepEqual(droppedOf(['PANE_HOSTX', 'PANE', 'MY_PANE_HOST']), []);
    assert.deepEqual(droppedOf(['PANE_HOST', 'PANE_HOST_PANE'], NONE), []);
  });

  it('takes the variables of an ssh agent and a proxy, which a host may name', () => {
    const names = ['SSH_AUTH_SOCK', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
    assert.deepEqual(takenSecretEnv(names, RELIED), { taken: names, dropped: [] });
  });

  it('lists each name it never takes in upper case, once', () => {
    const names = [...SYSTEM_VARIABLES, ...OWN_VARIABLES, ...PARKED_VARIABLES];
    assert.deepEqual(names, [...new Set(names.map((name) => name.toUpperCase()))]);
  });
});

describe('secretEnvInForce', () => {
  it("joins every host's names, each once, without those never taken", () => {
    assert.deepEqual(secretEnvInForce([['TERM_KEY', 'PATH'], [], ['term_key', 'OTHER_KEY', 'AGENT_RUN', 'PANE_HOST_PANE', 'TEAMRIG_HOME']], RELIED), ['TERM_KEY', 'OTHER_KEY']);
    assert.deepEqual(secretEnvInForce([], RELIED), []);
  });

  it('holds more names than one host may give', () => {
    const lists = ['A', 'B'].map((host) => Array.from({ length: SECRET_ENV_LIMITS.names }, (_, index) => `${host}_${index}`));
    assert.deepEqual(secretEnvInForce(lists, NONE), lists.flat());
  });
});
