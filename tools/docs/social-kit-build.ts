import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BRAND_DIR, browserArgs, imageSize, type KitFile, kitFiles, kitPage, kitPath, readKitPage, SOCIAL_DIR } from './social-kit.ts';

/** Runs the browser with these arguments and gives back what it printed, or throws when it failed. */
export type BrowserRun = (browser: string, args: readonly string[]) => string;

/** The page prints every image as a data URL, a few MB in all. */
const MAX_OUTPUT = 64 * 1024 * 1024;

/** Runs the browser as its own process, with no shell, and gives back its output, or throws when it failed. */
export const runBrowser: BrowserRun = (browser, args) => {
  const result = spawnSync(browser, args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: 120_000, windowsHide: true });
  if (result.error !== undefined) throw new Error(`${browser} did not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${browser} exited ${String(result.status)}: ${result.stderr.trim()}`);
  return result.stdout;
};

/**
 * Writes the social kit into `<root>/docs/images/brand/social`: reads the brand SVGs, has the browser draw every file
 * in one page (in a throwaway folder for the page and the browser's profile, removed after), checks each image's size
 * against its shot, then writes them. Returns the repo-relative paths written, in kitFiles' order.
 */
export function buildKit(root: string, browser: string, run: BrowserRun, files: readonly KitFile[] = kitFiles()): string[] {
  const sources = new Map(['logo.svg', 'icon.svg'].map((file) => [file, readFileSync(join(root, BRAND_DIR, file), 'utf8')]));
  const work = mkdtempSync(join(tmpdir(), 'teamrig-social-kit-'));
  let images: Map<string, Buffer>;
  try {
    const page = join(work, 'kit.html');
    writeFileSync(page, kitPage(files, sources));
    images = readKitPage(run(browser, browserArgs(pathToFileURL(page).href, join(work, 'profile'))), files);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (const { file, shot } of files) {
    const bytes = images.get(file);
    if (bytes === undefined) throw new Error(`no image for ${file}`);
    const size = imageSize(bytes);
    if (size.width !== shot.width || size.height !== shot.height) {
      throw new Error(`${file} came out ${size.width} x ${size.height}, not ${shot.width} x ${shot.height}`);
    }
  }
  mkdirSync(join(root, SOCIAL_DIR), { recursive: true });
  return files.map(({ file }) => {
    const bytes = images.get(file);
    if (bytes !== undefined) writeFileSync(kitPath(root, file), bytes);
    return `${SOCIAL_DIR}/${file}`;
  });
}
