import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cutOf } from '../register/description-cut.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { mintRandom } from './credentials.ts';
import type { ServeRecordStore } from './record.ts';
import { keepTextKey, parseTextKeyFile, servedCutHash, textKeyAt, textKeyFileText, textKeyStamp } from './text-key.ts';

const PATH = '/kit/serve-text.key';
const KEY = 'k'.repeat(43);
const OTHER_KEY = 'o'.repeat(43);
const CUT = cutOf('what and why');

/** A store over one text, with every text written to it. */
function storeOf(text: string | undefined): { readonly store: ServeRecordStore; readonly writes: string[] } {
  const writes: string[] = [];
  let held = text;
  const store: ServeRecordStore = {
    read: () => Promise.resolve(held),
    writePrivate: (next) => {
      held = next;
      writes.push(next);
      return Promise.resolve();
    },
    remove: () => Promise.resolve(false),
  };
  return { store, writes };
}

describe('the text key file (T8426)', () => {
  it('reads back a minted key from its one line', () => {
    const key = mintRandom();
    assert.equal(textKeyFileText(key), `${key}\n`);
    assert.equal(parseTextKeyFile(textKeyFileText(key)), key);
  });

  it('takes no torn or hand-edited text for a key', () => {
    for (const text of ['', '\n', KEY.slice(1), `${KEY}k`, `${KEY}\n${KEY}\n`, `${KEY.slice(1)}!`]) {
      assert.equal(parseTextKeyFile(text), undefined, JSON.stringify(text));
    }
  });

  it('is written when it is missing or holds no key, and kept when it holds one', async () => {
    for (const [held, written] of [
      [undefined, [textKeyFileText(KEY)]],
      ['torn', [textKeyFileText(KEY)]],
      [textKeyFileText(OTHER_KEY), []],
    ] as const) {
      const { store, writes } = storeOf(held);
      await keepTextKey(store, () => KEY);
      assert.deepEqual(writes, written, String(held));
    }
  });
});

describe('textKeyAt', () => {
  it("gives the file's key", async () => {
    assert.equal(await textKeyAt(new MemoryFiles({ [PATH]: textKeyFileText(KEY) }), PATH, () => OTHER_KEY), KEY);
  });

  it('gives a fresh key for a missing, torn or unreadable file', async () => {
    const denied = new MemoryFiles({ [PATH]: textKeyFileText(KEY) });
    denied.denyRead(PATH);
    for (const files of [new MemoryFiles(), new MemoryFiles({ [PATH]: 'torn' }), denied]) {
      assert.equal(await textKeyAt(files, PATH, () => OTHER_KEY), OTHER_KEY);
    }
  });
});

describe('textKeyStamp', () => {
  it("gives the file's stamp, and null for one that is missing or may not be looked at", async () => {
    const files = new MemoryFiles({ [PATH]: textKeyFileText(KEY) });
    assert.equal(await textKeyStamp(files, PATH), await files.stamp(PATH));
    assert.equal(await textKeyStamp(new MemoryFiles(), PATH), null);
    assert.equal(await textKeyStamp({ stamp: () => Promise.reject(new Error('EPERM: operation not permitted')) }, PATH), null);
  });
});

describe('servedCutHash', () => {
  it('is 16 hex digits, the same for the same key, team, task and mark', () => {
    const value = servedCutHash(KEY, 'app', 'T1', CUT);
    assert.match(value, /^[0-9a-f]{16}$/u);
    assert.equal(servedCutHash(KEY, 'app', 'T1', cutOf('what and why')), value);
    assert.equal(value.includes(CUT.hash), false);
  });

  it('differs by the key, the team, the task and each part of the mark', () => {
    const values = [
      servedCutHash(KEY, 'app', 'T1', CUT),
      servedCutHash(OTHER_KEY, 'app', 'T1', CUT),
      servedCutHash(KEY, 'web', 'T1', CUT),
      servedCutHash(KEY, 'app', 'T2', CUT),
      servedCutHash(KEY, 'app', 'T1', { ...CUT, chars: CUT.chars + 1 }),
      servedCutHash(KEY, 'app', 'T1', { ...CUT, hash: '00000000' }),
    ];
    assert.equal(new Set(values).size, values.length);
  });
});
