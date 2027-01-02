/** Test data for the social kit's specs: a brand-like SVG and the smallest PNG and JPEG headers imageSize reads. */

/** An SVG shaped like the brand files: a root size and a style sheet with a color-scheme switch. */
export function kitSvg(width: number, height: number, body = ''): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + '<style>.g{fill:#000}.p{fill:#111}@media (prefers-color-scheme:dark){.g{fill:#fff}}</style>'
    + `${body}<rect class="p" width="4" height="4"/></svg>`;
}

/** A PNG signature and IHDR chunk saying this size. */
export function fakePng(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** A JPEG start, an APP0 segment to skip, then a baseline start-of-frame saying this size. */
export function fakeJpeg(width: number, height: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Array.from({ length: 14 }, () => 0)];
  const frame = Buffer.alloc(19);
  frame.set([0xff, 0xc0, 0x00, 0x11, 0x08]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8, ...app0]), frame, Buffer.from([0xff, 0xd9])]);
}
