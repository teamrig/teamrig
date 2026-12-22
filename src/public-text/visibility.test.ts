import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LINE_LOOKUP_MS, LOOKUP_TIMEOUT_MS, PRIVATE_KEEP_MS, repoVisibility, type VisibilityAnswer, type VisibilityCache, type VisibilityDeps } from './visibility.ts';

const NOW = 1_700_000_000_000;

/** A cache held in memory, counting writes. */
function memoryCache(start: Record<string, number> = {}): VisibilityCache & { entries: Record<string, number>; writes: number } {
  const cache = {
    entries: { ...start },
    writes: 0,
    read: () => cache.entries,
    write: (entries: Readonly<Record<string, number>>) => {
      cache.entries = { ...entries };
      cache.writes += 1;
    },
  };
  return cache;
}

function deps(answer: VisibilityAnswer | Error, cache: VisibilityCache = memoryCache(), asked: string[] = []): VisibilityDeps {
  return {
    now: () => NOW,
    cache,
    lookup: (repo) => {
      asked.push(repo);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

describe("the lookup deadlines: inside the hook's 15 s, beside the other guards (#3599 slice 1)", () => {
  it("bounds a line at 2.5 s: one lookup's 2 s wait plus the cache read", () => {
    assert.equal(LOOKUP_TIMEOUT_MS, 2_000);
    assert.equal(LINE_LOOKUP_MS, 2_500);
    assert.ok(LINE_LOOKUP_MS >= LOOKUP_TIMEOUT_MS && LINE_LOOKUP_MS < 15_000);
  });
});

describe('repoVisibility: never fails open (#3599 slice 1, condition 4)', () => {
  it('counts only a "private" answer as private, and keeps it for an hour', async () => {
    const cache = memoryCache();
    assert.equal(await repoVisibility('Acme/Web', deps('private', cache)), 'private');
    assert.deepEqual(cache.entries, { 'acme/web': NOW + PRIVATE_KEEP_MS });
  });

  it('counts an error, an unknown answer or a public one as public, and keeps none', async () => {
    for (const answer of [new Error('offline'), 'unknown', 'public'] as const) {
      const cache = memoryCache();
      assert.equal(await repoVisibility('acme/web', deps(answer, cache)), 'public', String(answer));
      assert.equal(cache.writes, 0, String(answer));
    }
  });

  it('answers from a kept "private" within its hour without asking', async () => {
    const asked: string[] = [];
    const cache = memoryCache({ 'acme/web': NOW + 60_000 });
    assert.equal(await repoVisibility('acme/web', deps('public', cache, asked)), 'private');
    assert.deepEqual(asked, []);
  });

  it('asks again once the hour is over, and a repository made public is public', async () => {
    const asked: string[] = [];
    const cache = memoryCache({ 'acme/web': NOW - 1 });
    assert.equal(await repoVisibility('acme/web', deps('public', cache, asked)), 'public');
    assert.deepEqual(asked, ['acme/web']);
  });

  it('keeps a "private" answer one hour, no more: one kept 61 minutes is asked again', async () => {
    assert.equal(PRIVATE_KEEP_MS, 3_600_000);
    let now = NOW;
    const asked: string[] = [];
    const cache = memoryCache();
    const clocked: VisibilityDeps = { ...deps('private', cache, asked), now: () => now };
    assert.equal(await repoVisibility('acme/web', clocked), 'private');
    assert.deepEqual(cache.entries, { 'acme/web': NOW + 3_600_000 });
    now = NOW + 59 * 60_000;
    assert.equal(await repoVisibility('acme/web', clocked), 'private');
    assert.deepEqual(asked, ['acme/web']);
    now = NOW + 61 * 60_000;
    assert.equal(await repoVisibility('acme/web', clocked), 'private');
    assert.deepEqual(asked, ['acme/web', 'acme/web']);
  });

  it('distrusts a kept time more than an hour ahead, which the check never writes', async () => {
    const asked: string[] = [];
    const cache = memoryCache({ 'acme/web': NOW + PRIVATE_KEEP_MS + 1 });
    assert.equal(await repoVisibility('acme/web', deps(new Error('timeout'), cache, asked)), 'public');
    assert.deepEqual(asked, ['acme/web']);
  });

  it('treats a cache that cannot be read or written as empty', async () => {
    const broken: VisibilityCache = {
      read: () => {
        throw new Error('unreadable');
      },
      write: () => {
        throw new Error('read-only');
      },
    };
    assert.equal(await repoVisibility('acme/web', deps('private', broken)), 'private');
    assert.equal(await repoVisibility('acme/web', deps('unknown', broken)), 'public');
  });
});
