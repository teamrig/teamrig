import assert from 'node:assert/strict';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./npm-watch-cli.ts', import.meta.url));

describe('npm-watch CLI', () => {
  let repo: TempRepo;
  let temp: string;

  beforeEach(() => {
    repo = new TempRepo('npm-watch-cli');
    temp = join(repo.outside, 'tmp');
    mkdirSync(temp);
  });

  afterEach(() => repo.remove());

  /** The CLI's scratch folder goes under `temp`, beside the checkout, so the spec's removal takes it too. */
  const run = (args: readonly string[]): ReturnType<TempRepo['run']> => repo.run(CLI, args, { TMPDIR: temp, TMP: temp, TEMP: temp });

  it('refuses an option it does not know', () => {
    const result = run(['--publish']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^npm-watch: /);
  });

  it('raises the alarm, exit 1, when it cannot read the registry, from a scratch folder of its own', () => {
    // node runs no `view` script: the failed read stands for a registry that does not answer.
    const result = run(['--repo', repo.dir, '--npm', process.execPath]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^npm-watch: ALARM: npm view teamrig failed \(exit 1\)/u);
    assert.equal(readdirSync(temp).filter((name) => name.startsWith('teamrig-npm-watch-')).length, 1);
  });
});
