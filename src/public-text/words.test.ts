import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { hitLabel, hitList, ownerWordRefusal, publicTextHits, publicWordsOf, type PublicWords } from './words.ts';

/** A team with a session `web-dev` named `acme-web-dev` and a lead whose id is plain letters, and the owner's word `bluefin`. */
const WORDS: PublicWords = publicWordsOf(
  [
    { id: 'web-dev', name: 'acme-web-dev' },
    { id: 'lead', name: 'acme-lead' },
  ],
  ['acme/web'],
  { words: ['bluefin', 'night owl'], allow: [] },
);

const kinds = (text: string, words: PublicWords = WORDS): string[] => publicTextHits(text, words).map((hit) => hit.kind);

describe('publicTextHits: one list for every public-text check (#3599)', () => {
  it('finds an owner word as whole words, any case, a phrase across any white space', () => {
    assert.deepEqual(kinds('Shipped for Bluefin today'), ['owner word']);
    assert.deepEqual(kinds('the night\n owl build'), ['owner word']);
    assert.deepEqual(kinds('bluefins and nightowl'), []);
  });

  it('finds a session id or name as a whole token, never a session word of plain letters', () => {
    assert.deepEqual(kinds('asked web-dev about it'), ['session name']);
    assert.deepEqual(kinds('ACME-WEB-DEV said so'), ['session name']);
    assert.deepEqual(kinds('the lead role and a lead pipe'), []);
    assert.deepEqual(kinds('acme-lead signed off'), ['session name']);
  });

  it('never finds a session word inside a longer token', () => {
    assert.deepEqual(kinds('the web-devs list'), []);
    assert.deepEqual(kinds('see web-dev_old and xweb-dev'), []);
    assert.deepEqual(kinds('the acme-web-devs team'), []);
  });

  it('leaves a short session word of plain letters alone, so common words never trip it', () => {
    const short = publicWordsOf([{ id: 'api', name: undefined }, { id: 'ui', name: 'ui' }], [], { words: [], allow: [] });
    assert.deepEqual(kinds('the api and the ui', short), []);
  });

  it('leaves out a session word the repository shows anyway', () => {
    const named = publicWordsOf([{ id: 'web-dev', name: undefined }], ['acme/web-dev'], { words: [], allow: [] });
    assert.deepEqual(kinds('web-dev ships', named), []);
  });

  it('finds task ids and the private shapes', () => {
    assert.deepEqual(kinds('fixed in T900007, see T900008'), ['task id', 'task id']);
    // Assembled at runtime, as in core/private-shapes.test.ts, so the file holds no literal the scrub flags.
    assert.deepEqual(kinds(['mail ops', '@', 'acme.dev or ', ['10', '1', '2', '3'].join('.')].join('')), ['email', 'ipv4']);
    assert.deepEqual(kinds('mail docs@example.com from 127.0.0.1'), []);
    assert.deepEqual(kinds('allow 10.0.0.0/8 and 192.168.0.0/16'), []);
    assert.deepEqual(kinds(`allow 10.0.0.0/8, the db is ${['10', '1', '2', '3'].join('.')}`), ['ipv4']);
  });

  it('lets through a hit `allow` names exactly, any case', () => {
    const allowed = publicWordsOf([], [], { words: ['bluefin'], allow: ['Bluefin'] });
    assert.deepEqual(kinds('bluefin ships', allowed), []);
  });

  it('names each hit by kind and place, in text order, never the matched text', () => {
    const hits = publicTextHits('ok\n  bluefin and T900007', WORDS);
    assert.deepEqual(hits, [
      { kind: 'owner word', line: 2, column: 3 },
      { kind: 'task id', line: 2, column: 15 },
    ]);
    assert.equal(hits.map(hitLabel).join(', '), 'owner word at 2:3, task id at 2:15');
    assert.ok(!JSON.stringify(hits).includes('bluefin'));
  });

  it('places hits at a line start, past empty lines, and after a phrase that spans two lines', () => {
    assert.deepEqual(publicTextHits('T900007\n\nbluefin T900008\n', WORDS).map(hitLabel), ['task id at 1:1', 'owner word at 3:1', 'task id at 3:9']);
    assert.deepEqual(publicTextHits('a night\n owl and T900007', WORDS).map(hitLabel), ['owner word at 1:3', 'task id at 2:10']);
  });
});

describe('publicTextHits: a long text is read inside the guard’s time (#3599)', () => {
  it('grows linearly with a text of dense hits, and reads 1 MiB of them in under half the 12 s a guard has', () => {
    // Growth first: it starts small, so a read quadratic in the hits fails here in seconds, before the 1 MiB one. The
    // base keeps the small read at milliseconds once the code is warm: below that, the ratio is mostly noise.
    for (const each of ['T900007 bluefin ', 'T900007 bluefin\n']) {
      assertGrowsLinearly(JSON.stringify(each), (count) => each.repeat(count), (text) => void publicTextHits(text, WORDS), { base: 1_500 });
    }
    const unit = 'T900007 bluefin\n';
    const count = Math.ceil((1024 * 1024) / unit.length);
    const text = unit.repeat(count);
    let fastest = Number.POSITIVE_INFINITY;
    // A pause on a loaded host only costs another try.
    for (let attempt = 0; attempt < 3 && fastest >= 6_000; attempt += 1) {
      const started = performance.now();
      const hits = publicTextHits(text, WORDS);
      fastest = Math.min(fastest, performance.now() - started);
      assert.equal(hits.length, count * 2);
      assert.deepEqual(hits.at(-1), { kind: 'owner word', line: count, column: 9 });
    }
    assert.ok(fastest < 6_000, `1 MiB took ${fastest.toFixed(0)} ms`);
  });
});

describe('hitList: a warning names the first hits and counts the rest (#3599)', () => {
  const list = (count: number): string => hitList(publicTextHits('T900007\n'.repeat(count), WORDS));

  it('names every hit up to ten', () => {
    assert.equal(list(2), 'task id at 1:1, task id at 2:1');
    assert.ok(list(10).endsWith('task id at 9:1, task id at 10:1'));
  });

  it('names ten and says how many more there are', () => {
    assert.ok(list(11).endsWith('task id at 10:1, and 1 more'), list(11));
    assert.ok(list(250).endsWith('task id at 10:1, and 240 more'), list(250));
  });
});

describe('ownerWordRefusal: teamrig’s own post check reads the same owner words', () => {
  it('refuses a post holding an owner word, naming the kind and place only', () => {
    const why = ownerWordRefusal('--body', 'for bluefin', WORDS) ?? '';
    assert.match(why, /^--body holds one of the owner's private words \(publicText\.words, owner word at 1:5\)/u);
    assert.ok(!why.includes('bluefin'));
  });

  it('leaves session names and task ids to the post check’s own refusals', () => {
    assert.equal(ownerWordRefusal('--body', 'web-dev did T900007', WORDS), undefined);
  });
});
