import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HttpClient, HttpRequest, HttpResult } from '../../../plugin-api/index.ts';
import { TokenReadError, type RepoAccess, type RepoTokens } from './tokens.ts';
import { githubVisibility, githubVisibilityLookup } from './visibility.ts';

/** Saved keys that give `access` for every repository, asked for each one. */
function tokensGiving(access: RepoAccess | TokenReadError, asked: string[] = []): Pick<RepoTokens, 'accessFor'> {
  return {
    accessFor: (repo) => {
      asked.push(repo);
      return Promise.resolve(access);
    },
  };
}

describe('githubVisibilityLookup: the key the team saved (#3599 slice 1)', () => {
  it("sends the repository's saved key as a Bearer header, and none when no key can be used", async () => {
    const sent: HttpRequest[] = [];
    const asked: string[] = [];
    const access: RepoAccess = { env: { GH_TOKEN: 'saved-key' }, owner: 'acme', scope: 'acme', credential: 'teamrig-gh-acme', save: 'save it' };
    assert.equal(await githubVisibilityLookup(tokensGiving(access, asked), answering(ok('{"private":true}'), sent))('acme/web'), 'private');
    assert.deepEqual(asked, ['acme/web']);
    assert.equal(sent[0]?.headers?.['authorization'], 'Bearer saved-key');
    await githubVisibilityLookup(tokensGiving(new TokenReadError('teamrig-gh-acme', 'acme', 'locked', 'save it')), answering(ok('{"private":false}'), sent))('acme/web');
    assert.equal(sent[1]?.headers?.['authorization'], undefined);
  });
});

/** An HTTP client that answers every request with `result`, keeping the requests. */
function answering(result: HttpResult, sent: HttpRequest[] = []): HttpClient {
  return {
    send: (request) => {
      sent.push(request);
      return Promise.resolve(result);
    },
  };
}

const ok = (body: string): HttpResult => ({ kind: 'answered', status: 200, headers: {}, body });

describe('githubVisibility: what GitHub says of a repository (#3599 slice 1)', () => {
  it('reads the private field of a 200 answer, sending the saved key only when there is one', async () => {
    const sent: HttpRequest[] = [];
    assert.equal(await githubVisibility(answering(ok('{"private":true}'), sent), 'acme/web', 'k'), 'private');
    assert.equal(await githubVisibility(answering(ok('{"private":false}'), sent), 'acme/web', undefined), 'public');
    assert.equal(sent[0]?.url, 'https://api.github.com/repos/acme/web');
    assert.equal(sent[0]?.headers?.['authorization'], 'Bearer k');
    assert.equal(sent[1]?.headers?.['authorization'], undefined);
  });

  it('gives unknown for a failure, any other status, or a body it cannot read', async () => {
    for (const result of [
      { kind: 'failed', reason: 'timeout' },
      { kind: 'answered', status: 404, headers: {}, body: '{}' },
      ok('not json'),
      ok('{"private":"yes"}'),
    ] as const satisfies readonly HttpResult[]) {
      assert.equal(await githubVisibility(answering(result), 'acme/web', 'k'), 'unknown', JSON.stringify(result));
    }
  });
});
