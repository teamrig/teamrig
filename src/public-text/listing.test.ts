import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { fetchHttpClient, type HttpClient, type HttpResult } from '../core/http.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { listening, stopped } from '../testing/local-server.ts';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { deadlineIn, lineReads } from './git-reads.ts';
import { fetchRow, listingOf, sentRefs, shownAlready, type Listing, type ListingDeps } from './listing.ts';
import type { GitAnswer, PushPlace } from './push-destination.ts';
import type { SentRef } from './push-refs.ts';

const HOST = 'github.com';
const TYPE = 'application/x-git-upload-pack-advertisement';
const SERVICE_LINE = '# service=git-upload-pack\n';
const LONG_MS = 60_000;
const DIR = '/w/app';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

const pkt = (line: string): string => (Buffer.byteLength(line) + 4).toString(16).padStart(4, '0') + line;
/** A host's whole answer for these refs, `name id` each. */
function advert(refs: readonly (readonly [name: string, id: string])[]): string {
  const lines = refs.length === 0 ? [`${'0'.repeat(40)} capabilities^{}\0multi_ack\n`] : refs.map(([name, id], index) => `${id} ${name}${index === 0 ? '\0multi_ack symref=HEAD:refs/heads/main' : ''}\n`);
  return `${pkt(SERVICE_LINE)}0000${lines.map(pkt).join('')}0000`;
}
const answered = (body: string, status = 200, type = TYPE): HttpResult => ({ kind: 'answered', status, headers: { 'content-type': type }, body });
const urlOf = (repo: string): string => `https://${HOST}/${repo}.git/info/refs?service=git-upload-pack`;
const repoPlace = (repo: string): PushPlace => ({ kind: 'repo', repo });

describe('listingOf', () => {
  it('takes branches and tags with what a tag leads to, not HEAD or any other ref', () => {
    const listing = listingOf(
      answered(advert([['HEAD', A], ['refs/heads/main', A], ['refs/heads/wip/é', B], ['refs/pull/7/head', C], ['refs/tags/v1', B], ['refs/tags/v1^{}', C]])),
    );
    assert.deepEqual([...(listing?.refs ?? [])], [['refs/heads/main', A], ['refs/heads/wip/é', B], ['refs/tags/v1', B]]);
    assert.deepEqual(listing?.peeled, [C]);
  });

  it('takes the long ids of a repository that has them', () => {
    assert.equal(listingOf(answered(advert([['refs/heads/main', 'd'.repeat(64)]])))?.refs.get('refs/heads/main'), 'd'.repeat(64));
  });

  it('takes an empty repository as a listing with no refs', () => {
    assert.deepEqual(listingOf(answered(advert([]))), { refs: new Map(), peeled: [] });
  });

  it('refuses every other answer', () => {
    const whole = advert([['refs/heads/main', A], ['refs/heads/next', B]]);
    const head = `${pkt(SERVICE_LINE)}0000`;
    const first = pkt(`${A} refs/heads/main\0multi_ack\n`);
    const accented = `${B} refs/heads/é\n`;
    assert.ok(listingOf(answered(whole)) !== undefined);
    for (const [name, answer] of [
      ['no answer', { kind: 'failed', reason: 'over the cap' }],
      ['moved', answered(whole, 301)],
      ['sign-in asked', answered(whole, 401)],
      ['not found', answered(whole, 404)],
      ['another type', answered(whole, 200, 'text/plain')],
      ['no type', { kind: 'answered', status: 200, headers: {}, body: whole }],
      ['empty', answered('')],
      ['cut before the end mark', answered(whole.slice(0, -4))],
      ['cut in the end mark', answered(whole.slice(0, -1))],
      ['cut after the service line', answered(head)],
      ['no refs and no word of it', answered(`${head}0000`)],
      ['text after the end mark', answered(`${whole}\n`)],
      ['a second part', answered(`${whole}${pkt(`${C} refs/heads/more\n`)}0000`)],
      ['no service line', answered(`${first}0000`)],
      ['another service', answered(whole.replace('upload-pack', 'attack-pack'))],
      ['no mark after the service line', answered(`${pkt(SERVICE_LINE)}${first}0000`)],
      ['a length that is too long', answered(`${head}${first.replace(/^..../, 'ffff')}0000`)],
      ['a length that is no number', answered(`${head}${first.replace(/^..../, '00zz')}0000`)],
      ['a length under its own size', answered(`${head}${first}00030000`)],
      ['a length in characters, not bytes', answered(`${head}${first}${(accented.length + 4).toString(16).padStart(4, '0')}${accented}0000`)],
      ['an unknown line', answered(`${head}${first}${pkt(`shallow ${B}\n`)}0000`)],
      ['an error line', answered(`${head}${pkt('ERR no access\n')}0000`)],
      ['a short id', answered(`${head}${first}${pkt(`${B.slice(1)} refs/heads/next\n`)}0000`)],
      ['abilities on a later line', answered(`${head}${first}${first}0000`)],
      ['no abilities on the first line', answered(`${head}${pkt(`${A} refs/heads/main\n`)}0000`)],
      ['a tag target with no tag before it', answered(`${head}${first}${pkt(`${B} refs/tags/v1^{}\n`)}0000`)],
      ['refs beside the word for none', answered(`${head}${pkt(`${A} capabilities^{}\0multi_ack\n`)}${pkt(`${B} refs/heads/next\n`)}0000`)],
    ] as const satisfies readonly (readonly [string, HttpResult])[]) {
      assert.equal(listingOf(answer), undefined, name);
    }
  });

  it('reads a long list in linear time', () => {
    const make = (scale: number): HttpResult => answered(advert(Array.from({ length: scale }, (_, index) => [`refs/heads/b${index}`, A])));
    assertGrowsLinearly('a list of refs', make, (answer) => void listingOf(answer), { base: 1_000 });
  });
});

describe('fetchRow', () => {
  it('takes the row a remote fetches by, with or without a filter, and no other', () => {
    assert.deepEqual(fetchRow('up\t../web (fetch)'), { remote: 'up', url: '../web' });
    assert.deepEqual(fetchRow('up\t../a (fetch) [b (fetch) [blob:none]'), { remote: 'up', url: '../a (fetch) [b' });
    for (const row of ['up\t../web (push)', 'up\t../web (fetch) [blob:none', 'up\t../web (fetch) more', '\t../web (fetch)', 'up', '']) {
      assert.equal(fetchRow(row), undefined, row);
    }
  });

  it('reads a long row in linear time', () => {
    assertGrowsLinearly('a row of open filters', (count) => `up\t${' (fetch) ['.repeat(count)}`, (row) => assert.equal(fetchRow(row), undefined), { base: 500 });
  });
});

interface World {
  readonly http: FakeHttp;
  /** The time limit of each client that was made. */
  readonly limits: number[];
  /** Each git query, its words joined. */
  readonly asked: string[];
  readonly deps: ListingDeps;
}

/** A clone with these `git remote -v` rows that holds the ids `held`. */
function world(rows: readonly string[], held: readonly string[], more: Partial<ListingDeps> = {}): World {
  const [http, limits, asked]: [FakeHttp, number[], string[]] = [new FakeHttp(), [], []];
  const git = (_dir: string, args: readonly string[], input = ''): Promise<GitAnswer> => {
    asked.push(args.join(' '));
    const stdout = args[0] === 'remote' ? rows.join('\n') : input.split('\n').filter((id) => id !== '').map((id) => (held.includes(id) ? id : `${id} missing`)).join('\n');
    return Promise.resolve({ status: 0, stdout: `${stdout}\n` });
  };
  const clientOf = (timeoutMs: number): HttpClient => {
    limits.push(timeoutMs);
    return http;
  };
  return { http, limits, asked, deps: { git, codeHost: HOST, platform: 'linux', deadline: deadlineIn(1_000, () => 0), clientOf, ...more } };
}

/** Has the host list `refs` for `repo`. */
const lists = ({ http }: World, repo: string, refs: readonly (readonly [string, string])[]): void => void http.answers('GET', urlOf(repo), 200, advert(refs), { 'content-type': TYPE });
const urls = ({ http }: World): string[] => http.requests.map(({ url }) => url);
const at = (login: string, rest: string): string => [login, rest].join('@');

describe('shownAlready', () => {
  it("asks the push's own places and the clone's other remotes on the code host, each once", async () => {
    const own = world(
      [
        `origin\thttps://${at('user:tok123', 'github.com/Acme/Web.git')} (fetch)`,
        `origin\thttps://github.com/acme/other-push (push)`,
        `up\t${at('git', 'github.com:lib/web.git')} (fetch) [blob:none]`,
        'up2\thttps://github.com/lib/web (fetch)',
        'far\thttps://git.example.com/lib/web (fetch)',
        'near\t../web (fetch)',
        'none',
      ],
      [],
    );
    await shownAlready([repoPlace('acme/web'), { kind: 'local' }, { kind: 'unplaced', why: 'x' }, { kind: 'other-host', host: 'git.example.com', port: undefined, owner: 'a', name: 'b' }], DIR, own.deps);
    assert.deepEqual(urls(own), [urlOf('acme/web'), urlOf('lib/web')]);
  });

  it('sends nothing with a request but its address, and half of the time left as its limit', async () => {
    const own = world([], []);
    await shownAlready([repoPlace('acme/web')], DIR, own.deps);
    assert.deepEqual(own.http.requests, [{ method: 'GET', url: urlOf('acme/web') }]);
    assert.deepEqual(own.limits, [500]);
  });

  it('takes the code host from its caller', async () => {
    const own = world(['origin\thttps://git.example.com/acme/web (fetch)', 'up\thttps://github.com/lib/web (fetch)'], [], { codeHost: 'git.example.com' });
    await shownAlready([], DIR, own.deps);
    assert.deepEqual(urls(own), ['https://git.example.com/acme/web.git/info/refs?service=git-upload-pack']);
  });

  it('asks eight repositories at most, the places of the push first', async () => {
    const own = world(Array.from({ length: 12 }, (_, index) => `r${index}\thttps://github.com/acme/r${index} (fetch)`), []);
    await shownAlready([repoPlace('acme/web')], DIR, own.deps);
    assert.deepEqual(urls(own), ['web', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((name) => urlOf(`acme/${name}`)));
  });

  it('asks for no name the host would not take', async () => {
    const own = world([], []);
    const names = ['acme/..', 'acme/.', '../web', 'a.b/web', '-a/web', 'acme/', '/web', 'acme/web/more', 'acme/we b', 'acme/web?x', 'acme/web#x', 'acme/w%2fb', 'web'];
    for (const name of names) {
      await shownAlready([repoPlace(name)], DIR, own.deps);
    }
    assert.deepEqual(urls(own), []);
    await shownAlready([repoPlace('a_b-1/.web_x.y')], DIR, own.deps);
    assert.equal(urls(own).length, 1);
  });

  it('asks nothing once the time is up', async () => {
    const own = world([], [], { deadline: deadlineIn(0) });
    assert.deepEqual(await shownAlready([repoPlace('acme/web')], DIR, own.deps), { listings: new Map(), ids: [], movedOn: [] });
    assert.deepEqual(own.limits, []);
  });

  it("leaves out an upstream's commits when the destination refuses and the upstream answers", async () => {
    const own = world(['origin\thttps://github.com/acme/web (fetch)', 'up\thttps://github.com/lib/web (fetch)'], [A, B, C]);
    own.http.answers('GET', urlOf('acme/web'), 401, 'no', { 'content-type': 'text/plain' });
    lists(own, 'lib/web', [['refs/heads/main', A], ['refs/tags/v1', B], ['refs/tags/v1^{}', C]]);
    const shown = await shownAlready([repoPlace('acme/web')], DIR, own.deps);
    assert.deepEqual([...shown.listings.keys()], ['lib/web']);
    assert.deepEqual([shown.ids, shown.movedOn], [[A, B, C], []]);
  });

  it('leaves out nothing for a head the clone lacks, and names the remote that has moved on', async () => {
    const own = world(['origin\thttps://github.com/acme/web (fetch)', 'up\thttps://github.com/lib/web (fetch)'], [A]);
    lists(own, 'acme/web', [['refs/heads/main', A]]);
    lists(own, 'lib/web', [['refs/heads/old', A], ['refs/heads/main', B]]);
    lists(own, 'typed/web', [['refs/heads/main', C]]);
    const shown = await shownAlready([repoPlace('acme/web'), repoPlace('typed/web')], DIR, own.deps);
    assert.deepEqual(shown.ids, [A]);
    assert.deepEqual(shown.movedOn, [{ repo: 'typed/web', remote: undefined }, { repo: 'lib/web', remote: 'up' }]);
  });

  it('does not take a tag the clone lacks as moved on, as a fetch need not bring it', async () => {
    const own = world([], [A]);
    lists(own, 'acme/web', [['refs/heads/main', A], ['refs/tags/v1', B]]);
    const shown = await shownAlready([repoPlace('acme/web')], DIR, own.deps);
    assert.deepEqual([shown.ids, shown.movedOn], [[A], []]);
  });

  it('leaves out nothing for a private repository among the other remotes', async () => {
    const own = world(['up\thttps://github.com/acme/secret (fetch)'], [A]);
    own.http.answers('GET', urlOf('acme/secret'), 401, advert([['refs/heads/main', A]]), { 'content-type': 'text/plain' });
    assert.deepEqual(await shownAlready([], DIR, own.deps), { listings: new Map(), ids: [], movedOn: [] });
    assert.deepEqual(own.asked, ['remote -v'], 'no id is looked up');
  });

  it('still asks for the places of the push when git cannot name the remotes, and leaves out nothing it cannot look up', async () => {
    const own = world([], [], { git: () => Promise.resolve({ status: null, stdout: '' }) });
    lists(own, 'acme/web', [['refs/heads/main', A]]);
    const shown = await shownAlready([repoPlace('acme/web')], DIR, own.deps);
    assert.deepEqual([[...shown.listings.keys()], shown.ids, shown.movedOn], [['acme/web'], [], []]);
  });
});

describe('sentRefs', () => {
  const listing = (...names: readonly string[]): Listing => ({ refs: new Map(names.map((name) => [name, A])), peeled: [] });
  const ref = (dst: string, only: SentRef['only']): SentRef => ({ dst, id: B, only });
  const refs = [
    ref('refs/heads/always', undefined),
    ...(['known', 'missing', 'reached'] as const).flatMap((only) => [ref(`refs/tags/${only}-here`, only), ref(`refs/tags/${only}-gone`, only)]),
  ];
  const here = listing('refs/tags/known-here', 'refs/tags/missing-here', 'refs/tags/reached-here');
  const sent = (places: readonly PushPlace[], listings: ReadonlyMap<string, Listing>): string[] => sentRefs(refs, places, listings).map(({ dst }) => dst.replace(/^refs\/\w+\//, ''));

  it("settles each mark by the destination's listing", () => {
    assert.deepEqual(sent([repoPlace('acme/web')], new Map([['acme/web', here]])), ['always', 'known-here', 'missing-gone', 'reached-gone']);
  });

  it('takes every marked ref as sent where the listing was refused, or the place has none', () => {
    const every = refs.map(({ dst }) => dst.replace(/^refs\/\w+\//, ''));
    assert.deepEqual(sent([repoPlace('acme/web')], new Map([['lib/web', here]])), every);
    assert.deepEqual(sent([repoPlace('acme/web'), { kind: 'unplaced', why: 'x' }], new Map([['acme/web', here]])), every);
  });

  it('takes a ref as sent when it is for one of several destinations', () => {
    const listings = new Map([['acme/web', here], ['acme/empty', listing()]]);
    assert.deepEqual(sent([repoPlace('acme/web'), repoPlace('acme/empty')], listings), ['always', 'known-here', 'missing-here', 'missing-gone', 'reached-here', 'reached-gone']);
  });
});

describe('shownAlready with git itself and a server on this host', () => {
  const repo = new TempRepo('listing').init();
  const heard: { readonly url: string | undefined; readonly headers: IncomingHttpHeaders }[] = [];
  const answers = new Map<string, string>();
  let server: Server;
  let base = '';

  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  repo.git('commit', '-q', '--allow-empty', '-m', 'one');
  repo.git('remote', 'add', 'origin', 'https://github.com/acme/web.git');
  repo.git('remote', 'add', 'up', 'short:web');
  repo.git('config', 'url.https://github.com/lib/.insteadOf', 'short:');
  const first = repo.git('rev-parse', 'HEAD').trim();

  before(async () => {
    server = createServer((request, response) => {
      heard.push({ url: request.url, headers: request.headers });
      const body = answers.get(request.url?.split('/').slice(1, 3).join('/') ?? '');
      // A repository with no answer here is a host that never gives one.
      if (body !== undefined) {
        response.writeHead(200, { 'content-type': TYPE });
        response.end(body);
      }
    });
    base = await listening(server);
  });
  after(async () => {
    await stopped(server);
    repo.remove();
  });

  /** The real client, with each address on the code host sent to the server here. */
  const clientOf = (timeoutMs: number): HttpClient => ({ send: (request) => fetchHttpClient(timeoutMs).send({ ...request, url: request.url.replace(`https://${HOST}`, base) }) });
  const depsFor = (limitMs: number): ListingDeps => {
    const deadline = deadlineIn(limitMs);
    return { git: lineReads({ env: repo.env, deadline }).git, deadline, codeHost: HOST, clientOf };
  };

  it('signs in with neither a saved key nor a file of logins in the home folder', async () => {
    answers.set('acme/web.git', advert([['refs/heads/main', first]]));
    answers.set('lib/web.git', advert([['refs/heads/main', first]]));
    for (const name of ['.netrc', '_netrc']) {
      writeFileSync(join(repo.outside, name), 'machine 127.0.0.1 login dana password word\ndefault login dana password word\n');
    }
    const own = { HOME: repo.outside, USERPROFILE: repo.outside, GH_TOKEN: 'word', GITHUB_TOKEN: 'word' };
    const saved = Object.keys(own).map((name): [string, string | undefined] => [name, process.env[name]]);
    Object.assign(process.env, own);
    try {
      const shown = await shownAlready([repoPlace('acme/web')], repo.dir, depsFor(LONG_MS));
      assert.deepEqual(shown.ids, [first]);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
    assert.deepEqual(heard.map(({ url }) => url).sort(), ['/acme/web.git/info/refs?service=git-upload-pack', '/lib/web.git/info/refs?service=git-upload-pack']);
    for (const { headers } of heard) {
      assert.deepEqual([headers.authorization, headers.cookie, JSON.stringify(headers).includes('word')], [undefined, undefined, false]);
    }
  });

  it('knows a head the clone holds from one made since its last fetch', async () => {
    answers.set('acme/web.git', advert([['refs/heads/main', first]]));
    answers.set('lib/web.git', advert([['refs/heads/main', C], ['refs/heads/old', first]]));
    const shown = await shownAlready([repoPlace('acme/web')], repo.dir, depsFor(LONG_MS));
    assert.deepEqual([shown.ids, shown.movedOn], [[first], [{ repo: 'lib/web', remote: 'up' }]]);
  });

  it('refuses a listing slower than its part of the time, and the reads after it still run', async () => {
    answers.set('acme/web.git', advert([['refs/heads/main', first]]));
    answers.delete('lib/web.git');
    const deps = depsFor(8_000);
    const shown = await shownAlready([repoPlace('acme/web')], repo.dir, deps);
    assert.deepEqual([[...shown.listings.keys()], shown.ids], [['acme/web'], [first]]);
    assert.ok(deps.deadline.left() > 0, 'time is left');
    assert.equal((await deps.git(repo.dir, ['rev-parse', 'HEAD'])).stdout.trim(), first);
  });
});
