import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { runsOf, type ProgramRun } from '../package-guard/programs.ts';
import { onlyShowsConfig } from './config-reads.ts';

function runOf(line: string): ProgramRun {
  const [run, ...others] = runsOf(line, { cwd: '/w/app', home: '/u', dialect: 'bash' }).programs;
  assert.ok(run !== undefined && others.length === 0, line);
  return run;
}

describe('onlyShowsConfig', () => {
  const repo = new TempRepo('config-reads').init();
  after(() => repo.remove());
  const config = (): string => readFileSync(join(repo.dir, '.git', 'config'), 'utf8');
  const runGit = (line: string): void => {
    spawnSync('git', runOf(line).args.map((word) => word.text), { cwd: repo.dir, env: repo.env });
  };

  it('knows the forms that show remotes or config, and git changes no config for one', () => {
    repo.git('remote', 'add', 'origin', repo.outside);
    const before = config();
    for (const line of [
      ...['git remote', 'git remote -v', 'git remote --verbose show', 'git remote show -n origin', 'git remote get-url --push --all origin', 'git -c a.b=c remote -v'],
      ...['git config --get user.name', 'git config --get-all remote.origin.url', "git config --get-regexp '^remote'", 'git config --list', 'git config -l --show-origin', 'git config --global --list'],
      ...['git config user.name', 'git config --local --type path user.name', 'git config get user.name', 'git config list', 'git config --file .git/config --get user.name'],
    ]) {
      assert.equal(onlyShowsConfig(runOf(line)), true, line);
      runGit(line);
      assert.equal(config(), before, line);
    }
    for (const line of ['git remote get-url "$R"', 'git config --get "$K"', 'git config get "$K"']) {
      assert.equal(onlyShowsConfig(runOf(line)), true, line);
    }
  });

  it('counts every other form as a change', () => {
    for (const line of [
      ...['git remote add x y', 'git remote -v add x y', 'git remote set-url origin x', 'git remote rename a b', 'git remote remove a', 'git remote "$X"', 'git remote --other'],
      ...['git config', 'git config a.b c', 'git config set a.b c', 'git config --unset a.b', 'git config unset a.b', 'git config --add a.b c', 'git config --replace-all a.b c'],
      ...['git config edit', 'git config --edit', 'git config -e', 'git config --rename-section a b', 'git config remove-section a', 'git config --other --get a.b'],
      ...['git config "$X"', 'git config a.b "$X"', 'git config a.*', 'git config {a.b,c}', 'git config --file "$F" --get a.b', 'git config --type {path,--unset} a.b', 'xargs git config a.b'],
      ...['git status', 'git push origin', 'npm config get x'],
    ]) {
      assert.equal(onlyShowsConfig(runOf(line)), false, line);
    }
  });

  it('counts a read option that git takes for a value as a change, as git does', () => {
    for (const [line, written] of [
      ['git config a.after --get', 'after = --get'],
      ['git config --local a.scoped --list', 'scoped = --list'],
    ] as const) {
      assert.equal(onlyShowsConfig(runOf(line)), false, line);
      runGit(line);
      assert.ok(config().includes(written), line);
    }
    assert.equal(onlyShowsConfig(runOf('git config --type --get a.typed x')), false);
  });
});
