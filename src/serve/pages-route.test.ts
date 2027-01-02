import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBodyReader, stayingCaller } from '../testing/serve-request.ts';
import type { FileBytes } from '../core/file-bytes.ts';
import { SECURITY_HEADERS } from './app.ts';
import type { ServeReply, ServeRequest } from './listener.ts';
import { pageOf, pagesRoute } from './pages-route.ts';

const FOLDER = '/kit/app';

/** A folder's files by full path, and every path a read asked for. */
class FolderFiles implements Pick<FileBytes, 'read'> {
  readonly asked: string[] = [];
  readonly #files: ReadonlyMap<string, string>;

  constructor(files: Record<string, string>) {
    this.#files = new Map(Object.entries(files));
  }

  async read(path: string): Promise<Uint8Array | undefined> {
    this.asked.push(path);
    const text = this.#files.get(path);
    return text === undefined ? undefined : new TextEncoder().encode(text);
  }
}

function request(path: string, method = 'GET'): ServeRequest {
  return { method, path, query: new URLSearchParams(), headers: new Map(), readBody: fakeBodyReader(), left: stayingCaller() };
}

function answerOf(reply: ServeReply): Extract<ServeReply, { kind: 'answer' }> {
  assert.equal(reply.kind, 'answer');
  return reply;
}

function textOf(reply: ServeReply): string {
  const body = answerOf(reply).body;
  return typeof body === 'string' ? body : new TextDecoder().decode(body);
}

describe('pageOf', () => {
  it('takes / as the index page and a plain path as itself', () => {
    assert.equal(pageOf('/'), 'index.html');
    assert.equal(pageOf('/app.js'), 'app.js');
    assert.equal(pageOf('/fonts/inter-v4.woff2'), 'fonts/inter-v4.woff2');
  });

  it('refuses every path that could leave the folder or name what is not a plain file', () => {
    const refused = ['/..', '/../serve.json', '/a/../b.js', '/./a.js', '/.hidden', '/c:/x.js', '/C:', '/a\\b.js', '/%2e%2e/x.js', '/a%2Fb.js', '/a//b.js', '/dir/', '//x.js', 'app.js', '/a..js', '/a.js.'];
    for (const path of refused) {
      assert.equal(pageOf(path), undefined, path);
    }
  });
});

describe('pagesRoute', () => {
  it('serves a page from the app folder with its type from the map, the security headers and no-cache', async () => {
    const files = new FolderFiles({ [`${FOLDER}/index.html`]: '<p>app</p>', [`${FOLDER}/app.js`]: 'run()' });
    const route = pagesRoute({ folder: FOLDER, files });
    const index = answerOf(await route(request('/')));
    assert.equal(index.status, 200);
    assert.equal(index.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(index.headers['cache-control'], 'no-cache');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(index.headers[name], value, name);
    }
    assert.equal(textOf(index), '<p>app</p>');
    const script = answerOf(await route(request('/app.js')));
    assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.deepEqual(files.asked, [`${FOLDER}/index.html`, `${FOLDER}/app.js`]);
  });

  it('answers 404 with no read for a path that is not plain, a type outside the map or an /api/ path', async () => {
    const files = new FolderFiles({ [`${FOLDER}/notes.txt`]: 'x', [`${FOLDER}/run.sh`]: 'x' });
    const route = pagesRoute({ folder: FOLDER, files });
    for (const path of ['/../serve.json', '/c:/x.js', '/notes.txt', '/run.sh', '/README', '/api/nowhere.json']) {
      const answer = answerOf(await route(request(path)));
      assert.equal(answer.status, 404, path);
      assert.equal(answer.headers['cache-control'], 'no-store', path);
    }
    assert.deepEqual(files.asked, []);
  });

  it('answers 404 for a page not in the folder, and 405 for a method other than GET', async () => {
    const route = pagesRoute({ folder: FOLDER, files: new FolderFiles({ [`${FOLDER}/index.html`]: 'x' }) });
    assert.equal(answerOf(await route(request('/missing.css'))).status, 404);
    assert.equal(answerOf(await route(request('/', 'POST'))).status, 405);
  });
});
