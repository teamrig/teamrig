import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { FONT_FACES, fontFaces, inBrandFont } from './fonts.ts';
import { drawPictures } from './images.ts';
import { classesOf } from './picture-reader.ts';
import { rulesIn } from './stylesheet.ts';
import { parseXml, placesIn, type XmlPlace } from './xml.ts';

const fileOf = (file: string): Buffer => readFileSync(new URL(`../../docs/images/brand/fonts/${file}`, import.meta.url));

/** One table of a WOFF 1.0 file, unpacked. */
function tableOf(woff: Buffer, tag: string): Buffer {
  for (let i = 0; i < woff.readUInt16BE(12); i += 1) {
    const entry = 44 + i * 20;
    if (woff.toString('latin1', entry, entry + 4) !== tag) continue;
    const offset = woff.readUInt32BE(entry + 4);
    const packed = woff.subarray(offset, offset + woff.readUInt32BE(entry + 8));
    return packed.length === woff.readUInt32BE(entry + 12) ? packed : inflateSync(packed);
  }
  throw new Error(`no ${tag} table`);
}

/** The characters a font file maps, read from its format 4 character map: runs of a first and a last code. */
function charactersOf(woff: Buffer): string[] {
  const cmap = tableOf(woff, 'cmap');
  const map = cmap.subarray(cmap.readUInt32BE(8));
  assert.equal(map.readUInt16BE(0), 4);
  const runs = map.readUInt16BE(6) / 2;
  const characters: string[] = [];
  for (let run = 0; run < runs; run += 1) {
    const last = map.readUInt16BE(14 + run * 2);
    for (let code = map.readUInt16BE(16 + (runs + run) * 2); code <= last && code !== 0xffff; code += 1) characters.push(String.fromCharCode(code));
  }
  return characters;
}

/** True when the text is drawn in the monospace stack, which is the system's. */
const mono = (place: XmlPlace): boolean => place.path.some((element) => classesOf(element).includes('mono'));

/** The arrows, which Open Sans has no glyph for: the system's sans-serif font draws them. */
const SYSTEM_DRAWN: readonly string[] = ['\u2192'];

describe('fontFaces', () => {
  it('carries each face whole, by its weight', () => {
    assert.deepEqual(
      fontFaces(),
      FONT_FACES.map(({ weight, file }) => `@font-face{font-family:'Open Sans';font-weight:${weight};src:url(data:font/woff;base64,${fileOf(file).toString('base64')}) format('woff')}`),
    );
  });
});

describe('inBrandFont', () => {
  for (const { file } of FONT_FACES) {
    it(`names exactly the characters ${file} maps`, () => {
      const mapped = charactersOf(fileOf(file));
      const named = Array.from({ length: 0xffff }, (_, code) => String.fromCharCode(code)).filter(inBrandFont);
      assert.deepEqual(mapped, named);
    });
  }
});

describe('the drawn pictures', () => {
  it('carry the font, but for the outlined wordmark and the all monospace terminal screen', async () => {
    const without = (await drawPictures()).filter(({ svg }) => !svg.includes('@font-face')).map(({ file }) => file);
    assert.deepEqual(without, ['wordmark.svg', 'commands.svg']);
  });

  it('leave their other rules readable beside the font', async () => {
    for (const { file, svg } of await drawPictures()) {
      if (!svg.includes('@font-face')) continue;
      const style = placesIn(parseXml(svg)).find(({ element }) => element.name === 'style')?.element.children.join('') ?? '';
      const fonts = fontFaces().map((rule) => rule.slice(rule.indexOf('{') + 1, -1));
      assert.equal(rulesIn(style).get('@font-face'), fonts.join(';'), file);
    }
  });

  it('draw every sans-serif character in the brand font, but for the listed ones', async () => {
    const missing = new Map<string, string>();
    for (const { file, svg } of await drawPictures()) {
      if (!svg.includes('@font-face')) continue;
      for (const place of placesIn(parseXml(svg))) {
        if (!['text', 'tspan'].includes(place.element.name) || mono(place)) continue;
        for (const character of place.element.children.filter((child) => typeof child === 'string').join('')) {
          if (!inBrandFont(character) && !SYSTEM_DRAWN.includes(character)) missing.set(`${file} ${character}`, character);
        }
      }
    }
    assert.deepEqual([...missing.keys()], []);
  });
});
