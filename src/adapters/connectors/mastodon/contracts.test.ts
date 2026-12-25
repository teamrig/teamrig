import assert from 'node:assert/strict';
import { bind, SOCIAL_CONTRACT, type NetworkMood, type ShownPost, type SocialSubject } from '../../../conformance/index.ts';
import type { HttpClient, HttpRequest, HttpResult } from '../../../plugin-api/index.ts';
import { connectorDeps, portsOf } from '../../../testing/adapter-deps.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';

const HOST = 'social.example';
const SECRET = 'the-saved-key';
const WAIT_SECONDS = 90;

function answered(status: number, body: Readonly<Record<string, string>>, headers: Readonly<Record<string, string>> = {}): HttpResult {
  return { kind: 'answered', status, headers, body: JSON.stringify(body) };
}

/** One Mastodon server, faked behind its API as the docs give it: whose key it is, an upload, and a post. */
class FakeServer implements HttpClient {
  requests = 0;
  mood: NetworkMood | undefined;
  takesKey = true;
  readonly posts: ShownPost[] = [];
  private readonly pictures = new Map<string, ShownPost['media'][number]>();

  async send(request: HttpRequest): Promise<HttpResult> {
    this.requests += 1;
    if (!this.takesKey || request.headers?.['authorization'] !== `Bearer ${SECRET}`) {
      // It quotes the key back, as a careless server may.
      return answered(401, { error: `The access token ${SECRET} is invalid` });
    }
    if (this.mood === 'limits') {
      return answered(429, { error: 'Too many requests' }, { 'retry-after': String(WAIT_SECONDS) });
    }
    const result = await this.route(request);
    return this.mood === 'silent' ? { kind: 'failed', reason: 'the server did not answer within 30000 ms' } : result;
  }

  private route(request: HttpRequest): HttpResult | Promise<HttpResult> {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/api/v1/accounts/verify_credentials') {
      return answered(200, { username: 'project' });
    }
    if (request.method === 'POST' && pathname === '/api/v2/media') {
      return this.upload(request.headers?.['content-type'] ?? '', request.body);
    }
    if (request.method === 'POST' && pathname === '/api/v1/statuses' && typeof request.body === 'string') {
      return this.post(new URLSearchParams(request.body));
    }
    return answered(404, { error: 'Record not found' });
  }

  /** Reads the form with Node's own parser, so a body only the connector could read does not pass. */
  private async upload(type: string, body: string | Uint8Array | undefined): Promise<HttpResult> {
    if (this.mood === 'refuses-media') {
      return answered(422, { error: 'Validation failed: File content type is invalid' });
    }
    const form = await new Response(body, { headers: { 'content-type': type } }).formData();
    const file = form.get('file');
    const alt = form.get('description');
    assert.ok(file !== null && typeof file !== 'string' && typeof alt === 'string', 'the upload holds a file and its description');
    const id = String(this.pictures.size + 1);
    this.pictures.set(id, { bytes: new Uint8Array(await file.arrayBuffer()), alt });
    return answered(200, { id });
  }

  private post(fields: URLSearchParams): HttpResult {
    if (this.mood === 'refuses') {
      return answered(422, { error: "Validation failed: Text can't be blank" });
    }
    const media = fields.getAll('media_ids[]').flatMap((id) => this.pictures.get(id) ?? []);
    const url = `https://${HOST}/posts/${String(this.posts.length + 1)}`;
    this.posts.push({ url, text: fields.get('status') ?? '', media });
    return answered(200, { url });
  }
}

/** The adapter built through its own entry over a fake server, and the world that server is. */
function subject(): SocialSubject {
  const server = new FakeServer();
  const name = `teamrig-social-mastodon.${HOST}`;
  const credentials = new FakeCredentials().saves(name, SECRET);
  return {
    port: portsOf(adapter, connectorDeps({ http: server, credentials }), { instance: HOST }).social,
    world: {
      account: ['', 'project', HOST].join('@'),
      secret: SECRET,
      waitSeconds: WAIT_SECONDS,
      picture: { name: 'release.png', type: 'image/png', bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff), alt: 'The new board, in dark mode' },
      tooLong: 'x'.repeat(501),
      loseKey: async (how) => {
        if (how === 'missing') {
          await credentials.remove(name);
        } else {
          server.takesKey = false;
        }
      },
      turn: (mood) => {
        server.mood = mood;
      },
      shown: () => server.posts,
      requests: () => server.requests,
    },
  };
}

describeContracts({ side: 'connector', declaration, bound: [bind({ contract: SOCIAL_CONTRACT, make: subject })] });
