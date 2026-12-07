import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { BRAND_DIR, SOCIAL_DIR } from './social-kit.ts';
import { kitSvg } from './social-kit-fixtures.ts';

const CLI = fileURLToPath(new URL('./social-kit-cli.ts', import.meta.url));

describe('social-kit-cli', () => {
  let repo: TempRepo;
  /** Runs the CLI on the temp repo from a folder outside it, so a write by the cwd would land in the wrong place. */
  const draw = (args: readonly string[]): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  beforeEach(() => {
    repo = new TempRepo('social-kit');
    repo.write(`${BRAND_DIR}/logo.svg`, kitSvg(480, 128));
    repo.write(`${BRAND_DIR}/icon.svg`, kitSvg(64, 64));
  });
  afterEach(() => repo.remove());

  it('refuses --browser with no path, an unknown option, and a browser that is not there', () => {
    const cases: readonly [readonly string[], RegExp][] = [
      [['--browser'], /--browser needs a path/u],
      [['--browser', '--x'], /--browser needs a path/u],
      [['--size', '9'], /unknown option --size 9 \(usage: social-kit-cli\.ts/u],
      [['--browser', join(repo.outside, 'no-chrome')], /no browser at /u],
    ];
    for (const [args, message] of cases) {
      const result = draw(args);
      assert.notEqual(result.status, 0, args.join(' '));
      assert.match(result.stderr, message);
    }
    assert.equal(existsSync(join(repo.dir, SOCIAL_DIR)), false);
  });

  it('says the browser failed and writes nothing when it exits with an error', () => {
    // Node stands in for a browser that refuses its arguments: it exits 9 on the unknown --headless option.
    const result = draw(['--browser', process.execPath]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exited 9/u);
    assert.equal(existsSync(join(repo.dir, SOCIAL_DIR)), false);
    assert.deepEqual(readdirSync(repo.outside), []);
  });
});
