import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { mayChangeGitConfig } from './config-change.ts';

/** The home folder as a line spells it, apart from the path after it, which the scrub would take for a real one. */
const HOME = '~';

function expectChange(expected: boolean, lines: readonly string[], dialect: ShellDialect = 'bash'): void {
  for (const line of lines) {
    assert.equal(mayChangeGitConfig(runsOf(line, { cwd: resolve('/', 'work', 'app'), home: resolve('/', 'u'), dialect })), expected, line);
  }
}

describe('mayChangeGitConfig', () => {
  it('counts a program that may write a file of git config, named from the folder it runs in', () => {
    expectChange(true, [
      ...['cp x .git/config', `install -m 600 x ${HOME}/.gitconfig`, 'ln -sf x .git/modules/lib/config', 'tee .git/config.worktree', `vi ${HOME}/.config/git/config`, 'rm /etc/gitconfig'],
      ...['cd .git && mv x config', 'dd of=.git/config', '$TOOL .git/config', "python3 - <<'E'\nopen('.git/config', 'w')\nE", 'git checkout x -- .gitconfig'],
    ]);
  });

  it('counts a redirection into one, by a command that starts no program too', () => {
    expectChange(true, ['cat x > .git/config', '> .git/config', 'cd .git; echo x >> config']);
  });

  it('counts commands the shell itself runs that the line does not show', () => {
    expectChange(true, ['source ./env.sh', '. ./env.sh', 'eval "$X"', 'eval "git $X"']);
    expectChange(false, ["eval 'npm test'", 'bash ./env.sh', "trap \"$X\" EXIT"]);
  });

  it('counts a script the shell runs in its own process, in each shell', () => {
    expectChange(true, [String.raw`. .\env.ps1`, String.raw`& .\env.ps1`, String.raw`.\env.ps1`, String.raw`. "$PSScriptRoot\Env.PS1" -Quick`], 'powershell');
    expectChange(true, ['call env.bat', String.raw`call tools\env.cmd x`, String.raw`call "%ROOT%\env.bat"`, 'env.bat', 'call env.bat prod', 'call start.cmd', 'if exist env.bat call env.bat'], 'cmd');
    expectChange(false, [String.raw`pwsh -File .\env.ps1`, String.raw`Get-Content .\env.ps1`, String.raw`.\env.exe`], 'powershell');
    expectChange(false, ['type env.bat', 'call npm test', 'pwsh -File env.ps1'], 'cmd');
    expectChange(false, ['./env.bat', './env.ps1']);
  });

  it('counts a script named without its ending, in PowerShell and cmd', () => {
    expectChange(true, [String.raw`. .\env`, String.raw`& .\env`, String.raw`.\env`, '. env', './setup x', String.raw`. .\setup`, String.raw`& tools\setup x`], 'powershell');
    expectChange(true, ['call env', String.raw`call .\env`, String.raw`call tools\setup x`, String.raw`..\setup`, 'if exist env.bat call env'], 'cmd');
    expectChange(false, ['npm test', '& npm test', '/usr/bin/node x', String.raw`.\node_modules\.bin\tsc`, 'Get-ChildItem Env:', '$env:PATH', 'cd src/app', 'if (a) { b }'], 'powershell');
    expectChange(false, ['npm test', 'call npm test', String.raw`node_modules\.bin\tsc -p .`, String.raw`cd src\app`, 'if exist x npm test'], 'cmd');
    expectChange(false, ['./env', './setup x', 'tools/setup', 'env']);
  });

  it('counts a git folder named by a variable, by the git command that tells it, or by a glob', () => {
    expectChange(true, [
      ...['cp x "$GIT_DIR/hooks/a"', 'echo x > "$GIT_DIR/HEAD"', 'cp x "${GIT_COMMON_DIR}/a"', 'rm "$(git rev-parse --git-dir)/index.lock"', 'cp x "$(git rev-parse --git-path hooks)"'],
      ...['cp x "$D/HEAD"', 'cp x "$D/config"', 'cp x $D/refs/heads/x', 'echo x > "$D/packed-refs"', '(cd "$D" && cp x "$E/ORIG_HEAD")'],
      ...['cp x .g*/HEAD', 'cp x .gi?/a', 'cp x .[a-g]it/a', 'cp x .[[:alpha:]]it/a', 'rm -rf .g*', 'cp x sub/.??*/a', 'cp x */HEAD'],
      ...['cp -r x/. "$PWD"/.g?t', 'cp x "$D"/.g*/info/a', 'cp x "$D/.g"*/info/a', 'cp x "$D/CONFIG"', `cp x "$D${'/refs/heads/a'.repeat(8000)}\nb"`],
    ]);
    expectChange(false, [
      ...['cp a "$OUT/x"', 'cp "$A" "$B"', 'npm run "$TASK"', 'cat "$GIT_DIR/HEAD"', 'cat .g*/HEAD', 'echo x > "$OUT/config.json"', 'cp HEAD.md "$OUT"'],
      ...['cp src/*.ts out', 'rm -rf dist/*', 'rm .env*', 'cp x .gi?hub/a', 'cp x "$PWD"/.gi?hub/a', "sed -i 's/.*/x/' a", 'sed -i "s/.*/$V/" a', 'cp x "$D/.g*/a"', 'cp x [a-z]*/b', 'cp x "a/HEAD"', `cp x .${'g*i?'.repeat(5000)}/a`],
    ]);
    expectChange(true, [String.raw`Set-Content .g*\a x`], 'powershell');
    expectChange(false, [String.raw`Set-Content .gi?hub\a x`], 'powershell');
  });

  it('counts one only known when the line runs, unless its ending says it is a program', () => {
    expectChange(true, ['. $script', '& $script x', '. "$PSScriptRoot\\env"'], 'powershell');
    expectChange(true, ['call %SCRIPT%', '%SCRIPT% x'], 'cmd');
    expectChange(false, ['& "$ROOT\\tool.exe" x', '$x = Get-Date'], 'powershell');
    expectChange(false, ['"%ROOT%\\tool.exe" x'], 'cmd');
    expectChange(false, ['$TOOL test']);
  });

  it('counts no program that only reads one, and no other file', () => {
    expectChange(false, [
      ...['cat .git/config', 'grep url < .git/config', 'cat .git/config 2>/dev/null', 'git add .gitconfig', 'git commit -m "read .git/config"', 'echo .git/config'],
      ...['cp a src/config.ts', 'vi config', 'npm run config', 'cp a my-git/config-old'],
    ]);
  });

  it('counts a write to any file of a git folder, a bare repository included', () => {
    expectChange(true, [
      ...['cp a .git/HEAD', 'sed -i s/a/b/ .git/packed-refs', 'echo x > .git/refs/heads/x', 'cp a .git/remotes/origin', 'cp a .git/config.txt', 'rm .git/index.lock', 'cp a ../web.git/HEAD'],
      ...['cd .git && cp a HEAD', 'cd .git/refs; echo x > heads/x', 'cd ../web.git; tee HEAD', 'rm -rf .git', 'cp -r a/. sub/.git', 'tar -xf a.tar -C.git', '$TOOL .git/HEAD'],
    ]);
    expectChange(false, [
      ...['cp a .gitignore', 'echo x >> .gitattributes', 'cp a .github/workflows/ci.yml', 'cp a web.git-old/HEAD', 'cp a .git-old/HEAD', 'npm install https://example.com/acme/web.git'],
      ...['cat .git/HEAD', 'ls .git', 'cat .git/packed-refs > refs.txt', 'cd .git; cat HEAD', 'cd .git; cd ..; cp a HEAD'],
    ]);
  });

  it('counts a reader given an option or a command that writes the file', () => {
    expectChange(true, [
      ...['less -o .git/config x', 'less -O.git/config x', 'less -No .git/config x', 'less --log-file=.git/config x', 'less --LOG-FILE=.git/config x'],
      ...['git diff --output=.git/config', 'git log --output .git/config', 'git show --outpu=.git/config', 'cd .git; git log --output=config'],
      ...['gh release download v1 -O .git/config', 'gh release download v1 -D .git', 'gh -R acme/web run download 7 -D.git', 'gh run download 7 --dir=.git/refs', 'gh repo clone acme/web .git/x'],
    ]);
    expectChange(false, [
      ...['less .git/config', 'less -N .git/config', 'git log -- .git/config', 'git log --oneline -- .git/config', 'git diff --output=x.diff', 'less -o x.log y'],
      ...['gh release download v1 -O x.zip', 'gh run download 7 -D out', 'gh pr create --title x --body "read .git/config"', 'gh release view v1'],
    ]);
  });

  it('reads PowerShell the same way', () => {
    expectChange(true, [String.raw`Set-Content .git\config x`, 'Invoke-Expression $x'], 'powershell');
    expectChange(false, [String.raw`Get-Content .git\config`], 'powershell');
  });
});
