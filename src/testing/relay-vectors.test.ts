import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { VectorRow } from './relay-vectors.ts';

describe('VectorRow', () => {
  const row = new VectorRow({ name: 'a', none: null, seq: '42', v: 1, key: 'AQI', inner: { name: 'b' }, list: [{ name: 'c' }] }, 'test');

  it('reads each member by its type', () => {
    assert.equal(row.text('name'), 'a');
    assert.equal(row.textOrNull('none'), null);
    assert.equal(row.textOrNull('name'), 'a');
    assert.equal(row.integer('seq'), 42n);
    assert.equal(row.number('v'), 1);
    assert.deepEqual([...row.bytes('key')], [1, 2]);
    assert.equal(row.row('inner').text('name'), 'b');
    assert.deepEqual(row.rows('list').map((item) => item.text('name')), ['c']);
  });

  it('throws naming a member that is missing or of another type', () => {
    assert.throws(() => row.text('v'), /test\.v is not a string/);
    assert.throws(() => row.integer('name'), /test\.name is not a decimal/);
    assert.throws(() => row.number('name'), /test\.name is not a number/);
    assert.throws(() => new VectorRow({ key: 'A=' }, 'test').bytes('key'), /test\.key is not base64url/);
    assert.throws(() => row.row('name'), /test\.name is not an object/);
  });

  it('throws on a list that is missing or empty, so no spec passes over nothing', () => {
    assert.throws(() => row.rows('missing'), /test\.missing is not a list with rows/);
    assert.throws(() => new VectorRow({ list: [] }, 'test').rows('list'), /test\.list is not a list with rows/);
  });
});
