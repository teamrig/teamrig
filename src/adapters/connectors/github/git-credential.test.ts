import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CredentialAsk } from '../../../plugin-api/index.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { githubGitAnswer, githubHelperScope, githubPushRights, repoOfGitPath } from './git-credential.ts';
import { RepoTokens } from './tokens.ts';

/** Put after a URL's userinfo from here, so the repository's scrub does not read `user@host` as an e-mail address. */
const HOST = 'github.com';
const ASK: CredentialAsk ={ protocol: 'https', host: 'github.com', path: 'Acme/app.git', username: undefined };

function keys(store: FakeCredentials): RepoTokens {
  return new RepoTokens(store, {});
}

/** The URL with a made-up user and password in it, as an origin can hold them. */
function withLogin(plain: string): string {
  const url = new URL(plain);
  url.username = 'some-user';
  url.password = 'some-secret';
  return url.href;
}

/** GitHub's answer to git's push request for `owner/name`: the ref list a key that can push gets. */
const RECEIVE = (repo: string): string => `https://github.com/${repo}.git/info/refs?service=git-receive-pack`;
const REF_LIST = { 'content-type': 'application/x-git-receive-pack-advertisement' };
function pushes(...repos: string[]): FakeHttp {
  const http = new FakeHttp();
  repos.forEach((repo) => http.answers('GET', RECEIVE(repo), 200, '001f# service=git-receive-pack\n0000', REF_LIST));
  return http;
}

describe('repoOfGitPath', () => {
  it('reads owner/name, with or without .git or a trailing slash, the owner in lowercase', () => {
    assert.deepEqual(repoOfGitPath('Acme/app.git'), { owner: 'acme', name: 'app' });
    assert.deepEqual(repoOfGitPath('acme/app/'), { owner: 'acme', name: 'app' });
    assert.deepEqual(repoOfGitPath('acme/my.app_2-x'), { owner: 'acme', name: 'my.app_2-x' });
  });

  it('reads no repository from any other path', () => {
    for (const path of ['', 'acme', 'acme/app/info/refs', '../app', 'acme/..', 'acme/.', 'ac%6De/app', 'acme/a%2Fb', 'ac me/app', 'acme//app']) {
      assert.equal(repoOfGitPath(path), undefined, path);
    }
  });
});

describe('githubGitAnswer', () => {
  it("gives git the owner's saved key for one of its repositories", async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    assert.deepEqual(await githubGitAnswer(ASK, keys(store)), { stdout: 'username=x-access-token\npassword=acme-key\n', note: undefined });
    assert.deepEqual(store.reads, ['teamrig-gh-acme.app', 'teamrig-gh-acme']);
  });

  it("gives git a repository's own saved key ahead of its owner's, and the owner's to its other repositories", async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key').saves('teamrig-gh-acme.app', 'app-key');
    assert.equal((await githubGitAnswer(ASK, keys(store))).stdout, 'username=x-access-token\npassword=app-key\n');
    assert.equal((await githubGitAnswer({ ...ASK, path: 'acme/site.git' }, keys(store))).stdout, 'username=x-access-token\npassword=acme-key\n');
  });

  it("answers quit, never the owner's key, when the repository's own key is saved but cannot be read", async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key').failsOn('teamrig-gh-acme.app', 'the keyring is locked');
    const answer = await githubGitAnswer(ASK, keys(store));
    assert.equal(answer.stdout, 'quit=1\n');
    assert.match(answer.note ?? '', /could not read teamrig-gh-acme\.app/u);
  });

  it('tells a push on a busy host to run again, not to unlock the store', async () => {
    const answer = await githubGitAnswer(ASK, keys(new FakeCredentials().busyOn('teamrig-gh-acme.app', 'no answer in time')));
    assert.equal(answer.stdout, 'quit=1\n');
    assert.match(answer.note ?? '', /too busy to answer in time.*rerun when the host is quieter/u);
    assert.doesNotMatch(answer.note ?? '', /unlock/u);
  });

  it('takes the host in any case, never as a suffix or with a port', async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    assert.match((await githubGitAnswer({ ...ASK, host: 'GitHub.com' }, keys(store))).stdout, /^username=/u);
    for (const host of ['evil-github.com', 'github.com.evil.example', 'github.com:443', 'api.github.com', undefined]) {
      const answer = await githubGitAnswer({ ...ASK, host }, keys(store));
      assert.equal(answer.stdout, 'quit=1\n', String(host));
      assert.match(answer.note ?? '', /keys are for github\.com/u);
    }
  });

  it('answers quit, reading no key, for any protocol but https', async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    for (const protocol of ['http', 'ssh', 'HTTPS', undefined]) {
      assert.equal((await githubGitAnswer({ ...ASK, protocol }, keys(store))).stdout, 'quit=1\n', String(protocol));
    }
    assert.deepEqual(store.reads, []);
  });

  it('answers quit for a URL naming a user, no path, or a path that is no repository', async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    assert.match((await githubGitAnswer({ ...ASK, username: 'octo' }, keys(store))).note ?? '', /names a user/u);
    assert.match((await githubGitAnswer({ ...ASK, path: undefined }, keys(store))).note ?? '', /useHttpPath true/u);
    assert.match((await githubGitAnswer({ ...ASK, path: 'acme/../globex/app' }, keys(store))).note ?? '', /no <owner>\/<name>/u);
    assert.deepEqual(store.reads, []);
  });

  it('answers quit, never a login, when no key is saved for the owner', async () => {
    const answer = await githubGitAnswer(ASK, keys(new FakeCredentials()));
    assert.equal(answer.stdout, 'quit=1\n');
    assert.match(answer.note ?? '', /no token for acme is saved as teamrig-gh-acme/u);
  });

  it('answers quit when the saved key would add a line to the answer', async () => {
    const answer = await githubGitAnswer(ASK, keys(new FakeCredentials().saves('teamrig-gh-acme', 'acme-key\nquit=0')));
    assert.equal(answer.stdout, 'quit=1\n');
    assert.match(answer.note ?? '', /no single line of text/u);
    assert.doesNotMatch(answer.note ?? '', /acme-key/u);
  });
});

describe('githubHelperScope', () => {
  it("serves https://github.com for an https origin whose owner has a saved key, in any case of the host and owner", async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    for (const url of ['https://github.com/Acme/app.git', 'https://GitHub.com/acme/app', 'https://github.com/acme/app/']) {
      assert.deepEqual(await githubHelperScope(url, keys(store), pushes('acme/app')), { urlPrefix: 'https://github.com', owner: 'acme' }, url);
    }
  });

  it('skips, reading no key, an origin that is no plain https URL of github.com itself', async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    for (const url of [
      'git@github.com:acme/app.git',
      'ssh://git@github.com/acme/app.git',
      'http://github.com/acme/app.git',
      `https://u@${HOST}/acme/app.git`,
      `https://u:p@${HOST}/acme/app.git`,
      'https://github.com:443/acme/app.git',
      'https://github.com:8443/acme/app.git',
      'https://github.com.evil.example/acme/app.git',
      'https://evil-github.com/acme/app.git',
      'https://github.com/acme/app.git?x=1',
      'https://github.com/acme/app.git#x',
      'not a url',
    ]) {
      const scope = await githubHelperScope(url, keys(store), new FakeHttp());
      assert.ok('skip' in scope, url);
      assert.match(scope.skip, /is no https:\/\/github\.com\/<owner>\/<name> URL/u, url);
    }
    assert.deepEqual(store.reads, []);
  });

  it('names a skipped origin without the login, query or fragment its URL holds', async () => {
    const shown: readonly [string, string][] = [
      [withLogin('https://github.com/acme/app.git'), 'origin https://github.com/acme/app.git is no '],
      [withLogin('https://git.example/acme/app.git'), 'origin https://git.example/acme/app.git is no '],
      ['https://github.com/acme/app.git?key=some-secret#some-user', 'origin https://github.com/acme/app.git is no '],
    ];
    for (const [url, start] of shown) {
      const scope = await githubHelperScope(url, keys(new FakeCredentials()), new FakeHttp());
      assert.ok('skip' in scope, start);
      assert.ok(scope.skip.startsWith(start), scope.skip);
      assert.doesNotMatch(scope.skip, /some-user|some-secret/u);
    }
  });

  it('does not quote an origin that is no URL with a host, or whose login a slash cuts', async () => {
    const held = withLogin('https://github.com/acme/app.git');
    for (const url of [
      held.replace(HOST, `${HOST}:port`), // a port that is no number: it does not parse
      held.replace('https://', ''), // the user reads as the scheme
      held.replace('some-user:', 'some-user/'), // the user reads as the host, the password as the path
    ]) {
      const scope = await githubHelperScope(url, keys(new FakeCredentials()), new FakeHttp());
      assert.ok('skip' in scope);
      assert.match(scope.skip, /^origin \(not shown, as it may hold a login\) is no /u);
      assert.doesNotMatch(scope.skip, /some-user|some-secret/u);
    }
  });

  it('skips an origin naming no owner/name repository', async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    for (const url of ['https://github.com/acme', 'https://github.com/acme/app/info/refs', 'https://github.com/']) {
      const scope = await githubHelperScope(url, keys(store), new FakeHttp());
      assert.ok('skip' in scope, url);
      assert.match(scope.skip, /names no <owner>\/<name> repository/u, url);
    }
    assert.deepEqual(store.reads, []);
  });

  it('skips an owner with no saved key, so git keeps the helper it had', async () => {
    const scope = await githubHelperScope('https://github.com/other/app.git', keys(new FakeCredentials().saves('teamrig-gh-acme', 'acme-key')), new FakeHttp());
    assert.ok('skip' in scope);
    assert.doesNotMatch(scope.skip, /acme-key/u);
  });

  it('skips, asking GitHub nothing, when the store refuses to read the key, and never falls back to the owner key', async () => {
    const http = new FakeHttp();
    const owner = await githubHelperScope('https://github.com/acme/app.git', keys(new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked')), http);
    assert.ok('skip' in owner);
    assert.match(owner.skip, /could not read teamrig-gh-acme .*the keyring is locked/u);
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key').failsOn('teamrig-gh-acme.app', 'the keyring is locked');
    const own = await githubHelperScope('https://github.com/acme/app.git', keys(store), http);
    assert.ok('skip' in own);
    assert.match(own.skip, /could not read teamrig-gh-acme\.app/u);
    assert.doesNotMatch(own.skip, /acme-key/u);
    assert.deepEqual(http.requests, []);
  });

  it("serves an origin whose repository alone has a saved key", async () => {
    const store = new FakeCredentials().saves('teamrig-gh-other.app', 'app-key');
    assert.deepEqual(await githubHelperScope('https://github.com/other/app.git', keys(store), pushes('other/app')), { urlPrefix: 'https://github.com', owner: 'other' });
  });
});

// worktree add wires the helper, git's only one for every worktree of the repository, only for a key GitHub lets push
// there: a key saved for a narrower use (a fine-grained key with pull-request rights and no Contents write) would make
// every push from the shared checkout and its worktrees a 403.
describe('the helper is wired only for a key that can push', () => {
  const ORIGIN = 'https://github.com/acme/app.git';

  it("asks GitHub git's own push request with the picked key, a repository's own key before its owner's", async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme.app', 'repo-key').saves('teamrig-gh-acme', 'owner-key');
    const http = pushes('acme/app');
    assert.deepEqual(await githubHelperScope(ORIGIN, keys(store), http), { urlPrefix: 'https://github.com', owner: 'acme' });
    assert.equal(http.requests.length, 1);
    const [request] = http.requests;
    assert.equal(request?.method, 'GET');
    assert.equal(request?.url, RECEIVE('acme/app'));
    assert.equal(request?.headers?.['authorization'], `Basic ${Buffer.from('x-access-token:repo-key').toString('base64')}`);
  });

  it('skips, saying why and how to undo an earlier wiring, for each key kind GitHub refuses the push', async () => {
    // 403: a fine-grained key with pull-request rights and no Contents write, or a read-only classic key;
    // 404: a fine-grained key for other repositories, which GitHub answers as if there were none; 401: a revoked key.
    for (const status of [403, 404, 401]) {
      const store = new FakeCredentials().saves('teamrig-gh-acme.app', 'pr-only-key');
      const http = new FakeHttp().answers('GET', RECEIVE('acme/app'), status, 'Write access to repository not granted.');
      const scope = await githubHelperScope(ORIGIN, keys(store), http);
      assert.ok('skip' in scope, `${status}: ${JSON.stringify(scope)}`);
      assert.match(scope.skip, new RegExp(`cannot push to acme/app .*HTTP ${status}.*Contents read and write.*--remove-section credential\\.https://github\\.com$`, 'u'), String(status));
      assert.doesNotMatch(scope.skip, /pr-only-key/u);
    }
  });

  it('skips when GitHub gives no answer teamrig can read as a ref list, so a push that works today keeps working', async () => {
    const store = new FakeCredentials().saves('teamrig-gh-acme', 'acme-key');
    const answers: readonly [string, FakeHttp][] = [
      ['unreachable', new FakeHttp().failsOn('GET', RECEIVE('acme/app'), 'the server could not be reached (ENOTFOUND)')],
      ['a server error', new FakeHttp().answers('GET', RECEIVE('acme/app'), 500)],
      ['a redirect', new FakeHttp().answers('GET', RECEIVE('acme/app'), 302, '', { location: 'https://github.com/login' })],
      ['a 200 with no ref list', new FakeHttp().answers('GET', RECEIVE('acme/app'), 200, '<html>', { 'content-type': 'text/html' })],
    ];
    for (const [what, http] of answers) {
      const scope = await githubHelperScope(ORIGIN, keys(store), http);
      assert.ok('skip' in scope, what);
      assert.match(scope.skip, /could not tell whether the key saved as teamrig-gh-acme can push to acme\/app .*; the next worktree add or merge asks again$/u, what);
      assert.doesNotMatch(scope.skip, /acme-key/u, what);
    }
  });

  it('sends no request for an origin it skips before any key is picked', async () => {
    const http = new FakeHttp();
    await githubHelperScope('https://github.com/other/app.git', keys(new FakeCredentials().saves('teamrig-gh-acme', 'acme-key')), http);
    await githubHelperScope('git@github.com:acme/app.git', keys(new FakeCredentials().saves('teamrig-gh-acme', 'acme-key')), http);
    assert.deepEqual(http.requests, []);
  });

  it('githubPushRights reads only a 200 ref list as can', async () => {
    const repo = { owner: 'acme', name: 'app' };
    assert.deepEqual(await githubPushRights(pushes('acme/app'), repo, 'k'), { kind: 'can' });
    assert.equal((await githubPushRights(new FakeHttp().answers('GET', RECEIVE('acme/app'), 403), repo, 'k')).kind, 'cannot');
    assert.equal((await githubPushRights(new FakeHttp().answers('GET', RECEIVE('acme/app'), 200), repo, 'k')).kind, 'unknown');
  });
});
