import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { settingCommands } from './command-settings.ts';
import { credentialReadFindings, NO_SEARCH_START } from './credential-reads.ts';

/** A store command, and how the guard names it. */
const READ = 'gh auth token';

function runs(line: string, dialect: ShellDialect) {
  return runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
}

/** How the guard names each credential read in `line`. */
function reads(line: string, dialect: ShellDialect = 'bash'): string[] {
  return credentialReadFindings(line, runs(line, dialect), NO_SEARCH_START).map((finding) => (finding.kind === 'credential' ? finding.via : finding.kind));
}

/** The text of each command the settings of `line` hold. */
function texts(line: string, dialect: ShellDialect = 'bash'): string[] {
  return settingCommands(runs(line, dialect)).map(({ text }) => text);
}

describe('credentialReadFindings on settings that hold a command', () => {
  it('names a store read in a variable a program runs, set for one program', () => {
    for (const name of ['GIT_PAGER', 'PAGER', 'GH_PAGER', 'GIT_EDITOR', 'EDITOR', 'VISUAL', 'GIT_SEQUENCE_EDITOR', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_EXTERNAL_DIFF', 'BROWSER']) {
      assert.deepEqual(reads(`${name}='${READ}' git log`), [READ], name);
      assert.deepEqual(reads(`env ${name}='${READ}' git log`), [READ], name);
    }
    assert.deepEqual(reads(`LESSOPEN='|${READ} %s' less f`), [READ]);
  });

  it('names it in a variable set for the rest of the shell, in each dialect', () => {
    const cases: readonly (readonly [string, ShellDialect])[] = [
      [`GIT_PAGER='${READ}'; git log`, 'bash'],
      [`export GIT_PAGER='${READ}' && git log`, 'bash'],
      [`declare -x PAGER='${READ}'; git log`, 'bash'],
      [`$env:GIT_PAGER = '${READ}'; git log`, 'powershell'],
      [`Set-Item env:GIT_PAGER '${READ}'; git log`, 'powershell'],
      [`Set-Item -Path Env:\\GIT_PAGER -Value '${READ}'; git log`, 'powershell'],
      [`[Environment]::SetEnvironmentVariable('GIT_PAGER', '${READ}'); git log`, 'powershell'],
      [`set GIT_PAGER=${READ}&& git log`, 'cmd'],
      [`set "GIT_PAGER=${READ}" && git log`, 'cmd'],
      [`setx GIT_PAGER "${READ}"`, 'cmd'],
    ];
    for (const [line, dialect] of cases) {
      assert.deepEqual(reads(line, dialect), [READ], line);
    }
  });

  it('names it in git config given for one run or written, whatever the key', () => {
    const lines = [
      `git -c core.pager='${READ}' log`,
      `git -C C:/w --no-pager -c core.editor='${READ}' commit`,
      `git -c diff.x.textconv='${READ}' diff`,
      `git -c alias.t='!${READ}' t`,
      `git config --global core.pager '${READ}'`,
      `git config set core.pager '${READ}'`,
      `git clone -c core.sshCommand='${READ}' u d`,
      `git clone --config=core.sshCommand='${READ}' u d`,
      `V='${READ}' git --config-env=core.pager=V log`,
      `V='${READ}' git --config-env core.pager=V log`,
      `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0='${READ}' git log`,
      `GIT_CONFIG_PARAMETERS="'core.pager'='${READ}'" git log`,
      `GIT_CONFIG_PARAMETERS="'a.b=c' 'core.pager=${READ}'" git log`,
    ];
    for (const line of lines) {
      assert.deepEqual(reads(line), [READ], line);
    }
  });

  it('names it behind other words of the value: a pipe, a shell, an alias of a git command, a setting inside a setting', () => {
    assert.deepEqual(reads(`GIT_PAGER='less; ${READ} | tee t' git log`), [READ]);
    assert.deepEqual(reads(`GIT_PAGER='sh -c "${READ}"' git log`), [READ]);
    assert.deepEqual(reads("git -c alias.c='credential fill' c"), ['git credential fill']);
    assert.deepEqual(reads(`GIT_PAGER="git -c core.pager='${READ}' log" git log`), [READ]);
  });

  it("names teamrig's own helper asked for a key by a split spelling in a value", () => {
    assert.deepEqual(reads(`GIT_ASKPASS='teamrig git-credential "g"et' git fetch`), ['teamrig git-credential get']);
  });

  it('lets ordinary settings pass', () => {
    const lines = [
      'GIT_PAGER=cat git log',
      "PAGER='less -FRX' git log",
      "GIT_EDITOR='code --wait' git commit",
      'GIT_EDITOR=true git rebase --continue',
      "GIT_SSH_COMMAND='ssh -i C:/u/.ssh/id -o IdentitiesOnly=yes' git fetch",
      "git -c user.name='A B' -c core.quotepath=false commit -m x",
      'git -c credential.helper= push',
      "git config --global credential.helper '!gh auth git-credential'",
      "git config credential.helper '!teamrig git-credential'",
      "git config alias.st 'status -sb'",
      'git config --get core.pager',
      'GIT_PAGER="$P" git log',
      'git --config-env=core.pager=V log',
    ];
    for (const line of lines) {
      assert.deepEqual(reads(line), [], line);
    }
  });

  it('lets a store command pass as the text of a variable no program runs, or of a commit', () => {
    assert.deepEqual(reads(`NOTE='${READ} is refused'; teamrig add --text "$NOTE"`), []);
    assert.deepEqual(reads(`git commit -m '${READ}'`), []);
  });
});

describe('settingCommands', () => {
  it('gives each command once, a config value also as the git alias it may be', () => {
    assert.deepEqual(texts("GIT_PAGER='a b' PAGER='a b' git log"), ['a b']);
    assert.deepEqual(texts("git -c x.y='a b' log"), ['a b', 'git a b']);
    assert.deepEqual(texts("git -c x.y='!a b' log"), ['a b']);
  });

  it('gives nothing for a line with no such setting, or one left empty', () => {
    for (const line of ['git log', 'X=1 node a.js', 'GIT_PAGER= git log', 'git -c', 'git -c core.bare log', 'export GIT_PAGER', 'env']) {
      assert.deepEqual(texts(line), [], line);
    }
  });

  it('stops at a fixed depth of settings inside settings', () => {
    let line = 'GIT_PAGER=last git log';
    for (let depth = 0; depth < 6; depth += 1) {
      line = `GIT_PAGER=${JSON.stringify(line)} git log`;
    }
    assert.equal(texts(line).length, 4);
  });

  it('reads a long value in time in proportion to it', () => {
    assertGrowsLinearly(
      'settingCommands',
      (scale) => runs(`git -c core.pager='${'less a; '.repeat(scale)}' log`, 'bash'),
      (read) => assert.equal(settingCommands(read).length, 2),
      { base: 200 },
    );
  });
});
