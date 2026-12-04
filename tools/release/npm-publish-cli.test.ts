import assert from 'node:assert/strict';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./npm-publish-cli.ts', import.meta.url));

describe('npm-publish CLI', () => {
  let repo: TempRepo;
  let temp: string;

  beforeEach(() => {
    repo = new TempRepo('npm-publish-cli');
    temp = join(repo.outside, 'tmp');
    mkdirSync(temp);
  });

  afterEach(() => repo.remove());

  /** The CLI's scratch folder goes under `temp`, beside the checkouts, so the spec's removal takes it too. */
  const run = (args: readonly string[]): ReturnType<TempRepo['run']> => repo.run(CLI, args, { TMPDIR: temp, TMP: temp, TEMP: temp });

  it('exits 2 with its usage line when no stable checkout is named', () => {
    const result = run([]);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, 'npm-publish: pass --stable <checkout of the release branch> [--main <checkout of main>] [--dry-run]\n');
  });

  it('refuses an option it does not know', () => {
    const result = run(['--stable', 'stable', '--force']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^npm-publish: /);
  });

  it('refuses, exit 1, an npm whose version is no MAJOR.MINOR.PATCH, before it reads any registry', () => {
    // node --version prints v<version>, which no npm prints: the refusal comes from the CLI's own npm check.
    const result = run(['--stable', join(repo.dir, 'stable'), '--npm', process.execPath]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^npm-publish: REFUSED, nothing published: npm v\d+\.\d+\.\d+ cannot publish through trusted publishing; it needs \d+\.\d+\.\d+ or newer\n$/);
    assert.equal(readdirSync(temp).filter((name) => name.startsWith('teamrig-npm-')).length, 1);
  });
});
