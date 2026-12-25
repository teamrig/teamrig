/** One field of a multipart form: a text, or a file's bytes. */
export type FormPart =
  | { readonly name: string; readonly text: string }
  | { readonly name: string; readonly fileName: string; readonly type: string; readonly bytes: Uint8Array };

/** A quoted name as a browser writes one: a quote or a line end in it would close it, or start a header of its own. */
function quoted(name: string): string {
  return `"${name.replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22')}"`;
}

function headOf(part: FormPart): string {
  const disposition = `Content-Disposition: form-data; name=${quoted(part.name)}`;
  return 'text' in part ? `${disposition}\r\n\r\n` : `${disposition}; filename=${quoted(part.fileName)}\r\nContent-Type: ${part.type}\r\n\r\n`;
}

/** `parts` as one multipart/form-data body, its fields parted by `boundary`, which no part may hold. */
export function multipartBody(parts: readonly FormPart[], boundary: string): Uint8Array {
  return Buffer.concat([
    ...parts.flatMap((part) => [Buffer.from(`--${boundary}\r\n${headOf(part)}`, 'utf8'), 'text' in part ? Buffer.from(part.text, 'utf8') : part.bytes, Buffer.from('\r\n', 'utf8')]),
    Buffer.from(`--${boundary}--\r\n`, 'utf8'),
  ]);
}
