import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../../core/guards.ts';
import { GITHUB_KEY_CHECK_URL } from '../../issues/github-key-check.ts';
import { repoTokenName, tokenName } from '../../issues/token-names.ts';
import { CliHarness, TEAM } from '../../testing/cli-harness.ts';
import { FakeCredentials } from '../../testing/fake-credentials.ts';
import { FakeHttp } from '../../testing/fake-http.ts';
import { FakeTerminal } from '../../testing/fake-terminal.ts';
import { EXIT } from '../runtime.ts';
import { scopesOf } from './key.ts';

const REPOS_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web', 'globex/api', 'acme/api'] } };
const WEB = repoTokenName('acme/web') ?? '';

/** GitHub answering the key check as it does for a fine-grained key of `login` that expires on 2030-03-01. */
function github(login: string = 'octo'): FakeHttp {
  return new FakeHttp().answers('GET', GITHUB_KEY_CHECK_URL, 200, JSON.stringify({ login }), { 'github-authentication-token-expiration': '2030-03-01 00:00:00 UTC' });
}

/** A person at a terminal typing `key` into the store's save command, which saves it under the name it was given. */
function typing(store: FakeCredentials, key: string): FakeTerminal {
  return new FakeTerminal(true).answers((request) => {
    const [name] = request.args;
    if (name !== undefined) {
      store.saves(name, key);
    }
    return { kind: 'exited', code: 0 };
  });
}

describe('teamrig key list', () => {
  it("lists each owner's key and each repository's own, saved or not, and never prints a key", async () => {
    const store = new FakeCredentials().saves(tokenName('acme'), 'acme-secret').saves(WEB, 'web-secret').failsOn(tokenName('globex'), 'keyring locked');
    const run = await new CliHarness(REPOS_TEAM).run(['key', 'list'], { credentials: store });
    assert.equal(run.code, EXIT.ok);
    assert.deepEqual(run.stdout, [
      `acme  ${tokenName('acme')}  saved`,
      `acme/api  ${repoTokenName('acme/api') ?? ''}  missing: its owner's key reaches it`,
      `acme/web  ${WEB}  saved`,
      `globex  ${tokenName('globex')}  unreadable: keyring locked`,
      `globex/api  ${repoTokenName('globex/api') ?? ''}  missing: its owner's key reaches it`,
    ]);
    assert.doesNotMatch(run.stdout.join('\n'), /secret/u);
  });

  it('says how keys are named when the team lists no repository', async () => {
    const run = await new CliHarness(TEAM).run(['key', 'list'], { credentials: new FakeCredentials() });
    assert.equal(run.code, EXIT.ok);
    assert.match(run.stdout.join('\n'), /no repository in github\.repos.*teamrig key add <owner\|owner\/name>/u);
  });
});

describe('scopesOf', () => {
  it('gives each owner once, before its repositories, all in lowercase and sorted', () => {
    assert.deepEqual(
      scopesOf(['Acme/Web', 'acme/api']).map((scope) => scope.scope),
      ['acme', 'acme/api', 'acme/web'],
    );
  });
});

describe('teamrig key add', () => {
  it("runs the store's own save command in the person's terminal, then reads the key back and checks it", async () => {
    const store = new FakeCredentials();
    const terminal = typing(store, 'typed-key');
    const http = github();
    const run = await new CliHarness(REPOS_TEAM).run(['key', 'add', 'Acme/Web'], { credentials: store, keys: { keeper: store, terminal }, http });
    assert.equal(run.code, EXIT.ok);
    assert.deepEqual(terminal.ran, [FakeCredentials.saving(WEB)]);
    assert.match(run.stdout.join('\n'), /saving a key for acme\/web/u);
    assert.match(run.stdout.join('\n'), /saved: acme\/web now uses/u);
    assert.match(run.stdout.join('\n'), /octo, unknown, rights set per repository, expires 2030-03-01/u);
    assert.equal(http.requests[0]?.headers?.['authorization'], 'Bearer typed-key');
    assert.doesNotMatch([...run.stdout, ...run.stderr].join('\n'), /typed-key/u);
  });

  it('says it replaces a key saved under the name before', async () => {
    const store = new FakeCredentials().saves(tokenName('acme'), 'old-key');
    const run = await new CliHarness(TEAM).run(['key', 'add', 'acme'], { credentials: store, keys: { keeper: store, terminal: typing(store, 'new-key') }, http: github() });
    assert.equal(run.code, EXIT.ok);
    assert.match(run.stdout.join('\n'), /replacing the key for acme/u);
  });

  it('fails, the key kept, when GitHub refuses the key just saved', async () => {
    const store = new FakeCredentials();
    const http = new FakeHttp().answers('GET', GITHUB_KEY_CHECK_URL, 401);
    const run = await new CliHarness(TEAM).run(['key', 'add', 'acme'], { credentials: store, keys: { keeper: store, terminal: typing(store, 'bad-key') }, http });
    assert.equal(run.code, EXIT.failed);
    assert.match(run.stderr.join('\n'), /GitHub refuses the key for acme \(401\)/u);
  });

  it('refuses a run with no person at a terminal, running nothing', async () => {
    const store = new FakeCredentials();
    const terminal = new FakeTerminal(false);
    const run = await new CliHarness(TEAM).run(['key', 'add', 'acme'], { credentials: store, keys: { keeper: store, terminal } });
    assert.equal(run.code, EXIT.refused);
    assert.match([...run.stdout, ...run.stderr].join('\n'), /only from a person's own terminal/u);
    assert.deepEqual(terminal.ran, []);
  });

  it('refuses what is no GitHub owner or owner/name, running nothing', async () => {
    const store = new FakeCredentials();
    const terminal = new FakeTerminal(true);
    const run = await new CliHarness(TEAM).run(['key', 'add', 'acme/web/x'], { credentials: store, keys: { keeper: store, terminal } });
    assert.equal(run.code, EXIT.refused);
    assert.deepEqual(terminal.ran, []);
  });

  it("fails before asking for the key when the store's tool is refused, running nothing", async () => {
    const store = new FakeCredentials().writerRefused('C:\\repo\\cmdkey.exe is inside C:\\repo');
    const terminal = new FakeTerminal(true);
    const run = await new CliHarness(TEAM).run(['key', 'add', 'acme'], { credentials: store, keys: { keeper: store, terminal } });
    assert.equal(run.code, EXIT.failed);
    assert.match(run.stderr.join('\n'), /cmdkey\.exe is inside C:\\repo; nothing new is saved for acme/u);
    assert.doesNotMatch(run.stdout.join('\n'), /paste it at the prompt/u);
    assert.deepEqual(terminal.ran, []);
  });

  it('fails when the save command fails, or ends with nothing saved', async () => {
    const store = new FakeCredentials();
    const failing = new FakeTerminal(true).answers(() => ({ kind: 'exited', code: 1 }));
    const failed = await new CliHarness(TEAM).run(['key', 'add', 'acme'], { credentials: store, keys: { keeper: store, terminal: failing } });
    assert.equal(failed.code, EXIT.failed);
    assert.match(failed.stderr.join('\n'), /save command exited 1; nothing new is saved/u);
    const empty = await new CliHarness(TEAM).run(['key', 'add', 'acme'], { credentials: store, keys: { keeper: store, terminal: new FakeTerminal(true) } });
    assert.equal(empty.code, EXIT.failed);
    assert.match(empty.stderr.join('\n'), /is not there/u);
  });
});

describe('teamrig key check', () => {
  it("checks each saved key the team's repositories may use, skipping a missing one, never printing a key", async () => {
    const store = new FakeCredentials().saves(tokenName('acme'), 'ghp_acme').saves(WEB, 'github_pat_web');
    const http = new FakeHttp().answers('GET', GITHUB_KEY_CHECK_URL, 200, '{"login":"octo"}', { 'x-oauth-scopes': 'repo' });
    const run = await new CliHarness(REPOS_TEAM).run(['key', 'check'], { credentials: store, http });
    assert.equal(run.code, EXIT.ok);
    assert.deepEqual(
      http.requests.map((request) => request.headers?.['authorization']),
      ['Bearer ghp_acme', 'Bearer github_pat_web'],
    );
    assert.equal(run.stdout[0], `acme  ${tokenName('acme')}  octo, classic, scopes repo, no expiry`);
    assert.match(run.stdout.join('\n'), /warning: a classic key reaches every repository/u);
    assert.match(run.stdout.join('\n'), new RegExp(`acme/web  ${WEB.replace('.', '\\.')}  octo, fine-grained`, 'u'));
    assert.doesNotMatch([...run.stdout, ...run.stderr].join('\n'), /ghp_acme|github_pat_web/u);
  });

  it('checks the one scope named, and fails when nothing is saved for it', async () => {
    const store = new FakeCredentials().saves(tokenName('acme'), 'github_pat_acme');
    const ok = await new CliHarness(TEAM).run(['key', 'check', 'acme'], { credentials: store, http: github() });
    assert.equal(ok.code, EXIT.ok);
    const none = await new CliHarness(TEAM).run(['key', 'check', 'globex'], { credentials: store, http: github() });
    assert.equal(none.code, EXIT.failed);
    assert.match(none.stderr.join('\n'), /no key is saved for globex/u);
  });

  it('fails on a key GitHub refuses, an unreadable one or no answer', async () => {
    const store = new FakeCredentials().saves(tokenName('acme'), 'k').failsOn(tokenName('globex'), 'keyring locked');
    const refused = await new CliHarness(TEAM).run(['key', 'check', 'acme'], { credentials: store, http: new FakeHttp().answers('GET', GITHUB_KEY_CHECK_URL, 401) });
    assert.equal(refused.code, EXIT.failed);
    assert.match(refused.stderr.join('\n'), /revoked, expired or mistyped/u);
    const locked = await new CliHarness(TEAM).run(['key', 'check', 'globex'], { credentials: store, http: github() });
    assert.equal(locked.code, EXIT.failed);
    assert.match(locked.stderr.join('\n'), /unreadable: keyring locked/u);
    const offline = await new CliHarness(TEAM).run(['key', 'check', 'acme'], { credentials: store, http: new FakeHttp().failsOn('GET', GITHUB_KEY_CHECK_URL, 'GitHub could not be reached') });
    assert.equal(offline.code, EXIT.failed);
    assert.match(offline.stderr.join('\n'), /could not check the key for acme: GitHub could not be reached/u);
  });
});

describe('teamrig key remove', () => {
  it('removes the saved key and says to revoke it at GitHub', async () => {
    const store = new FakeCredentials().saves(WEB, 'web-key');
    const run = await new CliHarness(TEAM).run(['key', 'remove', 'acme/web'], { credentials: store, keys: { keeper: store, terminal: new FakeTerminal(true) } });
    assert.equal(run.code, EXIT.ok);
    assert.deepEqual(store.removes, [WEB]);
    assert.match(run.stdout.join('\n'), /revoke it at https:\/\/github\.com\//u);
  });

  it('removes nothing when nothing is saved, and fails on a failed remove', async () => {
    const empty = new FakeCredentials();
    const none = await new CliHarness(TEAM).run(['key', 'remove', 'acme'], { credentials: empty, keys: { keeper: empty, terminal: new FakeTerminal(true) } });
    assert.equal(none.code, EXIT.ok);
    assert.deepEqual(empty.removes, []);
    const stuck = new FakeCredentials().saves(tokenName('acme'), 'k').removeFailsOn(tokenName('acme'), 'access denied');
    const failed = await new CliHarness(TEAM).run(['key', 'remove', 'acme'], { credentials: stuck, keys: { keeper: stuck, terminal: new FakeTerminal(true) } });
    assert.equal(failed.code, EXIT.failed);
    assert.match(failed.stderr.join('\n'), /access denied/u);
  });

  it('refuses a run with no person at a terminal', async () => {
    const store = new FakeCredentials().saves(tokenName('acme'), 'k').saves('teamrig-jira-acme', 'k');
    for (const which of [['acme'], ['--credential', 'teamrig-jira-acme']]) {
      const run = await new CliHarness(TEAM).run(['key', 'remove', ...which], { credentials: store, keys: { keeper: store, terminal: new FakeTerminal(false) } });
      assert.equal(run.code, EXIT.refused, which.join(' '));
    }
    assert.deepEqual(store.removes, []);
  });
});

describe('teamrig key remove --credential (T7386)', () => {
  const TOKEN = 'teamrig-jira-acme';
  const SIGN_IN = 'teamrig-jira-oauth-acme';

  it("removes the one credential named and says that credential's own page to revoke it on", async () => {
    const store = new FakeCredentials().saves(TOKEN, 'token-secret').saves(SIGN_IN, 'sign-in-secret');
    const options = { credentials: store, keys: { keeper: store, terminal: new FakeTerminal(true) } };
    const signIn = await new CliHarness(TEAM).run(['key', 'remove', '--credential', SIGN_IN], options);
    assert.equal(signIn.code, EXIT.ok);
    assert.deepEqual(store.removes, [SIGN_IN]);
    assert.match(signIn.stdout.join('\n'), /^removed teamrig-jira-oauth-acme, the site's OAuth sign-in, .* from the test store; it works until you revoke it at https:\/\/id\.atlassian\.com\//u);

    const token = await new CliHarness(TEAM).run(['key', 'remove', '--credential', TOKEN], options);
    assert.deepEqual(store.removes, [SIGN_IN, TOKEN]);
    assert.match(token.stdout.join('\n'), /^removed teamrig-jira-acme, the site's API token, from the test store; /u);
    assert.doesNotMatch([...signIn.stdout, ...signIn.stderr, ...token.stdout, ...token.stderr].join('\n'), /-secret|github\.com/u);
  });

  it('removes nothing when nothing is saved under the name, which is no failure', async () => {
    const empty = new FakeCredentials();
    const none = await new CliHarness(TEAM).run(['key', 'remove', '--credential', TOKEN], { credentials: empty, keys: { keeper: empty, terminal: new FakeTerminal(true) } });
    assert.deepEqual([none.code, none.stdout], [EXIT.ok, ["nothing is saved as teamrig-jira-acme, the site's API token; nothing to remove"]]);
    assert.deepEqual(empty.removes, []);
  });

  it('refuses a name no shipped connector declares, and a scope beside the flag', async () => {
    const names = ['git:https://github.com', tokenName('acme'), 'teamrig-jira-', 'teamrig-jira-acme/x', 'jira'];
    const store = names.reduce((held, name) => held.saves(name, 'k'), new FakeCredentials().saves(TOKEN, 'k'));
    const options = { credentials: store, keys: { keeper: store, terminal: new FakeTerminal(true) } };
    for (const name of names) {
      const refused = await new CliHarness(TEAM).run(['key', 'remove', '--credential', name], options);
      assert.deepEqual([refused.code, refused.stdout], [EXIT.refused, [`REFUSED ${JSON.stringify(name)} is no credential a connector teamrig ships reads; nothing removed`]]);
    }
    const both = await new CliHarness(TEAM).run(['key', 'remove', 'acme', '--credential', TOKEN], options);
    assert.equal(both.code, EXIT.usage);
    assert.deepEqual(store.removes, []);
  });
});
