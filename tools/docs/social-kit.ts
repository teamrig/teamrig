/**
 * The social kit (T6692): teamrig's logo and icon as PNG and JPEG at the sizes social platforms ask for, built from the
 * brand SVGs in docs/images/brand. A headless Chrome or Edge draws each one on a canvas in one page and prints the
 * results into that page, so the same code writes both formats on every OS with no image library.
 *
 * This module holds the pure parts: the sizes, the fixed-color SVG, the page, reading the page back, and where a browser
 * is found. social-kit-cli.ts runs the browser and writes the files.
 */
import { join, posix, win32 } from 'node:path';

/** Where the brand SVGs live, relative to the repo root. */
export const BRAND_DIR = 'docs/images/brand';
/** Where the kit is written, relative to the repo root. */
export const SOCIAL_DIR = `${BRAND_DIR}/social`;

/** A fixed color set: the brand SVGs follow the viewer's color scheme, a picture file cannot. */
export interface Theme {
  readonly name: 'light' | 'dark';
  readonly gray: string;
  readonly purple: string;
  /** The solid background, GitHub's page color for that scheme. */
  readonly background: string;
}

/** The light and dark values of colors.md, each on the GitHub page color it was checked against. */
export const THEMES: readonly Theme[] = [
  { name: 'light', gray: '#6e7781', purple: '#8957e5', background: '#ffffff' },
  { name: 'dark', gray: '#8b949e', purple: '#a371f7', background: '#0d1117' },
];

/** One picture of the kit, drawn once per theme. */
export interface Shot {
  /** The file name's middle part: `teamrig-<name>-<theme>.<ext>`. */
  readonly name: string;
  /** What the picture is for, as the brand README's table says it. */
  readonly use: string;
  readonly source: 'logo.svg' | 'icon.svg';
  readonly width: number;
  readonly height: number;
  /** The drawn mark's width, centred; its height keeps the SVG's aspect. */
  readonly art: number;
  /** A solid theme background (and so a JPEG too), else transparent and PNG only. */
  readonly solid: boolean;
}

/** Each platform's size, with room around the mark where a platform crops to a circle or lays a profile picture over. */
export const SHOTS: readonly Shot[] = [
  { name: 'avatar-400', use: 'Profile picture (X, LinkedIn, Discord, Slack)', source: 'icon.svg', width: 400, height: 400, art: 248, solid: true },
  { name: 'avatar-1024', use: 'Profile picture, large (GitHub organization, app stores)', source: 'icon.svg', width: 1024, height: 1024, art: 634, solid: true },
  { name: 'banner-x-1500x500', use: 'X header', source: 'logo.svg', width: 1500, height: 500, art: 840, solid: true },
  { name: 'banner-linkedin-1584x396', use: 'LinkedIn page banner', source: 'logo.svg', width: 1584, height: 396, art: 800, solid: true },
  { name: 'link-preview-1200x630', use: 'Link preview (Open Graph, X card)', source: 'logo.svg', width: 1200, height: 630, art: 820, solid: true },
  { name: 'github-social-1280x640', use: 'GitHub repository social preview', source: 'logo.svg', width: 1280, height: 640, art: 860, solid: true },
  { name: 'logo-1920x512', use: 'Logo on a solid background (slides, posts)', source: 'logo.svg', width: 1920, height: 512, art: 1600, solid: true },
  { name: 'logo-transparent-1920x512', use: 'Logo over your own background', source: 'logo.svg', width: 1920, height: 512, art: 1920, solid: false },
  { name: 'icon-transparent-512', use: 'Icon over your own background', source: 'icon.svg', width: 512, height: 512, art: 512, solid: false },
  { name: 'icon-transparent-1024', use: 'Icon over your own background, large', source: 'icon.svg', width: 1024, height: 1024, art: 1024, solid: false },
];

export type ImageFormat = 'png' | 'jpg';

/** One file the kit writes. */
export interface KitFile {
  readonly file: string;
  readonly shot: Shot;
  readonly theme: Theme;
  readonly format: ImageFormat;
}

/** Every file of the kit: each shot in each theme as PNG, and a solid one as JPEG too (JPEG has no transparency). */
export function kitFiles(shots: readonly Shot[] = SHOTS, themes: readonly Theme[] = THEMES): KitFile[] {
  return shots.flatMap((shot) => themes.flatMap((theme) => {
    const formats: readonly ImageFormat[] = shot.solid ? ['png', 'jpg'] : ['png'];
    return formats.map((format) => ({ file: `teamrig-${shot.name}-${theme.name}.${format}`, shot, theme, format }));
  }));
}

const STYLE = /<style>[\s\S]*?<\/style>/u;
const SIZE = /\swidth="(\d+(?:\.\d+)?)"\s+height="(\d+(?:\.\d+)?)"/u;

/** The SVG's own width and height, from its root's width and height attributes. */
export function svgSize(svg: string): { readonly width: number; readonly height: number } {
  const size = SIZE.exec(svg);
  if (size?.[1] === undefined || size[2] === undefined) throw new Error('the SVG has no width and height on its root');
  return { width: Number(size[1]), height: Number(size[2]) };
}

/**
 * The brand SVG with the theme's colors fixed (its style sheet, color-scheme switch and all, replaced) and drawn at
 * `art` units wide, its height kept in proportion.
 */
export function themedSvg(svg: string, theme: Theme, art: number): string {
  if (!STYLE.test(svg)) throw new Error('the SVG has no <style> to fix the colors in');
  const { width, height } = svgSize(svg);
  const style = `<style>.g{fill:${theme.gray}}.p{fill:${theme.purple}}.ps{fill:none;stroke:${theme.purple}}</style>`;
  return svg.replace(STYLE, style).replace(SIZE, ` width="${art}" height="${round(art * height / width)}"`);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The id of the element the page prints its results into. */
const RESULT_ID = 'kit';

/** What the page draws for one file: its name, canvas size, background, image and the place to draw it. */
interface Job {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly background: string | null;
  readonly type: 'image/png' | 'image/jpeg';
  readonly svg: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** JPEG quality, high enough that the mark's edges stay clean. */
export const JPEG_QUALITY = 0.92;

/**
 * The page a headless browser loads: it draws every file on a canvas, then prints a JSON object of file name to data
 * URL into `<pre id="kit">`, which the browser's --dump-dom gives back. `sources` maps each source file to its SVG text.
 */
export function kitPage(files: readonly KitFile[], sources: ReadonlyMap<string, string>): string {
  const jobs: Job[] = files.map(({ file, shot, theme, format }) => {
    const raw = sources.get(shot.source);
    if (raw === undefined) throw new Error(`no SVG given for ${shot.source}`);
    const svg = themedSvg(raw, theme, shot.art);
    const { width, height } = svgSize(svg);
    return {
      file, width: shot.width, height: shot.height,
      background: shot.solid ? theme.background : null,
      type: format === 'png' ? 'image/png' : 'image/jpeg',
      svg, x: round((shot.width - width) / 2), y: round((shot.height - height) / 2), w: width, h: height,
    };
  });
  // The jobs' JSON goes inside a script element: `<` is escaped so no SVG text can end it early.
  const data = JSON.stringify(jobs).replaceAll('<', '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="${RESULT_ID}"></pre><script>
(async () => {
  const jobs = ${data};
  const out = {};
  for (const job of jobs) {
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(job.svg);
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = job.width;
    canvas.height = job.height;
    const context = canvas.getContext('2d');
    if (job.background !== null) {
      context.fillStyle = job.background;
      context.fillRect(0, 0, job.width, job.height);
    }
    context.drawImage(image, job.x, job.y, job.w, job.h);
    out[job.file] = canvas.toDataURL(job.type, ${JPEG_QUALITY});
  }
  document.getElementById('${RESULT_ID}').textContent = JSON.stringify(out);
})().catch((error) => { document.getElementById('${RESULT_ID}').textContent = 'ERROR ' + error; });
</script></body></html>`;
}

const RESULT = new RegExp(`<pre id="${RESULT_ID}">([\\s\\S]*?)</pre>`, 'u');
const DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/u;

/** Reads the page the browser dumped back into each file's bytes, refusing a missing, failed or partial result. */
export function readKitPage(dom: string, files: readonly KitFile[]): Map<string, Buffer> {
  const text = RESULT.exec(dom)?.[1];
  if (text === undefined || text === '') throw new Error('the browser printed no result: it may have stopped before the page finished');
  if (text.startsWith('ERROR ')) throw new Error(`the page failed: ${text.slice('ERROR '.length)}`);
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('the page printed no object');
  const urls = new Map(Object.entries(parsed));
  const images = new Map<string, Buffer>();
  for (const { file, format } of files) {
    const url = urls.get(file);
    const match = typeof url === 'string' ? DATA_URL.exec(url) : null;
    if (match?.[2] === undefined) throw new Error(`the page gave no image for ${file}`);
    if ((match[1] === 'png') !== (format === 'png')) throw new Error(`the page gave ${file} as image/${match[1]}`);
    images.set(file, Buffer.from(match[2], 'base64'));
  }
  return images;
}

/** The width and height a PNG or JPEG file says it has, read from its header. */
export function imageSize(bytes: Buffer): { readonly width: number; readonly height: number } {
  if (bytes.subarray(1, 4).toString('latin1') === 'PNG') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('neither a PNG nor a JPEG');
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) throw new Error('a JPEG segment does not start with 0xff');
    const marker = bytes[at + 1] ?? 0;
    // Start-of-frame markers hold the size; 0xc4, 0xc8 and 0xcc share the range but are other segments.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error('the JPEG has no start-of-frame segment');
}

/** What browserCandidates reads from the machine. */
export interface BrowserSearch {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const MAC_APPS = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Chromium.app/Contents/MacOS/Chromium'];
const LINUX_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];

/** Where Chrome, Edge or Chromium is installed on this OS, in the order to try them. */
export function browserCandidates({ platform, env }: BrowserSearch): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA']].filter((root): root is string => root !== undefined && root !== '');
    return [
      ...roots.map((root) => win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...roots.map((root) => win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ];
  }
  if (platform === 'darwin') {
    const home = env['HOME'];
    return [...MAC_APPS.map((app) => posix.join('/Applications', app)), ...(home === undefined ? [] : MAC_APPS.map((app) => posix.join(home, 'Applications', app)))];
  }
  const dirs = (env['PATH'] ?? '').split(':').filter((dir) => dir !== '');
  return LINUX_NAMES.flatMap((name) => dirs.map((dir) => posix.join(dir, name)));
}

/** The browser to run: `--browser` when given, else the first candidate that exists. */
export function findBrowser(given: string | undefined, search: BrowserSearch, exists: (path: string) => boolean): string {
  if (given !== undefined) {
    if (!exists(given)) throw new Error(`no browser at ${given}`);
    return given;
  }
  const found = browserCandidates(search).find(exists);
  if (found === undefined) throw new Error('found no Chrome, Edge or Chromium: install one, or name it with --browser <path>');
  return found;
}

/** The CLI's options past --root: `--browser <path>`, else none. */
export function kitOptions(rest: readonly string[]): { readonly browser: string | undefined } {
  const at = rest.indexOf('--browser');
  const browser = at === -1 ? undefined : rest[at + 1];
  if (at !== -1 && (browser === undefined || browser.startsWith('--'))) throw new Error('--browser needs a path');
  const unknown = rest.filter((_, index) => at === -1 || (index !== at && index !== at + 1));
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(' ')} (usage: social-kit-cli.ts [--browser <path>] [--root <repo>])`);
  return { browser };
}

/** The headless browser's arguments: print the page after its script ran, in a throwaway profile. */
export function browserArgs(pageUrl: string, profileDir: string): string[] {
  return [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profileDir}`,
    // Virtual time lets the page's script, its image decodes included, finish before the DOM is printed.
    '--virtual-time-budget=60000', '--dump-dom', pageUrl,
  ];
}

/** The brand README's table of the kit: one row per shot, its use, files and size. */
export function kitTable(shots: readonly Shot[] = SHOTS): string {
  const rows = shots.map((shot) => {
    const files = THEMES.map((theme) => {
      const base = `teamrig-${shot.name}-${theme.name}`;
      const formats: readonly ImageFormat[] = shot.solid ? ['png', 'jpg'] : ['png'];
      return `${theme.name}: ${formats.map((format) => `[${format.toUpperCase()}](social/${base}.${format})`).join(', ')}`;
    }).join('; ');
    return `| ${shot.use} | ${files} | ${shot.width} x ${shot.height} |`;
  });
  return ['| Use | Files | Size (px) |', '| --- | --- | --- |', ...rows].join('\n');
}

/** Where a kit file goes under the repo root. */
export function kitPath(root: string, file: string): string {
  return join(root, SOCIAL_DIR, file);
}
