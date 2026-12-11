import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CredentialAsk } from '../plugin-api/index.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { gitKeys } from './git-keys.ts';

const ASK: CredentialAsk = { protocol: 'https', host: 'github.com', path: 'acme/app.git', username: undefined };

describe('gitKeys', () => {
  it("answers git's get with the owner's saved key, and quit for an owner with none", async () => {
    // git's get takes no https client, so it sends no request; only wiring the helper asks GitHub.
    const keys = gitKeys(new FakeCredentials().savesTokensFor(['acme']));
    assert.match((await keys.answer(ASK)).stdout, /^username=x-access-token\npassword=.+\n$/u);
    const none = await keys.answer({ ...ASK, path: 'globex/app.git' });
    assert.equal(none.stdout, 'quit=1\n');
    assert.match(none.note ?? '', /no token for globex/u);
  });

  it('wires the helper for an origin whose owner has a saved key that can push, and skips any other', async () => {
    const http = new FakeHttp().answers('GET', 'https://github.com/acme/app.git/info/refs?service=git-receive-pack', 200, '', { 'content-type': 'application/x-git-receive-pack-advertisement' });
    const keys = gitKeys(new FakeCredentials().savesTokensFor(['acme']));
    assert.deepEqual(await keys.scopeOf('https://github.com/acme/app.git', http), { urlPrefix: 'https://github.com', owner: 'acme' });
    assert.ok('skip' in (await keys.scopeOf('https://github.com/globex/app.git', http)));
    assert.ok('skip' in (await keys.scopeOf('https://gitlab.example/acme/app.git', http)));
  });

  it("picks each repository's key once for both answers", async () => {
    const store = new FakeCredentials().savesTokensFor(['acme']);
    const keys = gitKeys(store);
    await keys.scopeOf('https://github.com/acme/app.git', new FakeHttp());
    await keys.answer(ASK);
    assert.deepEqual(store.reads, ['teamrig-gh-acme.app', 'teamrig-gh-acme']);
  });
});
