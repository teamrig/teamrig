import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SECRET_GUARD } from '../config/defaults.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { FakeGitPicks } from '../testing/fake-git-picks.ts';
import { testSecrets } from '../testing/host.ts';
import { describeFinding } from './findings.ts';
import { secretRulesOf } from './rules.ts';
import { NO_SCRIPTS } from './script-reads.ts';
import { shellFindings } from './shell.ts';

const rules = secretRulesOf(DEFAULT_SECRET_GUARD, 'C:/u', 'win32', testSecrets());

function printed(command: string, dialect: ShellDialect = 'bash'): string[] {
  return shellFindings(command, { cwd: 'C:/w', home: 'C:/u', dialect }, rules, NO_SCRIPTS).map(describeFinding);
}

describe('shellFindings', () => {
  it('names each secret a line would print, once', () => {
    assert.deepEqual(printed('cat .env; cat .env; printenv GITHUB_TOKEN; echo "$(cat ~/.npmrc)"'), [
      'the content of .env',
      'the value of $GITHUB_TOKEN',
      'the content of ~/.npmrc',
    ]);
    assert.deepEqual(printed('$env:GITHUB_TOKEN; [Environment]::GetEnvironmentVariable("NPM_TOKEN")', 'powershell'), [
      'the value of $GITHUB_TOKEN',
      'the value of $NPM_TOKEN',
    ]);
  });

  it('lets a line pass when no secret it reads reaches the screen', () => {
    const lines = [
      'cat .env | wc -c',
      'grep -q GITHUB_TOKEN .env',
      'curl -H "Authorization: Bearer $(cat ~/.token)" https://x',
      'X=$(cat .env); echo done',
      'printenv | wc -l',
      'cat ~/.npmrc > /tmp/npmrc.bak',
      'echo "$GITHUB_TOKEN" | docker login ghcr.io -u me --password-stdin',
      'node -e "fetch(u, {headers: {a: process.env.NPM_TOKEN}})"',
      'ssh host "cat .env | sha256sum"',
      'kubectl config view --raw > kube.bak',
      'kubectl config view',
    ];
    assert.deepEqual(lines.filter((line) => printed(line).length > 0), []);
    assert.deepEqual(printed('[Environment]::GetEnvironmentVariable("NPM_TOKEN") | Set-Clipboard; if ($env:GH_TOKEN) { "set" }', 'powershell'), []);
  });

  it('reads a [Type]::Member call by what it returns, its arguments being its own', () => {
    const lines: readonly (readonly [string, readonly string[]])[] = [
      ['[Environment]::GetEnvironmentVariables()', ['the whole environment']],
      ['[System.Environment]::GetEnvironmentVariables() | ConvertTo-Json', ['the whole environment']],
      ['([Environment]::GetEnvironmentVariables())', ['the whole environment']],
      ['Write-Output ([Environment]::GetEnvironmentVariable("NPM_TOKEN"))', ['the value of $NPM_TOKEN']],
      ['[Math]::Max(1, 2) + $env:GITHUB_TOKEN', ['the value of $GITHUB_TOKEN']],
      ['[Environment]::NewLine + $env:GITHUB_TOKEN', ['the value of $GITHUB_TOKEN']],
      ['[string]::IsNullOrEmpty($env:GITHUB_TOKEN)', []],
      ['[string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable("NPM_TOKEN"))', []],
      ['[Environment]::GetEnvironmentVariable("NPM_TOKEN") -eq "x"', []],
      ['$x = [Environment]::GetEnvironmentVariables()', []],
      ['[Environment]::GetEnvironmentVariables() | Out-Null', []],
      ['[Environment]::GetEnvironmentVariables() > f', []],
    ];
    assert.deepEqual(lines.map(([line]) => printed(line, 'powershell')), lines.map(([, found]) => found));
  });

  it('reads a [Type]::Member call that prints, passes on or reads a secret as printing it (T2017)', () => {
    const lines: readonly (readonly [string, readonly string[]])[] = [
      ['[Console]::WriteLine($env:GITHUB_TOKEN)', ['the value of $GITHUB_TOKEN']],
      ['[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:GITHUB_TOKEN))', ['the value of $GITHUB_TOKEN']],
      ['[System.Text.Encoding]::ASCII.GetBytes($env:NPM_TOKEN)', ['the value of $NPM_TOKEN']],
      ['[string]::Join(",", $env:GITHUB_TOKEN, "x")', ['the value of $GITHUB_TOKEN']],
      ['[uri]::EscapeDataString($env:NPM_TOKEN) | Write-Output', ['the value of $NPM_TOKEN']],
      ['[IO.File]::ReadAllText(".env")', ['the content of .env']],
      ['[string]::IsNullOrEmpty($env:GITHUB_TOKEN)', []],
      ['[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:GITHUB_TOKEN)) | Set-Clipboard', []],
      ['$b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:GITHUB_TOKEN))', []],
      ['[Console]::WriteLine($env:HOME)', []],
    ];
    assert.deepEqual(lines.map(([line]) => printed(line, 'powershell')), lines.map(([, found]) => found));
    assert.deepEqual(printed('echo "[Console]::WriteLine($GITHUB_TOKEN)" > f'), [], 'a bash line holds no [Console] call');
  });

  it('reads every [Type]::Member call as passing its arguments on, but the few that only answer about them (T2961)', () => {
    const lines: readonly (readonly [string, readonly string[]])[] = [
      ['[regex]::Replace($env:GITHUB_TOKEN, "^", "")', ['the value of $GITHUB_TOKEN']],
      ['[Text.RegularExpressions.Regex]::Split($env:NPM_TOKEN, "-")', ['the value of $NPM_TOKEN']],
      ['[Web.HttpUtility]::UrlEncode($env:GITHUB_TOKEN)', ['the value of $GITHUB_TOKEN']],
      ['[Convert]::ToBase64CharArray($env:NPM_TOKEN, 0, 4, $out, 0)', ['the value of $NPM_TOKEN']],
      ['[Text.UTF8Encoding]::new().GetBytes($env:GITHUB_TOKEN)', ['the value of $GITHUB_TOKEN']],
      ['[Acme.Unknown]::Call($env:GITHUB_TOKEN)', ['the value of $GITHUB_TOKEN']],
      ['[string]::IsNullOrWhiteSpace($env:GITHUB_TOKEN)', []],
      ['[string]::Equals($env:GITHUB_TOKEN, "x")', []],
      ['[System.String]::CompareOrdinal($env:NPM_TOKEN, "x")', []],
      ['[System.Text.Encoding]::UTF8.GetByteCount($env:GITHUB_TOKEN)', []],
      ['[Environment]::SetEnvironmentVariable("GH_TOKEN", $env:GITHUB_TOKEN, "User")', []],
      ['[IO.File]::WriteAllText("C:/w/t.txt", $env:NPM_TOKEN)', []],
      ['[string]::Equals($env:HOME, "x") + $env:GITHUB_TOKEN', ['the value of $GITHUB_TOKEN']],
    ];
    assert.deepEqual(lines.map(([line]) => printed(line, 'powershell')), lines.map(([, found]) => found));
  });

  it('reads the lines a container or a remote host runs, to a depth', () => {
    assert.deepEqual(printed("kubectl exec p -- sh -c 'cat .env'"), ['the content of .env']);
    assert.deepEqual(printed('kubectl get secret app -o yaml'), ["a Kubernetes secret's data"]);
    assert.deepEqual(printed('ssh a kubectl config view --raw'), ["the secrets in this kubectl command's output"]);
    assert.deepEqual(printed('ssh a ssh b ssh c ssh d cat .env'), ['the content of .env']);
    assert.deepEqual(printed('ssh a ssh b ssh c ssh d ssh e cat .env'), []);
  });

  describe("a git grep pathspec settled by git's pick only on a line of repository searches alone", () => {
    /** The findings with `picks` answering every git ask, in a folder git takes as a work tree. */
    function picked(command: string, picks: FakeGitPicks, dialect: ShellDialect = 'bash'): string[] {
      const context = { cwd: 'C:/w', home: 'C:/u', dialect, inWorkTree: () => true, gitPicks: picks };
      return shellFindings(command, context, rules, NO_SCRIPTS).map(describeFinding);
    }

    it('passes a search line whose pathspec git picks no secret for', () => {
      const picks = new FakeGitPicks(['C:/w/src/a.ts']);
      assert.deepEqual(picked("git grep -n x origin/main -- 'src/**' ':!src/testing/**'", picks), []);
      assert.equal(picks.asked.length, 1);
    });

    it('asks git in the -C folder of a search line, so a pathspec it picks no secret for passes (#3784)', () => {
      const line = "git -C C:/v grep -n x origin/main -- 'src/merge/**'";
      const picks = new FakeGitPicks(['C:/v/src/merge/a.ts']);
      assert.deepEqual(picked(line, picks), []);
      assert.deepEqual(
        picks.asked.map(({ dir }) => dir),
        ['C:\\v'],
      );
      assert.deepEqual(picked(line, new FakeGitPicks(['C:/v/src/merge/.env'])), ['the content of src/merge/**']);
      assert.deepEqual(picked(line.replace('-C C:/v', '-C C:/v -c core.pager=less'), new FakeGitPicks([])), ['the content of src/merge/**']);
      assert.deepEqual(picked("git --no-pager grep -n x -- 'src/**'", new FakeGitPicks(['C:/w/src/a.ts'])), []);
    });

    it('judges the pathspec by its text where another step on the line could change what git reads', () => {
      const lines: readonly (readonly [string, ShellDialect])[] = [
        ["git add -f .env; git grep --cached -e '' -- .env", 'bash'],
        ["GIT_INDEX_FILE=x git grep --cached -e '' -- .env", 'bash'],
        ["export GIT_DIR=x; git grep -e '' -- .env", 'bash'],
        ["$env:GIT_INDEX_FILE = 'x'; git grep --cached -e '' -- .env", 'powershell'],
      ];
      for (const [line, dialect] of lines) {
        const picks = new FakeGitPicks([]);
        assert.ok(picked(line, picks, dialect).includes('the content of .env'), line);
        assert.deepEqual(picks.asked, [], line);
      }
    });
  });
});
