import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { multipartBody, type FormPart } from './multipart.ts';

const BOUNDARY = 'a-boundary';
/** Line ends, a dash pair and bytes that are no UTF-8 text: what a body built as text would break on. */
const BYTES = Uint8Array.of(0x89, 0x50, 0x0d, 0x0a, 0x2d, 0x2d, 0x00, 0xff);

/** The form as Node's own parser reads it, so the spec does not check the writer against itself. */
function read(parts: readonly FormPart[]): Promise<FormData> {
  return new Response(multipartBody(parts, BOUNDARY), { headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` } }).formData();
}

describe('multipartBody (#3933)', () => {
  it('writes a text and a file another parser reads back whole', async () => {
    const form = await read([
      { name: 'description', text: 'café\nשלום 🎉' },
      { name: 'file', fileName: 'a.png', type: 'image/png', bytes: BYTES },
    ]);
    assert.equal(form.get('description'), 'café\nשלום 🎉');
    const file = form.get('file');
    assert.ok(file !== null && typeof file !== 'string', 'the file is read as one');
    assert.deepEqual([file.name, file.type, [...new Uint8Array(await file.arrayBuffer())]], ['a.png', 'image/png', [...BYTES]]);
  });

  it('keeps a file name from closing its quotes or starting a header', () => {
    const body = Buffer.from(multipartBody([{ name: 'file', fileName: 'a"\r\nX-Evil: 1', type: 'image/png', bytes: BYTES }], BOUNDARY)).toString('latin1');
    assert.ok(body.includes('filename="a%22%0D%0AX-Evil: 1"\r\n'), body);
  });
});
