import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { programsOf, type ProgramRun } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { gitOptionsOf, gitStartOf } from './git-start.ts';

/**
 * The one program `line` runs, started in `C:/w`; `start.cwd` undefined when the start folder is unknown. The folder
 * rides in an object because a bare `undefined` argument would take a parameter's default instead.
 */
function runOf(line: string, dialect: ShellDialect = 'bash', start: { readonly cwd: string | undefined } = { cwd: 'C:/w' }): ProgramRun {
  const [run] = programsOf(line, { cwd: start.cwd, home: 'C:/u', dialect });
  assert.ok(run !== undefined, line);
  return run;
}

describe('gitOptionsOf', () => {
  it('reads the pager options and each -C with its folder, and where the subcommand stands', () => {
    const options = gitOptionsOf(runOf('git --no-pager -C C:/a -P -C b grep x'));
    assert.deepEqual(
      options?.chdirs.map((word) => word.text),
      ['C:/a', 'b'],
    );
    assert.equal(options?.at, 6);
    assert.deepEqual(gitOptionsOf(runOf('git grep x')), { chdirs: [], at: 0 });
  });

  it('follows no other option, no -C it cannot read as git does, and no run with no subcommand', () => {
    for (const [line, dialect] of [
      ['git -CC:/a grep x', 'bash'],
      ['git -c core.pager=less grep x', 'bash'],
      ['git --git-dir=C:/a/.git grep x', 'bash'],
      ['git --work-tree C:/a grep x', 'bash'],
      ['git --no-pa grep x', 'bash'],
      ["git -C '' grep x", 'bash'],
      ['git -C ~/a grep x', 'bash'],
      ["git -C '~/a' grep x", 'bash'],
      ['git -C $X grep x', 'bash'],
      ['git -C C:/a/* grep x', 'bash'],
      ['git -C $env:X grep x', 'powershell'],
      ["git -C '~/a' grep x", 'powershell'],
      ['git -C', 'bash'],
      ['git --no-pager -C C:/a', 'bash'],
    ] as const) {
      assert.equal(gitOptionsOf(runOf(line, dialect)), undefined, line);
    }
  });

  it('follows no -C that climbs with a .. segment, since git climbs from where a link leads (T7730)', () => {
    for (const [line, dialect] of [
      ['git -C a/.. grep x', 'bash'],
      ['git -C a -C .. grep x', 'bash'],
      ['git -C ../v grep x', 'bash'],
      ['git -C C:/a/../b grep x', 'bash'],
      ['git -C a\\.. grep x', 'powershell'],
      ['git -C .. grep x', 'powershell'],
    ] as const) {
      assert.equal(gitOptionsOf(runOf(line, dialect)), undefined, line);
    }
    assert.deepEqual(
      gitOptionsOf(runOf('git -C a..b -C ./c grep x'))?.chdirs.map((word) => word.text),
      ['a..b', './c'],
      'a name holding two dots is no climb',
    );
  });
});

describe('gitStartOf', () => {
  it('resolves each -C from the one before, as git applies them', () => {
    assert.equal(gitStartOf(runOf('git grep x'), 'C:/u')?.dir, 'C:\\w');
    assert.equal(gitStartOf(runOf('git -C C:/a -C b grep x'), 'C:/u')?.dir, 'C:\\a\\b');
    assert.equal(gitStartOf(runOf('git -C C:/a grep x', 'powershell'), 'C:/u')?.dir, 'C:\\a');
  });

  it('reads a Git Bash /c/x as C:/x, only in bash', () => {
    assert.equal(gitStartOf(runOf('git -C /c/a grep x'), 'C:/u')?.dir, 'C:\\a');
  });

  it('is undefined when the start folder is only known when the line runs, or an option is not followed', () => {
    assert.equal(gitStartOf(runOf('git -C C:/a grep x', 'bash', { cwd: undefined }), 'C:/u'), undefined);
    assert.equal(gitStartOf(runOf('git -c a=b grep x'), 'C:/u'), undefined);
  });
});
