import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { type BrowserRun, buildKit } from './social-kit-build.ts';
import { findBrowser } from './social-kit.ts';

/** The page prints every image as a data URL, a few MB in all. */
const MAX_OUTPUT = 64 * 1024 * 1024;

const runBrowser: BrowserRun = (browser, args) => {
  const result = spawnSync(browser, args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: 120_000, windowsHide: true });
  if (result.error !== undefined) throw new Error(`${browser} did not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${browser} exited ${String(result.status)}: ${result.stderr.trim()}`);
  return result.stdout;
};

/**
 * Builds teamrig's social kit (PNG and JPEG of the logo and icon) into docs/images/brand/social of this repo (or
 * `--root <repo>`), through Chrome, Edge or Chromium: the first one installed, or `--browser <path>`.
 */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest } = takeRoot(args);
  const at = rest.indexOf('--browser');
  const given = at === -1 ? undefined : rest[at + 1];
  if (at !== -1 && (given === undefined || given.startsWith('--'))) throw new Error('--browser needs a path');
  const unknown = rest.filter((_, index) => at === -1 || (index !== at && index !== at + 1));
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(' ')} (usage: social-kit-cli.ts [--browser <path>] [--root <repo>])`);
  const browser = findBrowser(given, { platform: process.platform, env: process.env }, existsSync);
  buildKit(root, browser, runBrowser).forEach((path) => console.log(`social kit: wrote ${path}`));
  return EXIT_CLEAN;
}

process.exitCode = await runMain('social kit', () => main(process.argv.slice(2)), (line) => console.error(line));
