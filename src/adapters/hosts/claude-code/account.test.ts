import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SignInStatus } from '../../../plugin-api/index.ts';
import { hostAccount } from './account.ts';

/** A status step's end that printed `stdout`, and a line on stderr the reader must not need. */
function status(exitCode: number, stdout: string): SignInStatus {
  return { exitCode, stdout, stderr: 'a warning on stderr\n' };
}

describe("Claude Code's sign-in", () => {
  it('asks the program for its status as JSON, which asks the person nothing', () => {
    assert.deepEqual(hostAccount.statusStep, ['auth', 'status', '--json']);
  });

  it('is yes when the status says loggedIn true, and reads no other field of it', () => {
    const stdout = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.com', orgName: 'An org' });
    assert.equal(hostAccount.signedIn(status(0, stdout)), 'yes');
  });

  it('is no when the status says loggedIn false, whatever the exit code', () => {
    for (const exitCode of [0, 1]) {
      assert.equal(hostAccount.signedIn(status(exitCode, '{"loggedIn":false}')), 'no', `exit ${exitCode}`);
    }
  });

  it('finds the JSON on one line among others the program prints', () => {
    const stdout = ['A newer version is ready', '{"loggedIn":true}', ''].join('\n');
    assert.equal(hostAccount.signedIn(status(0, stdout)), 'yes');
    assert.equal(hostAccount.signedIn(status(0, 'note\r\n{"loggedIn":false}\r\n')), 'no');
  });

  it('is unknown for output it cannot read, never a guess', () => {
    for (const stdout of ['', 'error: unknown command auth', '{"loggedIn":"yes"}', '{"authMethod":"none"}', '[true]', 'null']) {
      assert.equal(hostAccount.signedIn(status(1, stdout)), 'unknown', stdout);
    }
  });

  it('names the step that signs the person in', () => {
    assert.equal(hostAccount.signIn, 'run claude, then type /login');
  });
});
