import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { USER_HOME } from '../testing/cli-harness.ts';
import { NO_PATHS_HOST, SHIPPED_HOST } from '../testing/host.ts';
import { loginFolderOf } from './login-folder.ts';

describe('loginFolderOf', () => {
  it("gives the host's own folder for the person of the run, and the person's home folder for a host whose folders are not known", () => {
    const run = { env: {}, platform: 'linux', userHome: USER_HOME } as const;
    assert.equal(loginFolderOf({ ...run, host: SHIPPED_HOST }), join(USER_HOME, '.claude'));
    assert.equal(loginFolderOf({ ...run, host: NO_PATHS_HOST }), USER_HOME);
  });
});
