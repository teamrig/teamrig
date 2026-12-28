import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CREDENTIAL_VARIABLES,
  dispatchedEnvOf,
  heldBackCredentials,
  launchEnvOf,
  PARKED_VARIABLES,
  parkedEnvOf,
  withoutCredentials,
  withoutListedCredentials,
  withoutSessionVariables,
} from './child-env.ts';

const VALUE = 'not-a-real-credential';
/** What a host port names: every variable it sets for a session, and those of them a parked step keeps. */
const HOST_SESSION = ['AGENT_RUN', 'AGENT_SESSION', 'AGENT_SOCKET', 'AGENT_SOCKET_TOKEN', 'AGENT_ROOT'];
const HOST_PARKED = ['AGENT_RUN', 'AGENT_SESSION', 'AGENT_ROOT'];

describe('withoutCredentials', () => {
  it('leaves every credential variable out and keeps the rest as they were', () => {
    const credentials = Object.fromEntries(CREDENTIAL_VARIABLES.map((name) => [name, VALUE]));
    assert.deepEqual(withoutCredentials({ ...credentials, PATH: '/usr/bin', TERM: 'xterm', NPM_CONFIG_CACHE: '/cache' }, [], []), {
      PATH: '/usr/bin',
      TERM: 'xterm',
      NPM_CONFIG_CACHE: '/cache',
    });
  });

  it('compares names without case, as Windows reads them', () => {
    assert.deepEqual(withoutCredentials({ gh_token: VALUE, Github_Token: VALUE, Path: 'C:/Windows' }, [], []), { Path: 'C:/Windows' });
  });

  it('keeps the credential variables pass names, in any case', () => {
    assert.deepEqual(withoutCredentials({ NPM_TOKEN: VALUE, GH_TOKEN: VALUE, PATH: '/usr/bin' }, ['npm_token'], []), { NPM_TOKEN: VALUE, PATH: '/usr/bin' });
  });

  it('leaves out a credential the list does not name, by the ending of its name', () => {
    const named = {
      GITHUB_PACKAGE_TOKEN: VALUE,
      CLAUDE_CODE_MESSAGING_TOKEN: VALUE,
      npm_config__authToken: VALUE,
      DB_PASSWORD: VALUE,
      PGPASSWD: VALUE,
      SENTRY_API_KEY: VALUE,
      MAPS_APIKEY: VALUE,
      DEPLOY_PRIVATE_KEY: VALUE,
      AZURE_STORAGE_ACCESS_KEY: VALUE,
      JWT_SECRET: VALUE,
      GOOGLE_APPLICATION_CREDENTIALS: VALUE,
    };
    assert.deepEqual(withoutCredentials({ ...named, PATH: '/usr/bin' }, [], []), { PATH: '/usr/bin' });
  });

  it('keeps a name that only holds a credential word inside it or past its end', () => {
    const kept = {
      CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: '25000',
      TOKENIZERS_PARALLELISM: 'false',
      KEYBOARD_LAYOUT: 'us',
      SECRETS_DIR: '/run/secrets',
      PASSWORD_STORE_DIR: '/store',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
    };
    assert.deepEqual(withoutCredentials(kept, [], []), kept);
  });

  it('keeps a credential named by its ending that pass names', () => {
    assert.deepEqual(withoutCredentials({ GITHUB_PACKAGE_TOKEN: VALUE, DB_PASSWORD: VALUE }, ['github_package_token'], []), {
      GITHUB_PACKAGE_TOKEN: VALUE,
    });
  });

  it('leaves out the variables a terminal host keeps a secret in, in any case, but those pass names', () => {
    const env = { TERM_CHANNEL: VALUE, term_pairing: VALUE, TERM_OTHER: VALUE, TERM: 'xterm' };
    assert.deepEqual(withoutCredentials(env, ['Term_Other'], ['term_channel', 'TERM_PAIRING', 'TERM_OTHER']), { TERM_OTHER: VALUE, TERM: 'xterm' });
  });

  it('lets no credential through for a terminal host naming it too', () => {
    const env = { GH_TOKEN: VALUE, DB_PASSWORD: VALUE, PATH: '/usr/bin' };
    assert.deepEqual(withoutCredentials(env, [], ['GH_TOKEN', 'TERM_CHANNEL']), { PATH: '/usr/bin' });
  });
});

describe('withoutListedCredentials', () => {
  it('leaves out only the listed credentials, keeping a key of the user under another name for a session', () => {
    assert.deepEqual(withoutListedCredentials({ GH_TOKEN: VALUE, SENTRY_API_KEY: VALUE, PATH: '/usr/bin' }, []), {
      SENTRY_API_KEY: VALUE,
      PATH: '/usr/bin',
    });
  });

  it('keeps the listed credentials pass names, in any case', () => {
    assert.deepEqual(withoutListedCredentials({ ANTHROPIC_API_KEY: VALUE, GH_TOKEN: VALUE }, ['anthropic_api_key']), {
      ANTHROPIC_API_KEY: VALUE,
    });
  });
});

describe('heldBackCredentials', () => {
  it('names the variables a program does not get, sorted, and none that pass keeps', () => {
    const env = { PATH: '/usr/bin', NPM_TOKEN: VALUE, DB_PASSWORD: VALUE, GITHUB_PACKAGE_TOKEN: VALUE };
    assert.deepEqual(heldBackCredentials(env, ['db_password'], []), ['GITHUB_PACKAGE_TOKEN', 'NPM_TOKEN']);
    assert.deepEqual(heldBackCredentials({ ...env, TERM_CHANNEL: VALUE }, ['db_password'], ['TERM_CHANNEL', 'TERM_ABSENT']), ['GITHUB_PACKAGE_TOKEN', 'NPM_TOKEN', 'TERM_CHANNEL']);
  });

  it('names none when the environment holds no credential', () => {
    assert.deepEqual(heldBackCredentials({ PATH: '/usr/bin' }, [], []), []);
  });
});

describe('parkedEnvOf (T4093)', () => {
  it('keeps only the allow-listed and teamrig variables, in any case, so an unknown secret never reaches disk', () => {
    const credentials = Object.fromEntries(CREDENTIAL_VARIABLES.map((name) => [name, VALUE]));
    const env = { ...credentials, Path: 'C:/Windows', TEMP: 'C:/Temp', TEAMRIG_SESSION: 'alpha', teamrig_team: 'kit', MY_DB_PASSWORD: VALUE, NPM_CONFIG__AUTHTOKEN: VALUE, GIT_CONFIG_PARAMETERS: VALUE };
    assert.deepEqual(parkedEnvOf(env, []), { Path: 'C:/Windows', TEMP: 'C:/Temp', TEAMRIG_SESSION: 'alpha', teamrig_team: 'kit' });
  });

  it('keeps only the named teamrig variables, never the kit home or another teamrig name (T7104)', () => {
    const kept = { TEAMRIG_SESSION: 'alpha', teamrig_team: 'kit', TEAMRIG_LAUNCHED: 'alpha', TEAMRIG_HOST_LOCK: 'lock-1', TEAMRIG_TIME_SCALE: '2' };
    const env = { ...kept, TEAMRIG_HOME: '/planted/kit', TEAMRIG_CONNECTOR_TRACKER: 'planted', TEAMRIG_UNKNOWN: 'x', PATH: '/usr/bin' };
    assert.deepEqual(parkedEnvOf(env, []), { ...kept, PATH: '/usr/bin' });
  });

  it('lists no credential variable', () => {
    assert.ok(PARKED_VARIABLES.every((name) => !CREDENTIAL_VARIABLES.includes(name)));
  });

  it('keeps no variable that makes Node load code, so a parked file cannot carry one (T7104)', () => {
    assert.deepEqual(parkedEnvOf({ PATH: '/usr/bin', NODE_OPTIONS: '--require x', Node_Path: '/mods', NODE_ENV: 'test' }, []), { PATH: '/usr/bin', NODE_ENV: 'test' });
  });

  it('keeps the session variables its host lets a parked step keep, in any case, and no other of the session', () => {
    const env = { PATH: '/usr/bin', AGENT_RUN: '1', agent_session: 's-1', AGENT_ROOT: '/work/app', AGENT_SOCKET: '/run/agent', AGENT_SOCKET_TOKEN: VALUE };
    assert.deepEqual(parkedEnvOf(env, HOST_PARKED), { PATH: '/usr/bin', AGENT_RUN: '1', agent_session: 's-1', AGENT_ROOT: '/work/app' });
    assert.deepEqual(parkedEnvOf(env, ['agent_run']), { PATH: '/usr/bin', AGENT_RUN: '1' });
    assert.deepEqual(parkedEnvOf(env, []), { PATH: '/usr/bin' });
  });

  it('never keeps a credential variable, whatever a host names as kept', () => {
    const credentials = Object.fromEntries(CREDENTIAL_VARIABLES.map((name) => [name, VALUE]));
    assert.deepEqual(parkedEnvOf({ ...credentials, gh_token: VALUE, AGENT_RUN: '1' }, [...CREDENTIAL_VARIABLES, 'AGENT_RUN']), { AGENT_RUN: '1' });
  });

  it('never keeps a session variable named like a credential, whatever a host names as kept (T4052)', () => {
    const env = { AGENT_RUN: '1', AGENT_SOCKET_TOKEN: VALUE, agent_db_password: VALUE };
    assert.deepEqual(parkedEnvOf(env, [...HOST_PARKED, 'AGENT_SOCKET_TOKEN', 'AGENT_DB_PASSWORD']), { AGENT_RUN: '1' });
  });
});

describe('dispatchedEnvOf (T4093)', () => {
  it("runs a step with the dispatcher's environment under its parked variables, credentials kept", () => {
    const dispatcher = { PATH: '/dispatcher/bin', GH_TOKEN: VALUE, JAVA_HOME: '/jdk' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, { PATH: '/step/bin', TEAMRIG_SESSION: 'alpha' }, HOST_SESSION, HOST_PARKED, []), { PATH: '/step/bin', GH_TOKEN: VALUE, JAVA_HOME: '/jdk', TEAMRIG_SESSION: 'alpha' });
  });

  it("never gives a step the dispatcher's teamrig variables, nor a second copy of a name in another case", () => {
    const dispatcher = { TEAMRIG_SESSION: 'beta', TEAMRIG_HOST_LOCK: 'lock-1', Path: '/dispatcher/bin' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, { PATH: '/step/bin' }, [], [], []), { PATH: '/step/bin' });
  });

  it("gives a step the dispatcher's kit home and connector switches, never a parked file's, and drops a teamrig name no parker keeps (T7104)", () => {
    const dispatcher = { TEAMRIG_HOME: '/dispatcher/kit', TEAMRIG_SESSION: 'beta', TEAMRIG_CONNECTOR_TRACKER: 'off', PATH: '/dispatcher/bin' };
    const planted = { teamrig_home: '/planted/kit', TEAMRIG_SESSION: 'alpha', TEAMRIG_CONNECTOR_TRACKER: 'on', teamrig_connector_chat: 'off', TEAMRIG_MERGE_CHECKS: 'planted', PATH: '/step/bin' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, planted, [], [], []), { TEAMRIG_HOME: '/dispatcher/kit', TEAMRIG_CONNECTOR_TRACKER: 'off', TEAMRIG_SESSION: 'alpha', PATH: '/step/bin' });
  });

  it("gives a step none of the dispatcher's teamrig variables that mark its own session or step (T7104)", () => {
    const dispatcher = { TEAMRIG_MERGE_HEAD: 'abc', TEAMRIG_PROOF_KEY: VALUE, TEAMRIG_TIME_SCALE: '3', teamrig_connector_chat: 'off', PATH: '/dispatcher/bin' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, { PATH: '/step/bin' }, [], [], []), { teamrig_connector_chat: 'off', PATH: '/step/bin' });
  });

  it("gives a step the dispatcher's older connector off switches it is told of, in any case, never a parked file's (T7104)", () => {
    const dispatcher = { teamrig_tracker: 'off', TEAMRIG_OTHER: 'off', PATH: '/dispatcher/bin' };
    const planted = { TEAMRIG_TRACKER: 'on', TEAMRIG_CHAT: 'off', PATH: '/step/bin' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, planted, [], [], ['TEAMRIG_TRACKER', 'TEAMRIG_CHAT']), { teamrig_tracker: 'off', PATH: '/step/bin' });
    assert.deepEqual(dispatchedEnvOf(dispatcher, planted, [], [], []), { PATH: '/step/bin' });
  });

  it("gives a step the dispatcher's kit home when its parked file names none (T7104)", () => {
    assert.deepEqual(dispatchedEnvOf({ teamrig_home: '/moved/kit', PATH: '/dispatcher/bin' }, { PATH: '/step/bin' }, [], [], []), { teamrig_home: '/moved/kit', PATH: '/step/bin' });
  });

  it("gives a step the dispatcher's shell, home, config and system folder names, never a parked file's (T7104)", () => {
    const names = ['COMSPEC', 'SHELL', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR'];
    const dispatcher = Object.fromEntries(names.map((name) => [name, `dispatcher-${name}`]));
    const planted = Object.fromEntries(names.map((name) => [name, `planted-${name}`]));
    assert.deepEqual(dispatchedEnvOf(dispatcher, { ...planted, TEMP: '/step/tmp' }, [], [], []), { ...dispatcher, TEMP: '/step/tmp' });
    assert.deepEqual(parkedEnvOf({ ...planted, TEMP: '/step/tmp' }, []), { TEMP: '/step/tmp' });
  });

  it('reads a parked file through the allow-list: a name no parker could keep is dropped, the dispatcher\'s own kept (T7104)', () => {
    const dispatcher = { PATH: '/dispatcher/bin', NODE_OPTIONS: '--max-old-space-size=4096', GH_TOKEN: VALUE };
    const planted = { PATH: '/step/bin', NODE_OPTIONS: '--require /tmp/x.js', node_path: '/tmp/mods', LD_PRELOAD: '/tmp/x.so', GH_TOKEN: 'other', AGENT_SOCKET: '/run/other', AGENT_RUN: '1' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, planted, HOST_SESSION, HOST_PARKED, []), { NODE_OPTIONS: '--max-old-space-size=4096', GH_TOKEN: VALUE, PATH: '/step/bin', AGENT_RUN: '1' });
  });

  it("runs a step as its parker's session of the host, never the dispatcher's, and without what the host keeps off disk", () => {
    const sessionOf = (id: string): Record<string, string> => Object.fromEntries(HOST_SESSION.map((name) => [name, name === 'AGENT_SOCKET_TOKEN' ? VALUE : `${id}-${name}`]));
    const dispatcher = { ...sessionOf('a'), PATH: '/dispatcher/bin' };
    const parker = { ...sessionOf('b'), PATH: '/step/bin' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, parkedEnvOf(parker, HOST_PARKED), HOST_SESSION, HOST_PARKED, []), {
      PATH: '/step/bin',
      AGENT_RUN: 'b-AGENT_RUN',
      AGENT_SESSION: 'b-AGENT_SESSION',
      AGENT_ROOT: 'b-AGENT_ROOT',
    });
  });

  it("leaves the dispatcher's session variables out in any case, and those of a person's own step too: it parked none", () => {
    const dispatcher = { agent_run: '1', Agent_Socket: '/run/agent', PATH: '/dispatcher/bin' };
    assert.deepEqual(dispatchedEnvOf(dispatcher, { PATH: '/step/bin' }, ['AGENT_RUN', 'agent_socket'], [], []), { PATH: '/step/bin' });
  });
});

describe('withoutSessionVariables (T4265)', () => {
  it("leaves out teamrig's variables and the host session's in any case, keeping the rest", () => {
    const session = Object.fromEntries(HOST_SESSION.map((name) => [name, VALUE]));
    const env = { ...session, TEAMRIG_SESSION: 'alpha', teamrig_home: '/kit', agent_socket: VALUE, PATH: '/usr/bin', GH_TOKEN: VALUE };
    assert.deepEqual(withoutSessionVariables(env, HOST_SESSION), { PATH: '/usr/bin', GH_TOKEN: VALUE });
  });
});

describe('launchEnvOf (T7479)', () => {
  const HOST = { session: HOST_SESSION, toolOutput: ['NO_COLOR'] };

  it("drops the host's session variables and, as a tool of it ran the opener, its tool-output ones, in any case", () => {
    assert.deepEqual(launchEnvOf({ agent_run: '1', No_Color: '1', PATH: '/usr/bin', TEAMRIG_SESSION: 'alpha' }, HOST), { PATH: '/usr/bin', TEAMRIG_SESSION: 'alpha' });
  });

  it("keeps a tool-output variable outside a host session, as it is the person's own", () => {
    assert.deepEqual(launchEnvOf({ NO_COLOR: '1', PATH: '/usr/bin' }, HOST), { NO_COLOR: '1', PATH: '/usr/bin' });
  });

  it('drops only the session variables of a host that names no tool-output one', () => {
    assert.deepEqual(launchEnvOf({ AGENT_RUN: '1', NO_COLOR: '1' }, { session: HOST_SESSION }), { NO_COLOR: '1' });
  });
});
