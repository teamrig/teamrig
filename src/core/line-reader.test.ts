import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { nodeLineReader } from './line-reader.ts';

describe('nodeLineReader', () => {
  it('reads the first line typed, without its line break', async () => {
    const input = new PassThrough();
    const read = nodeLineReader(input)();
    input.write('yes\r\nmore\n');
    assert.equal(await read, 'yes');
  });

  it('reads undefined when the input ends before a line', async () => {
    const input = new PassThrough();
    const read = nodeLineReader(input)();
    input.end();
    assert.equal(await read, undefined);
  });
});
