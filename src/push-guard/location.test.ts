import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, resolve, win32 } from 'node:path';
import { bashDrivePath, bashNativeWord, Location, resolveDir } from './location.ts';
import { commandRun } from './search-path.ts';
import { parseShell, type ShellDialect, type ShellWord } from './tokenizer.ts';

const CWD = '/work/app';
const HOME = '/u';

/** Runs every command of `line` through `location`, as the guard does. */
function walk(line: string, dialect: ShellDialect = 'bash', location = new Location(CWD, HOME)): Location {
  for (const command of parseShell(line, dialect).commands) {
    location.enter(command.subshells);
    location.apply(command.words, dialect);
  }
  return location;
}

/** The folder after `line` runs in a location that starts in `start`. */
const dirAfter = (line: string, dialect: ShellDialect = 'bash', start = CWD): string | undefined => walk(line, dialect, new Location(start, HOME)).dir;
/** The folder after `line` runs in a location that follows the search path. */
const askingDirAfter = (line: string): string | undefined => walk(line, 'bash', new Location(CWD, HOME, undefined, 'clear')).dir;
const word = (text: string, dynamic = false): ShellWord => ({ text, dynamic });

describe('resolveDir', () => {
  it("puts a Windows path rooted without a drive on the current folder's drive, not the guard process's", () => {
    assert.equal(resolveDir('D:\\work', '\\x', 'C:/u', win32), 'D:\\x');
    assert.equal(resolveDir('D:\\work', '/c/x', 'C:/u', win32), 'D:\\c\\x');
    assert.equal(resolveDir('D:\\work', 'E:\\y', 'C:/u', win32), 'E:\\y');
  });

  it('resolves relative, absolute and home targets', () => {
    assert.equal(resolveDir(CWD, 'sub', HOME), resolve(CWD, 'sub'));
    assert.equal(resolveDir(CWD, '~', HOME), resolve(HOME));
    assert.equal(resolveDir(CWD, '~/x', HOME), resolve(HOME, 'x'));
    assert.equal(resolveDir(undefined, '/abs', HOME), resolve('/abs'));
    assert.equal(resolveDir(undefined, 'sub', HOME), undefined);
  });

  it('resolves a path with a drive letter by Windows rules on every host', () => {
    assert.equal(resolveDir(CWD, 'D:\\x', HOME), 'D:\\x');
    assert.equal(resolveDir('C:\\work', 'sub', HOME), 'C:\\work\\sub');
    assert.equal(resolveDir('C:\\work', '..\\other', HOME), 'C:\\other');
    assert.equal(resolveDir(CWD, '~/x', 'C:/u'), 'C:\\u\\x');
  });

  it('keeps a path in the \\\\ share a drive folder led to by Windows rules, never under the guard\'s own folder, on every host', () => {
    const share = resolveDir('C:/w', '//host/share', 'C:/u', posix);
    assert.equal(share, '\\\\host\\share\\');
    assert.equal(resolveDir(share, 'x.sh', 'C:/u', posix), '\\\\host\\share\\x.sh');
    assert.equal(resolveDir(undefined, '\\\\?\\UNC\\host\\share', 'C:/u', posix), '\\\\?\\UNC\\host\\share');
  });
});

describe('bashDrivePath', () => {
  it('names a Git Bash drive path as Windows does only on a host whose home names a drive, and any other path as it is', () => {
    assert.equal(bashDrivePath('/c/kit/bin/teamrig', 'C:/u'), 'C:/kit/bin/teamrig');
    assert.equal(bashDrivePath('/d', 'C:/u'), 'D:/');
    assert.equal(bashDrivePath('/usr/bin/git', 'C:/u'), '/usr/bin/git');
    assert.equal(bashDrivePath('kit/bin/teamrig', 'C:/u'), 'kit/bin/teamrig');
    assert.equal(bashDrivePath('/c/kit', '/u'), '/c/kit', 'a POSIX host has no drives');
  });
});

describe('bashNativeWord', () => {
  it('turns a /c/x word or an option value into C:/x on a Windows home, as MSYS hands it to git', () => {
    assert.deepEqual(bashNativeWord(word('/c/x'), 'C:/u'), word('C:/x'));
    assert.deepEqual(bashNativeWord(word('--git-dir=/d/r/.git'), 'C:/u'), word('--git-dir=D:/r/.git'));
    assert.deepEqual(bashNativeWord(word('t1-x'), 'C:/u'), word('t1-x'));
    assert.deepEqual(bashNativeWord(word('/c/x', true), 'C:/u'), word('/c/x', true));
    assert.deepEqual(bashNativeWord(word('/c/x'), '/u'), word('/c/x'));
  });
});

describe('Location: the start folder', () => {
  it('resolves and normalises the start folder and home', () => {
    assert.equal(new Location('/work/app/', HOME).dir, resolve(CWD));
    assert.equal(new Location('C:/work/', HOME).dir, 'C:\\work');
    assert.equal(walk('cd', 'bash', new Location(CWD, 'C:/u/')).dir, 'C:\\u');
    assert.equal(new Location(undefined, HOME).dir, undefined);
  });
});

describe('Location: bash', () => {
  it('follows cd, cd -, a bare cd and cd options', () => {
    assert.equal(dirAfter('cd sub'), resolve(CWD, 'sub'));
    assert.equal(dirAfter('cd sub; cd -'), resolve(CWD));
    assert.equal(dirAfter('cd'), resolve(HOME));
    assert.equal(dirAfter('cd -P -- sub other'), resolve(CWD, 'sub'));
    assert.equal(dirAfter('cd "$X"'), undefined);
  });

  it('follows a folder command behind assignments and builtin', () => {
    assert.equal(dirAfter('FOO=1 cd sub'), resolve(CWD, 'sub'));
    assert.equal(dirAfter('FOO=1 BAR+="$X" cd sub'), resolve(CWD, 'sub'));
    assert.equal(dirAfter('builtin cd sub'), resolve(CWD, 'sub'));
    assert.equal(dirAfter('FOO=1 builtin -- cd sub'), resolve(CWD, 'sub'));
    assert.equal(dirAfter('FOO=1 pushd a; FOO=1 popd'), resolve(CWD));
  });

  it("takes no known folder from a cd that reads the command's own HOME or OLDPWD", () => {
    assert.equal(askingDirAfter('HOME=/srv cd'), undefined);
    assert.equal(askingDirAfter('OLDPWD=/srv cd -'), undefined);
    assert.equal(askingDirAfter('HOME=/srv cd sub'), resolve(CWD, 'sub'));
    assert.equal(askingDirAfter('HOME=/srv cd /abs; cd -'), resolve(CWD));
  });

  it('trusts no folder after command cd, which moves bash and not zsh', () => {
    assert.equal(askingDirAfter('command cd /abs'), undefined);
    assert.equal(askingDirAfter('builtin command -p -- cd sub'), undefined);
    assert.equal(askingDirAfter('command cd sub; cd -'), undefined);
    assert.equal(askingDirAfter('command cd sub; cd /abs'), resolve('/abs'));
  });

  it('keeps the folder it had behind a prefix unless asked to follow the search path', () => {
    for (const line of [
      'command cd .',
      'command cd /abs',
      'HOME=/srv cd',
      'OLDPWD=/srv cd -',
      'FOO=1 cd "$X"',
      'builtin cd "$X"',
      'FOO=1 pushd "$X"',
      'FOO=1 pushd +1',
      'FOO=1 pushd -n "$X"; popd',
    ]) {
      assert.equal(dirAfter(line), resolve(CWD), line);
    }
    assert.equal(dirAfter('pushd a; command popd; popd'), resolve(CWD));
    assert.equal(dirAfter('cd "$X"'), undefined, 'one with no prefix is read as before');
    assert.equal(new Location(CWD, HOME).apply([word('command'), word('cd'), word('.')], 'bash'), false);
  });

  it('stays where it is when a prefix runs no folder command', () => {
    assert.equal(dirAfter('command -v cd'), resolve(CWD));
    assert.equal(dirAfter('command git status'), resolve(CWD));
    assert.equal(dirAfter('env FOO=1 cd sub'), resolve(CWD));
    assert.equal(dirAfter('FOO=1'), resolve(CWD));
  });

  it('follows pushd and popd, and stops trusting a rotated stack', () => {
    assert.equal(dirAfter('pushd a && pushd b && popd'), resolve(CWD, 'a'));
    assert.equal(dirAfter('pushd a; pushd'), resolve(CWD));
    assert.equal(dirAfter('pushd'), resolve(CWD));
    assert.equal(dirAfter('popd'), resolve(CWD));
    assert.equal(dirAfter('pushd +1'), undefined);
    assert.equal(dirAfter('pushd a; popd +1'), undefined);
  });

  it('trusts no stack entry after a rotation, so a later popd or cd - names no stale folder', () => {
    assert.equal(dirAfter('pushd a; pushd b; popd +1; popd'), undefined);
    assert.equal(dirAfter('pushd a; pushd b; pushd +1; popd'), undefined);
    assert.equal(dirAfter('pushd a; popd -0; cd -'), undefined);
    assert.equal(dirAfter('pushd a; pushd +1; cd /abs'), resolve('/abs'));
  });

  it('reads pushd -n and popd -n as stack changes that leave the folder where it is', () => {
    assert.equal(dirAfter('pushd -n /elsewhere'), resolve(CWD));
    assert.equal(dirAfter('pushd -n /elsewhere; popd'), resolve('/elsewhere'));
    assert.equal(dirAfter('pushd -n /elsewhere; pushd'), resolve('/elsewhere'));
    assert.equal(dirAfter('pushd a; pushd -n /elsewhere; popd -n; popd'), resolve(CWD));
    assert.equal(dirAfter('pushd -n -- -n'), resolve(CWD));
    assert.equal(dirAfter('pushd -- -n'), resolve(CWD, '-n'));
    assert.equal(dirAfter('pushd -n'), undefined);
  });

  it('reads dirs -c as an empty stack, and dirs as a command it does not apply', () => {
    assert.equal(dirAfter('pushd /elsewhere; dirs -c; popd'), resolve('/elsewhere'));
    assert.equal(dirAfter('pushd /elsewhere; dirs -lc; popd'), resolve('/elsewhere'));
    assert.equal(dirAfter('pushd /elsewhere; dirs -v; popd'), resolve(CWD));
    assert.equal(new Location(CWD, HOME).apply([word('dirs'), word('-c')], 'bash'), false);
  });

  it('keeps a cd inside its subshell', () => {
    assert.equal(dirAfter('(cd a; git status)'), resolve(CWD, 'a'));
    assert.equal(dirAfter('(cd a); git status'), resolve(CWD));
    assert.equal(dirAfter('(cd a; (cd b; x); y)'), resolve(CWD, 'a'));
  });

  it('applies only folder commands', () => {
    const location = new Location(CWD, HOME);
    assert.equal(location.apply(parseShell('git push', 'bash').commands[0]?.words ?? [], 'bash'), false);
    assert.equal(location.apply([], 'bash'), false);
    assert.equal(location.apply([word('$CD', true), word('x')], 'bash'), false);
    assert.equal(location.dir, resolve(CWD));
  });

  it('starts unknown and learns only absolute folders', () => {
    assert.equal(walk('cd sub', 'bash', new Location(undefined, HOME)).dir, undefined);
    assert.equal(walk('cd /abs', 'bash', new Location(undefined, HOME)).dir, resolve('/abs'));
  });
});

describe('Location: PowerShell', () => {
  it('follows Set-Location and its parameters', () => {
    assert.equal(dirAfter('Set-Location -Path ../ops', 'powershell'), resolve(CWD, '../ops'));
    assert.equal(dirAfter('sl -LiteralPath x', 'powershell'), resolve(CWD, 'x'));
    assert.equal(dirAfter('Set-Location', 'powershell'), resolve(CWD));
    assert.equal(dirAfter('cd x; cd -', 'powershell'), resolve(CWD));
    assert.equal(dirAfter('cd +', 'powershell'), undefined);
  });

  it('follows Push-Location and Pop-Location', () => {
    assert.equal(dirAfter('Push-Location; cd x; Pop-Location', 'powershell'), resolve(CWD));
  });

  it('stops trusting the folder and the stack at a named stack, which it does not follow', () => {
    assert.equal(dirAfter('Push-Location -StackName s x; Pop-Location', 'powershell'), undefined);
    assert.equal(dirAfter('Push-Location x; Pop-Location -StackName s', 'powershell'), undefined);
    assert.equal(dirAfter('pushd -st s x; popd', 'powershell'), undefined);
    assert.equal(dirAfter('Push-Location x; Set-Location -s s; Pop-Location', 'powershell'), undefined);
    assert.equal(dirAfter('Push-Location x; Set-Location -StackName s; cd /abs; cd -', 'powershell'), undefined);
    assert.equal(dirAfter('Push-Location -StackName s x; cd /abs', 'powershell'), resolve('/abs'));
    assert.equal(dirAfter('Push-Location -PassThru x', 'powershell'), resolve(CWD, 'x'));
  });

  it('reads \\ as a separator on a POSIX host too, as PowerShell and cmd do, while bash keeps it in a name', () => {
    const onPosix = (line: string, dialect: ShellDialect): string | undefined => walk(line, dialect, new Location(CWD, HOME, posix)).dir;
    assert.equal(onPosix('Set-Location ..\\other', 'powershell'), '/work/other');
    assert.equal(onPosix('Push-Location sub\\deeper', 'powershell'), '/work/app/sub/deeper');
    assert.equal(onPosix('cd sub\\deeper', 'cmd'), '/work/app/sub/deeper');
    assert.equal(onPosix("cd 'a\\b'", 'bash'), '/work/app/a\\b');
    assert.equal(walk('cd a', 'bash', new Location(CWD, HOME, posix)).child().dir, '/work/app/a');
  });
});

describe('Location: cmd', () => {
  const C = 'C:\\work';

  it('changes drive only with /d, and joins unquoted words', () => {
    assert.equal(dirAfter('cd /d D:\\x', 'cmd', C), 'D:\\x');
    assert.equal(dirAfter('cd D:\\x', 'cmd', C), C);
    assert.equal(dirAfter('cd C:\\other', 'cmd', C), 'C:\\other');
    assert.equal(dirAfter('cd Program Files', 'cmd', C), win32.join(C, 'Program Files'));
    assert.equal(dirAfter('cd', 'cmd', C), C);
    assert.equal(dirAfter('pushd', 'cmd', C), C);
  });
});

describe('Location: nested shells and launchers', () => {
  it('gives a nested shell its own copy, and adopts a same-shell script', () => {
    const parent = walk('cd a');
    const child = parent.child();
    assert.equal(child.dir, resolve(CWD, 'a'));
    child.apply([word('cd'), word('b')], 'bash');
    assert.equal(parent.dir, resolve(CWD, 'a'));
    parent.adopt(child);
    assert.equal(parent.dir, resolve(CWD, 'a', 'b'));
  });

  it('moves to the folder a launcher names', () => {
    const location = new Location(CWD, HOME);
    location.moveTo(word('sub'), 'bash');
    assert.equal(location.dir, resolve(CWD, 'sub'));
    location.moveTo(word('$D', true), 'bash');
    assert.equal(location.dir, undefined);
  });
});

describe('Location: Git Bash drive paths', () => {
  const onWindows = (line: string): string | undefined => walk(line, 'bash', new Location('C:\\work', 'C:/u')).dir;

  it('reads cd and pushd to /c/x as C:\\x on a host whose home names a drive', () => {
    assert.equal(onWindows('cd /c/x'), 'C:\\x');
    assert.equal(onWindows('cd /d/repo/sub && git status'), 'D:\\repo\\sub');
    assert.equal(onWindows('pushd /c/x'), 'C:\\x');
  });

  it('reads a launcher folder the same way in bash, and leaves a POSIX host and PowerShell as they were', () => {
    const location = new Location('C:\\work', 'C:/u');
    location.moveTo(word('/c/x'), 'bash');
    assert.equal(location.dir, 'C:\\x');
    assert.equal(walk('cd /c/x', 'bash', new Location(CWD, HOME, posix)).dir, '/c/x');
    assert.equal(walk('cd /c/x', 'powershell', new Location('C:\\work', 'C:/u')).dir, 'C:\\c\\x');
  });
});

describe('Location: the search path of cd', () => {
  /** The folder after a bash `line`, read as the push guard does: following the search path, `clear` at its start. */
  const searching = (line: string): string | undefined => {
    const location = new Location(CWD, HOME, undefined, 'clear');
    const { commands } = parseShell(line, 'bash');
    for (const [index, command] of commands.entries()) {
      location.enter(command.subshells, commandRun(commands, index));
      location.apply(command.words, 'bash');
    }
    return location.dir;
  };
  const SUB = resolve(CWD, 'sub');

  it('knows no folder after a relative cd or pushd once the line sets one', () => {
    for (const line of [
      'CDPATH=/srv; cd sub',
      'export CDPATH=/srv; pushd sub',
      'declare -x CDPATH=/srv && cd sub',
      'CDPATH+=:/srv; cd sub',
      'CDPATH="$X"; cd sub',
      'CDPATH[0]=/srv; cd sub',
      'read -r CDPATH; cd sub',
      'printf -v CDPATH x; cd sub',
      ': ${CDPATH:=/srv}; cd sub',
      'for CDPATH in a; do :; done; cd sub',
      'cdpath=(/srv); cd sub',
      'if a; then CDPATH=/srv; fi; cd sub',
    ]) {
      assert.equal(searching(line), undefined, line);
    }
  });

  it('reads one in front of the command for that command alone', () => {
    assert.equal(searching('CDPATH=/srv cd sub'), undefined);
    assert.equal(searching('CDPATH=/srv cd /abs; cd sub'), resolve('/abs', 'sub'));
    assert.equal(searching('CDPATH=/srv; CDPATH= cd sub'), SUB);
  });

  it('follows a target bash takes without searching', () => {
    assert.equal(searching('CDPATH=/srv; cd ./sub'), SUB);
    assert.equal(searching('CDPATH=/srv; cd ../x'), resolve(CWD, '../x'));
    assert.equal(searching('CDPATH=/srv; cd ..'), resolve(CWD, '..'));
    assert.equal(searching('CDPATH=/srv; cd .'), resolve(CWD));
    assert.equal(searching('CDPATH=/srv; cd /abs'), resolve('/abs'));
    assert.equal(searching('CDPATH=/srv; cd ~/x'), resolve(HOME, 'x'));
  });

  it('follows a relative cd again once the line surely clears it', () => {
    assert.equal(searching('CDPATH=/srv; CDPATH=; cd sub'), SUB);
    assert.equal(searching('CDPATH=/srv; export CDPATH=.:; cd sub'), SUB);
    assert.equal(searching('CDPATH=/srv; unset CDPATH; cd sub'), SUB);
  });

  it('keeps it set where the clearing may not run in this shell', () => {
    for (const clearing of ['a && CDPATH=', 'CDPATH= | x', 'CDPATH= &', 'if a; then CDPATH=; fi', 'f() { echo; CDPATH=; }', 'unset -f CDPATH', "'CDPATH='", '(CDPATH=)', 'command unset CDPATH']) {
      assert.equal(searching(`CDPATH=/srv; ${clearing}\ncd sub`), undefined, clearing);
    }
  });

  it('knows no folder after a relative cd in a block, which it does not follow', () => {
    assert.equal(searching('CDPATH=/srv; if a; then cd sub; fi'), undefined);
    assert.equal(searching('CDPATH=/srv; if a; then cd /abs; fi'), resolve(CWD));
    assert.equal(searching('if a; then cd sub; fi'), resolve(CWD));
  });

  it('leaves the word alone in another program, and a subshell keeps its own', () => {
    assert.equal(searching('grep CDPATH f; cd sub'), SUB);
    assert.equal(searching('(CDPATH=/srv; cd sub); cd sub'), SUB);
  });

  it('hands it to a nested shell and takes one an eval set, never one it cleared', () => {
    const parent = new Location(CWD, HOME, undefined, 'clear');
    const child = parent.child();
    child.apply([word('CDPATH=/srv')], 'bash');
    parent.adopt(child);
    assert.equal(parent.child().apply([word('cd'), word('sub')], 'bash'), true);
    parent.adopt(new Location(CWD, HOME, undefined, 'clear'));
    parent.apply([word('cd'), word('sub')], 'bash');
    assert.equal(parent.dir, undefined);
  });

  it('starts to follow it only when asked to', () => {
    assert.equal(dirAfter('CDPATH=/srv; cd sub'), SUB);
    assert.equal(dirAfter('CDPATH=/srv cd sub'), SUB);
  });
});
