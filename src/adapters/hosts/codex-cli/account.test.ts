import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostAccount } from './account.ts';

describe("Codex CLI's sign-in", () => {
  it('asks the program for its login status, which asks the person nothing', () => {
    assert.deepEqual(hostAccount.statusStep, ['login', 'status']);
  });

  it('is yes when the status ends well, the login named on stderr as Codex prints it', () => {
    for (const stderr of ['Logged in using ChatGPT\n', 'Logged in using an API key - sk-***\n']) {
      assert.equal(hostAccount.signedIn({ exitCode: 0, stdout: '', stderr }), 'yes', stderr);
    }
  });

  it('is no when either stream says it is not logged in, whatever the exit code', () => {
    for (const exitCode of [0, 1]) {
      assert.equal(hostAccount.signedIn({ exitCode, stdout: '', stderr: 'Not logged in\n' }), 'no', `stderr, exit ${exitCode}`);
      assert.equal(hostAccount.signedIn({ exitCode, stdout: 'Not logged in\n', stderr: '' }), 'no', `stdout, exit ${exitCode}`);
    }
  });

  it('is unknown when the status fails for another reason, never a guess', () => {
    for (const stderr of ['', "error: unrecognized subcommand 'login'", 'Error reading the auth file']) {
      assert.equal(hostAccount.signedIn({ exitCode: 2, stdout: '', stderr }), 'unknown', stderr);
    }
  });

  it('names the step that signs the person in', () => {
    assert.equal(hostAccount.signIn, 'run codex login');
  });
});
