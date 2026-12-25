import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectorAdapterProblems, type JsonRecord, type SocialPort, type SocialPost } from '../../../plugin-api/index.ts';
import { connectorDeps, portsOf } from '../../../testing/adapter-deps.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';

const HOST = 'social.example';
const KEY = `teamrig-social-mastodon.${HOST}`;
const STATUSES = `https://${HOST}/api/v1/statuses`;
const MEDIA = `https://${HOST}/api/v2/media`;
const WHOSE_KEY = `https://${HOST}/api/v1/accounts/verify_credentials`;
const POSTED = `{"url":"https://${HOST}/posts/1"}`;

const POST: SocialPost = { id: 'batch 1/ä', text: 'Hello', media: [] };
const WITH_PICTURE: SocialPost = { ...POST, media: [{ name: 'a.png', type: 'image/png', bytes: Uint8Array.of(1), alt: 'A board' }] };

function socialOver(http: FakeHttp, section: JsonRecord = {}, credentials = new FakeCredentials().saves(KEY, 'the-token')): SocialPort {
  return portsOf(adapter, connectorDeps({ http, credentials }), { instance: HOST, ...section }).social;
}

/** The problems the adapter reports of `section`. */
function problemsOf(section: JsonRecord): readonly string[] {
  const problems: string[] = [];
  adapter.configure(section, (key, problem) => problems.push(`${key} ${problem}`));
  return problems;
}

describe('the Mastodon adapter (#3933)', () => {
  it('enters through defineSocialConnector with its declaration', () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(connectorAdapterProblems(adapter), []);
  });

  it('reads one key, named for its server, and posts with it there', async () => {
    const http = new FakeHttp().answers('POST', STATUSES, 200, POSTED);
    const credentials = new FakeCredentials().saves(KEY, 'the-token\n');
    assert.deepEqual(await socialOver(http, {}, credentials).publish(POST), { kind: 'published', url: `https://${HOST}/posts/1` });
    assert.deepEqual(credentials.reads, [KEY]);
    assert.equal(http.requests[0]?.headers?.['authorization'], 'Bearer the-token');
  });

  it('posts publicly by default, and as its config says when it does', async () => {
    const http = new FakeHttp().answers('POST', STATUSES, 200, POSTED);
    await socialOver(http).publish(POST);
    await socialOver(http, { visibility: 'unlisted', language: 'en' }).publish(POST);
    assert.deepEqual(
      http.requests.map((request) => ('body' in request ? request.body : undefined)),
      ['status=Hello&visibility=public', 'status=Hello&visibility=unlisted&language=en'],
    );
  });

  it("gives the server the post's id as its idempotency key, the same each time the post is tried", async () => {
    const http = new FakeHttp().answers('POST', STATUSES, 200, POSTED);
    const social = socialOver(http);
    await social.publish(POST);
    await social.publish(POST);
    assert.deepEqual(
      http.requests.map((request) => request.headers?.['idempotency-key']),
      ['batch%201%2F%C3%A4', 'batch%201%2F%C3%A4'],
    );
  });

  it('holds a post to the length its config names, 500 without one', () => {
    const long = { ...POST, text: 'x'.repeat(501) };
    assert.deepEqual(socialOver(new FakeHttp()).problems(long), ['it is 501 characters with its link, and the server takes 500']);
    assert.deepEqual(socialOver(new FakeHttp(), { maxCharacters: 501 }).problems(long), []);
  });

  it('reports each key it cannot read by its name, and takes a section with only an instance', () => {
    assert.deepEqual(problemsOf({ instance: HOST }), []);
    assert.deepEqual(problemsOf({ instance: HOST, visibility: 'direct', language: 'English', maxCharacters: 0 }), [
      'visibility must be one of public, unlisted, not "direct"',
      'language must be a language\'s two letters in lower case (en), not "English"',
      'maxCharacters must be a whole number above 0, not 0',
    ]);
  });
});

describe('what a Mastodon post came to (#3933)', () => {
  it("is unknown on a server's error or an answer with no address: the post may be public", async () => {
    for (const [status, body] of [[502, ''], [200, '{}'], [200, '{"url":"http://social.example/1"}']] as const) {
      assert.equal((await socialOver(new FakeHttp().answers('POST', STATUSES, status, body)).publish(POST)).kind, 'unknown', `${String(status)} ${body}`);
    }
  });

  it('is failed when the server sends the request elsewhere, and says which key to look at', async () => {
    const answer = await socialOver(new FakeHttp().answers('POST', STATUSES, 301)).publish(POST);
    assert.deepEqual(answer, { kind: 'failed', reason: `${HOST} answered 301: check that connectors.mastodon.instance names the server itself` });
  });

  it('is failed, with nothing posted, while a picture is not wholly taken', async () => {
    const uploads = [new FakeHttp().failsOn('POST', MEDIA, 'no answer'), new FakeHttp().answers('POST', MEDIA, 503), new FakeHttp().answers('POST', MEDIA, 202, '{"id":"7"}'), new FakeHttp().answers('POST', MEDIA, 200, '{}')];
    for (const http of uploads) {
      assert.equal((await socialOver(http).publish(WITH_PICTURE)).kind, 'failed');
      assert.deepEqual(http.requests.map((request) => request.url), [MEDIA]);
    }
  });
});

describe("the check of a Mastodon key (#3933)", () => {
  it('names the scopes a refused key needs, and the oldest server that has them', async () => {
    const answer = await socialOver(new FakeHttp().answers('GET', WHOSE_KEY, 403, '{"error":"outside the authorized scopes"}')).check();
    assert.deepEqual(answer, { kind: 'key-refused', reason: `${HOST} answered 403: outside the authorized scopes; the key needs the scopes profile, write:statuses and write:media, and a server older than Mastodon 4.3 has no profile scope, so no key of it can be checked` });
  });

  it('tells a locked store and a text that is no token from a key the server refuses, asking the server nothing', async () => {
    const http = new FakeHttp();
    assert.deepEqual(await socialOver(http, {}, new FakeCredentials().failsOn(KEY, 'it is locked')).check(), { kind: 'key-locked', reason: `the key ${KEY} could not be read: it is locked` });
    const spaced = await socialOver(http, {}, new FakeCredentials().saves(KEY, 'two words')).check();
    assert.deepEqual(spaced, { kind: 'key-refused', reason: `what is saved as ${KEY} is no access token: one has no space or line end` });
    assert.equal(http.requests.length, 0);
  });

  it('is failed when the answer names no account', async () => {
    assert.equal((await socialOver(new FakeHttp().answers('GET', WHOSE_KEY, 200, '{}')).check()).kind, 'failed');
  });
});
