/**
 * The brand's typeface inside the drawn pictures. A picture shown through `<img>` can load no outside file, so each one
 * carries Open Sans in its own stylesheet as data URIs. The two WOFF files in docs/images/brand/fonts are subsets of
 * Open Sans 3.003 (googlefonts/opensans at bd7e376, SIL Open Font License 1.1, its text beside them).
 */
import { readFileSync } from 'node:fs';

const FONTS_DIR = new URL('../../docs/images/brand/fonts/', import.meta.url);

/** The family's name in a picture's stylesheet. */
export const BRAND_FONT = 'Open Sans';

/** Each face's weight and file; a browser draws weight 600 in the bold one. */
export const FONT_FACES = [
  { weight: 400, file: 'OpenSans-Regular.woff' },
  { weight: 700, file: 'OpenSans-Bold.woff' },
] as const;

/** What the two files can draw besides printable ASCII: the middle dot and the ellipsis. */
const EXTRA_CHARACTERS = '\u00b7\u2026';

/** True when the font files hold the character; any other one is drawn in the next font of the stack. */
export function inBrandFont(character: string): boolean {
  return (character >= ' ' && character <= '~') || EXTRA_CHARACTERS.includes(character);
}

/** The `@font-face` rules, one per face, each holding its whole file. */
export function fontFaces(): string[] {
  return FONT_FACES.map(({ weight, file }) => {
    const data = readFileSync(new URL(file, FONTS_DIR)).toString('base64');
    return `@font-face{font-family:'${BRAND_FONT}';font-weight:${weight};src:url(data:font/woff;base64,${data}) format('woff')}`;
  });
}
