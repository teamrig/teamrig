import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBodyReader, stayingCaller } from '../testing/serve-request.ts';
import { SECURITY_HEADERS } from './app.ts';
import type { ServeReply, ServeRequest } from './listener.ts';
import { readRoute, type ReadOutcome } from './read-route.ts';

function request(method: string, query = ''): ServeRequest {
  return { method, path: '/api/read', query: new URLSearchParams(query), headers: new Map(), readBody: fakeBodyReader(), left: stayingCaller() };
}

function answered(reply: ServeReply): Extract<ServeReply, { kind: 'answer' }> {
  assert.equal(reply.kind, 'answer');
  return reply;
}

/** A read side that answers `outcome` and keeps each query it was asked. */
function answering(outcome: ReadOutcome): { readonly asked: string[]; readonly route: ReturnType<typeof readRoute> } {
  const asked: string[] = [];
  const route = readRoute(async (query) => {
    asked.push(query.toString());
    return outcome;
  });
  return { asked, route };
}

describe('readRoute', () => {
  it('answers JSON lines, one per document, that no one stores, under the security headers', async () => {
    const { asked, route } = answering({ kind: 'answers', answers: [{ document: 'tasks' }, { document: 'plan' }] });
    const reply = answered(await route(request('GET', 'documents=tasks,plan&team=app')));
    assert.deepEqual(
      [reply.status, reply.body, reply.headers['content-type'], reply.headers['cache-control'], asked],
      [200, '{"document":"tasks"}\n{"document":"plan"}\n', 'application/x-ndjson; charset=utf-8', 'no-store', ['documents=tasks%2Cplan&team=app']],
    );
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(reply.headers[name], value);
    }
  });

  it('answers a query read cannot take with read\'s own words, and one it refuses with REFUSED, both 400', async () => {
    const usage = answered(await answering({ kind: 'usage', message: 'read needs a document' }).route(request('GET')));
    const refused = answered(await answering({ kind: 'refused', message: 'no team ops' }).route(request('GET')));
    assert.deepEqual([usage.status, usage.body, refused.status, refused.body], [400, 'read needs a document\n', 400, 'REFUSED no team ops\n']);
  });

  it('reads on GET alone, never asking the read side otherwise', async () => {
    const { asked, route } = answering({ kind: 'answers', answers: [] });
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      assert.equal(answered(await route(request(method, 'documents=tasks'))).status, 405);
    }
    assert.deepEqual(asked, []);
  });
});
