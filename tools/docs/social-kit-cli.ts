import { existsSync } from 'node:fs';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { buildKit, runBrowser } from './social-kit-build.ts';
import { findBrowser, kitOptions } from './social-kit.ts';

/**
 * Builds teamrig's social kit (PNG and JPEG of the logo and icon) into docs/images/brand/social of this repo (or
 * `--root <repo>`), through Chrome, Edge or Chromium: the first one installed, or `--browser <path>`.
 */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest } = takeRoot(args);
  const browser = findBrowser(kitOptions(rest).browser, { platform: process.platform, env: process.env }, existsSync);
  for (const path of buildKit(root, browser, runBrowser)) console.log(`social kit: wrote ${path}`);
  return EXIT_CLEAN;
}

process.exitCode = await runMain('social kit', () => main(process.argv.slice(2)), (line) => console.error(line));
