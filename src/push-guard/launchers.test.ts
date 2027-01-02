import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { ENTRY_FLAG, EVENT_FLAG, readWords } from '../kit/launcher.ts';
import { assignedName, cliWords, isAssignment, isShell, launch, LAUNCHER_FLAGS, programName, staticWord, type Launch } from './launchers.ts';
import { parseShell, type ShellDialect, type ShellWord } from './tokenizer.ts';

const show = (word: ShellWord): string => (word.dynamic ? `~${word.text}` : word.text);

/** A launch as one line: its kind, what it runs or reads, then ` env=`, ` cd=` and ` stdin` when set. */
function summary(launched: Launch): string {
  switch (launched.kind) {
    case 'nothing':
      return 'nothing';
    case 'opaque':
      return `opaque${launched.gated ? '' : '!'}: ${launched.reason}`;
    case 'file':
    case 'program':
    case 'script': {
      const head = launched.kind === 'program'
        ? `program ${[launched.program, ...launched.args].map(show).join(' ')}`
        : launched.kind === 'file'
          ? `file(${launched.dialect}) ${show(launched.file)}`
          : `script(${launched.dialect}${launched.sameShell ? ', same' : ''}) ${show(launched.script)}`;
      const env = launched.env.length === 0 ? '' : ` env=${launched.env.map((assignment) => `${assignment.name}=${show(assignment.value)}`).join(',')}`;
      const chdirs = launched.chdirs.length === 0 ? '' : ` cd=${launched.chdirs.map(show).join(',')}`;
      const stdin = launched.kind === 'program' && launched.stdinArgs ? ' stdin' : '';
      return `${head}${env}${chdirs}${stdin}`;
    }
  }
}

/** What the first command of `line` launches. */
function of(line: string, dialect: ShellDialect = 'bash'): string {
  return summary(launch(parseShell(line, dialect).commands[0]?.words ?? [], dialect));
}

function expectLaunches(rows: readonly (readonly [string, string])[], dialect: ShellDialect = 'bash'): void {
  for (const [line, expected] of rows) {
    assert.equal(of(line, dialect), expected, line);
  }
}

const STDIN = 'opaque: a shell reads its commands from stdin';
const UNKNOWN_PROGRAM = 'opaque: the program it runs is only known when it runs';

describe('programName, isAssignment and staticWord', () => {
  it('names a program by its lower-case file name without an executable extension', () => {
    assert.equal(programName('C:\\Program Files\\Git\\cmd\\GIT.EXE'), 'git');
    assert.equal(programName('/usr/bin/git'), 'git');
    assert.equal(programName('git.cmd'), 'git');
    assert.equal(programName('gitk'), 'gitk');
  });

  it('knows a shell by its program name', () => {
    assert.deepEqual(['bash', '/bin/sh', 'pwsh', 'C:\\Windows\\PowerShell.EXE', 'git', ''].map(isShell), [true, true, true, true, false, false]);
  });

  it('knows the assignments', () => {
    const words = ['A=1', '_b=', 'a_1+=x', 'a[$(x)]=1', 'a[1]+=2', '1A=1', '=x', 'a-b=1', 's/a=b/', 'a[1]'];
    assert.deepEqual(words.map(assignedName), ['A', '_b', 'a_1', 'a', 'a', undefined, undefined, undefined, undefined, undefined]);
    assert.deepEqual(words.map(isAssignment), [true, true, true, true, true, false, false, false, false, false]);
    assert.deepEqual(staticWord('x'), { text: 'x', dynamic: false });
  });
});

describe('launch: a shell given its commands on stdin by the line', () => {
  const body = staticWord('git push origin main');
  const given = (line: string): string => summary(launch(parseShell(line, 'bash').commands[0]?.words ?? [], 'bash', body));

  it('runs the heredoc or here-string as a script in a shell of its own', () => {
    assert.deepEqual(['bash', 'bash -s x', 'sh -'].map(given), new Array<string>(3).fill('script(bash) git push origin main'));
    assert.deepEqual(['pwsh', 'pwsh -NoProfile', 'pwsh -Command -', 'powershell -File -'].map(given), new Array<string>(4).fill('script(powershell) git push origin main'));
    assert.deepEqual(['cmd', 'cmd /q'].map(given), new Array<string>(2).fill('script(cmd) git push origin main'));
  });

  it('keeps it opaque under xargs, and ignores it for a script file the shell runs or a command line', () => {
    assert.equal(given('xargs bash'), STDIN);
    assert.equal(given('bash script.sh'), 'file(bash) script.sh');
    assert.equal(given('bash -c "echo"'), 'script(bash) echo');
    assert.equal(given('git'), 'program git');
  });
});

describe('launch: programs and wrappers', () => {
  it('reads nothing from an empty command', () => {
    assert.equal(summary(launch([], 'bash')), 'nothing');
  });

  it('collects variable prefixes', () => {
    expectLaunches([
      ['git push origin main', 'program git push origin main'],
      ['A=1 B=$x git push', 'program git push env=A=1,B=~$x'],
    ]);
  });

  it('reads an appending or subscripted prefix as an assignment whose value is not known (T8138)', () => {
    expectLaunches([
      ['A+=1 git push', 'program git push env=A=~1'],
      ['a[0]=1 git push', 'program git push env=a=~1'],
      ["A+=1 bash -c 'git push'", 'script(bash) git push env=A=~1'],
    ]);
  });

  it('reads a subscript to the bracket that ends it, over nested, quoted and spaced ones (T8138)', () => {
    expectLaunches([
      ['a[b[0]]=1 git push', 'program git push env=a=~1'],
      ['a[b[0]]+=1 git push', 'program git push env=a=~1'],
      ['a["x]"]=1 git push', 'program git push env=a=~1'],
      ['a[1 + 2]=1 git push', 'program git push env=a=~1'],
      ['a["]" + 1]=1 B=2 git push', 'program git push env=a=~1,B=2'],
      ['a[$i + 1]=1 git push', 'program git push env=a=~1'],
      ['if a[1 + 2]=1 git push', 'program git push env=a=~1'],
      ['a[1 + 2]=1', 'nothing'],
      ['echo a[1 + 2]=1', 'program echo a[1 + 2]=1'],
      ['a[12].sh x', 'program a[12].sh x'],
      ['"a["1 x', 'program a[1 x'],
    ]);
  });

  it('is in doubt where the words do not show the end of a subscript (T8138)', () => {
    const unended = 'opaque: where the subscript in front of the program ends is unclear';
    expectLaunches([
      ['a[1 + 2 git push', unended],
      ['A=1 a[1 | 2]=1 git push', unended],
      ['a[b[0]=1 git push', unended],
      ['a[1 + 2]x git push', unended],
    ]);
  });

  it('takes as an assignment every word env and sudo take as one (T8138)', () => {
    expectLaunches([
      ['env A+=1 git push', 'program git push env=A+=1'],
      ['env 1-a=x git push', 'program git push env=1-a=x'],
      ['env -- 1-a=x B=2 git push', 'program git push env=1-a=x,B=2'],
      ['sudo A+=1 git push', 'program git push env=A+=1'],
      ['sudo /opt/a=b/git push', 'program /opt/a=b/git push'],
      ['env "$X=1" git push', UNKNOWN_PROGRAM],
    ]);
  });

  it('reads env: folders, assignments and split strings', () => {
    expectLaunches([
      ['env -C /tmp -u X A=1 git push', 'program git push env=A=1 cd=/tmp'],
      ['env --chdir=/tmp git push', 'program git push cd=/tmp'],
      ["env -S 'git push origin main'", 'program git push origin main'],
      ["env --split-string='git push' -x", 'program git push -x'],
      ['env -S "$X"', 'opaque: env -S splits a command line only known when it runs'],
    ]);
  });

  it("splits env -S by env's own rules, then reads env's options on from the split words (T2016)", () => {
    expectLaunches([
      ["env -S $'git push\\r--no-verify'", 'program git push --no-verify'],
      ["env -S 'git\\_push\\_--no-verify'", 'program git push --no-verify'],
      ["env -S 'git status #; git push'", 'program git status'],
      ["env -S '-u X A=1 git push' -x", 'program git push -x env=A=1'],
      ["env -S '-C sub git push'", 'program git push cd=sub'],
      ["env -S 'git push ${R}'", 'program git push ~${R}'],
      ["env -S 'git push $R'", 'opaque: env -S expands only ${NAME}'],
      ["env -S 'git push \"origin'", 'opaque: env -S refuses a quote that never closes'],
    ]);
  });

  it('runs nothing under an inspecting option', () => {
    expectLaunches([
      ['command -v git', 'nothing'],
      ['command -pv git push', 'nothing'],
      ['command git push', 'program git push'],
      ['sudo -l', 'nothing'],
      ['sudo --list git push', 'nothing'],
    ]);
  });

  it('runs the command of jobs -x and nothing under jobs without it', () => {
    expectLaunches([
      ['jobs -x git push', 'program git push'],
      ['jobs -x -- git push', 'program git push'],
      ['jobs -x env -C /x git push', 'program git push cd=/x'],
      ['jobs', 'nothing'],
      ['jobs -l', 'nothing'],
      ['jobs -lp git push', 'nothing'],
      ['jobs -- git push', 'nothing'],
      ['jobs %1 git push', 'nothing'],
    ]);
    assert.equal(of('jobs $O git push'), UNKNOWN_PROGRAM);
    assert.equal(of('jobs -x $GIT push'), UNKNOWN_PROGRAM);
  });

  it('reads the options of sudo, timeout, nice, xargs, wsl, exec, nohup and time', () => {
    expectLaunches([
      ['sudo -u me -D /srv git push', 'program git push cd=/srv'],
      ['sudo --user=me HOME=/x git push', 'program git push env=HOME=/x'],
      ['timeout -s KILL 10 git push', 'program git push'],
      ['timeout --signal=KILL 10 git push', 'program git push'],
      ['nice -n5 git push', 'program git push'],
      ['xargs -n 1 git push', 'program git push stdin'],
      ['wsl --cd /x git push', 'program git push cd=/x'],
      ['exec -a name git push', 'program git push'],
      ['nohup -- git push', 'program git push'],
      ['time', 'nothing'],
    ]);
  });

  it('stops reading wrappers that nest too deep', () => {
    assert.equal(of(`${'nohup '.repeat(16)}git push`), 'opaque: wrappers nest too deep to read');
    assert.equal(of(`${'nohup '.repeat(15)}git push`), 'program git push');
  });

  it('marks a program only known when it runs', () => {
    assert.equal(of('$GIT push'), UNKNOWN_PROGRAM);
    assert.equal(of('& $git push', 'powershell'), UNKNOWN_PROGRAM);
  });

  it('keeps the command from a program word only known when it runs, so a guard can still read its arguments', () => {
    const launched = launch(parseShell('$T exec approve R1', 'bash').commands[0]?.words ?? [], 'bash');
    assert.ok(launched.kind === 'opaque' && launched.command !== undefined);
    assert.equal(launched.command.program.dynamic, true);
    assert.deepEqual(launched.command.args.map(show), ['exec', 'approve', 'R1']);
    const deep = launch(parseShell(`${'nohup '.repeat(16)}git push`, 'bash').commands[0]?.words ?? [], 'bash');
    assert.equal(deep.kind === 'opaque' ? deep.command : 'not opaque', undefined);
  });

  it('keeps the command of a teamrig call whose subcommand is only known when it runs, so the exec guard can refuse it', () => {
    for (const [line, dialect] of [
      ['teamrig "$G" approve R1', 'bash'],
      ['teamrig $G approve R1', 'powershell'],
    ] as const) {
      const launched = launch(parseShell(line, dialect).commands[0]?.words ?? [], dialect);
      assert.equal(summary(launched), 'opaque: the teamrig subcommand it runs is only known when it runs', line);
      assert.ok(launched.kind === 'opaque' && launched.command !== undefined, line);
      assert.equal(show(launched.command.program), 'teamrig', line);
      assert.deepEqual(launched.command.args.map(show), ['~$G', 'approve', 'R1'], line);
    }
  });

  it('says when a launcher brings the git config of another user or another system', () => {
    const rows: readonly (readonly [boolean, ShellDialect, readonly string[]])[] = [
      [true, 'bash', ['sudo git push', 'su bob -c "git push"', 'wsl git push', 'wsl --cd /srv -- git push', 'chroot /srv/root git push', 'nsenter -t 1 -a git push', 'env X=1 wsl git push']],
      [true, 'bash', ['setpriv --reuid 1000 git push', 'setpriv --ruid=1000 git push', 'setpriv --nnp --euid=1000 git push', 'setpriv --reui=1000 git push', 'setpriv --reset-env git push']],
      [true, 'bash', ['systemd-run git push', 'systemd-run --uid=1000 git push', 'systemd-run --user --uid 1000 git push', 'systemd-run --user -M web git push', 'systemd-run --user --capsule=x git push', 'systemd-run -H web git push']],
      [false, 'bash', ['git push', 'env X=1 git push', 'setpriv --nnp git push', 'setpriv --regid=1000 --clear-groups git push', 'systemd-run --user git push', 'systemd-run --user --wait -d git push']],
      [true, 'powershell', ['Start-Process git push -Credential $c', 'Start-Process -Cred $c git push', 'saps git push -Verb RunAs', 'start -verb runas git push', 'Start-Process git push -Verb:RunAs', 'Start-Process git push -Verb $v', 'wsl git push']],
      [false, 'powershell', ['Start-Process git push -Wait', 'Start-Process -Verb Open git push', 'Start-Process git push -Verb:Open', 'Start-Process git -ArgumentList push -NoNewWindow', 'Start-Process git push -WorkingDirectory credential']],
      [true, 'cmd', ['wsl git push', 'start wsl git push']],
      [false, 'cmd', ['start git push']],
    ];
    for (const [expected, dialect, lines] of rows) {
      for (const line of lines) {
        const launched = launch(parseShell(line, dialect).commands[0]?.words ?? [], dialect);
        assert.ok(launched.kind === 'program' || launched.kind === 'script', line);
        assert.equal(launched.otherConfig, expected, line);
      }
    }
  });

  it('keeps a teamrig runner opaque when a word before its first literal -- is only known when it runs (T5346)', () => {
    const unknownStart = 'opaque: where the command teamrig runs starts is only known when it runs';
    const rows = [
      ['teamrig queue --what x $D git push origin main', 'bash'],
      ['teamrig test --what x "$D" git push origin main', 'bash'],
      ['teamrig heavy $OPTS -- git push origin feature', 'bash'],
      ['teamrig queue --what $W -- git push origin feature', 'bash'],
      ['teamrig queue --what x @a git push origin main', 'powershell'],
      ['teamrig test $D git push origin main', 'powershell'],
    ] as const;
    for (const [line, dialect] of rows) {
      const launched = launch(parseShell(line, dialect).commands[0]?.words ?? [], dialect);
      assert.equal(summary(launched), unknownStart, line);
      assert.ok(launched.kind === 'opaque' && launched.command !== undefined, line);
      assert.equal(show(launched.command.program), 'teamrig', line);
    }
  });

  it('still reads a teamrig runner whose run-time words come only after its first literal --, and any other subcommand', () => {
    expectLaunches([
      ['teamrig queue --what x -- git push origin $B', 'program git push origin ~$B'],
      ['teamrig queue --what x -- git push origin main', 'program git push origin main'],
      ['teamrig add --title $T git push origin main', 'program teamrig add --title ~$T git push origin main'],
    ]);
  });
});

describe('launch: the kit launcher’s own words before teamrig’s', () => {
  it('knows the flags the kit launcher takes off, and takes off the words it does', () => {
    assert.deepEqual([...LAUNCHER_FLAGS], [ENTRY_FLAG, EVENT_FLAG]);
    for (const words of [
      [],
      ['list'],
      [ENTRY_FLAG],
      [ENTRY_FLAG, 'main'],
      [ENTRY_FLAG, 'main', 'queue', '--', 'ls'],
      [EVENT_FLAG, 'Stop', ENTRY_FLAG, 'main', 'list'],
      [ENTRY_FLAG, EVENT_FLAG, 'list'],
      [ENTRY_FLAG, 'main', EVENT_FLAG],
      ['list', ENTRY_FLAG, 'main'],
    ]) {
      assert.deepEqual(cliWords(words.map(staticWord)).map(show), readWords(words).rest, words.join(' '));
    }
  });

  it('reads the subcommand after them in every shell', () => {
    for (const dialect of ['bash', 'powershell', 'cmd'] as const) {
      expectLaunches(
        [
          ['teamrig --launcher-entry main list --mine', 'program teamrig list --mine'],
          ['teamrig --launcher-event Stop queue --what x -- git push origin main', 'program git push origin main'],
          ['teamrig.cmd --launcher-entry main --launcher-event Stop test -- git push origin main', 'program git push origin main'],
          ['C:/kit/bin/teamrig --launcher-entry main pipeline freeze --while -- git push origin main', 'program git push origin main'],
          ['teamrig --launcher-entry', 'program teamrig --launcher-entry'],
          ['teamrig list --launcher-entry main', 'program teamrig list --launcher-entry main'],
        ],
        dialect,
      );
    }
  });

  it('reads a PowerShell script named teamrig as teamrig', () => {
    expectLaunches(
      [
        ['teamrig.ps1 list --mine', 'program teamrig.ps1 list --mine'],
        ['& "C:/kit/bin/teamrig.ps1" queue --what x -- git push origin main', 'program git push origin main'],
        ['Teamrig.ps1 --launcher-entry main test -- git push origin main', 'program git push origin main'],
        ['teamrig.ps1 $G approve R1', 'opaque: the teamrig subcommand it runs is only known when it runs'],
        ['./other.ps1 queue --what x -- git push origin main', 'program ./other.ps1 queue --what x -- git push origin main'],
      ],
      'powershell',
    );
  });

  it('starts a runner’s own words at its subcommand', () => {
    const launched = launch(parseShell('teamrig --launcher-entry main queue --what x -- git push', 'bash').commands[0]?.words ?? [], 'bash');
    assert.ok(launched.kind === 'program');
    assert.equal(launched.runner, true);
    assert.deepEqual(launched.runnerArgs?.map(show), ['queue', '--what', 'x']);
  });

  it('keeps the call opaque when a value of theirs is only known when it runs, as it may hold the subcommand', () => {
    for (const [line, dialect] of [
      ['teamrig --launcher-entry $X queue -- git push origin main', 'bash'],
      ['teamrig --launcher-entry main --launcher-event "$X" approve R1', 'bash'],
      ['teamrig --launcher-entry $X approve R1', 'powershell'],
    ] as const) {
      const launched = launch(parseShell(line, dialect).commands[0]?.words ?? [], dialect);
      assert.equal(summary(launched), 'opaque: the teamrig subcommand it runs is only known when it runs', line);
      assert.ok(launched.kind === 'opaque' && launched.command !== undefined, line);
      assert.equal(show(launched.command.program), 'teamrig', line);
      assert.equal(launched.command.args[0]?.text, '$X', line);
    }
  });
});

describe('launch: keywords', () => {
  it('skips bash keywords and reads data lines as nothing', () => {
    expectLaunches([
      ['if git push', 'program git push'],
      ['! git push', 'program git push'],
      ['coproc git push', 'program git push'],
      ['for x in git push', 'nothing'],
      ['function deploy', 'nothing'],
    ]);
  });

  it('skips PowerShell keywords in any case', () => {
    expectLaunches(
      [
        ['If git push', 'program git push'],
        ['foreach git push', 'nothing'],
        ['Function Deploy', 'nothing'],
      ],
      'powershell',
    );
  });

  it("reads cmd's if forms, else and data lines", () => {
    expectLaunches(
      [
        ['if exist x git push', 'program git push'],
        ['if /i not a==b git push', 'program git push'],
        ['if a== b git push', 'program git push'],
        ['if a ==b git push', 'program git push'],
        ['if %x% EQU 1 git push', 'program git push'],
        ['if foo git push', 'nothing'],
        ['else git push', 'program git push'],
        ['rem git push', 'nothing'],
        ['set X=1', 'nothing'],
      ],
      'cmd',
    );
  });
});

describe('launch: PowerShell expressions and launchers', () => {
  /** What each command of `line` launches, for a line whose program sits inside a block. */
  const launchesOf = (line: string): string[] => parseShell(line, 'powershell').commands.map((command) => summary(launch(command.words, 'powershell')));

  /** For a line whose head or argument holds a group: the group's commands are listed first, the line's own comes last. */
  const expectLastLaunches = (rows: readonly (readonly [string, string])[]): void => {
    for (const [line, expected] of rows) {
      assert.equal(launchesOf(line).at(-1), expected, line);
    }
  };

  it('runs the right side of an assignment and skips casts', () => {
    expectLaunches(
      [
        ['$x = git push', 'program git push'],
        ['$x=git push', 'program git push'],
        ['[void]$x', 'nothing'],
        ['$x + 1', 'nothing'],
        ['& git push', 'program git push'],
        ['. git push', 'program git push'],
      ],
      'powershell',
    );
  });

  it('reads any assignment target, and no other word, as an assignment', () => {
    expectLaunches(
      [
        ['$h.a = git push', 'program git push'],
        ['$h.a=git push', 'program git push'],
        ['$w[0] = git push', 'program git push'],
        ['$w[0]=git push', 'program git push'],
        ['$w[$a[0]]=git push', 'program git push'],
        ['$w[$i=0]=git push', 'program git push'],
        ['${a=b} = git push', 'program git push'],
        ['$p,$q = git push', 'program git push'],
        ['$p,$q=git push', 'program git push'],
        ['$x ??= git push', 'program git push'],
        ['$a = $b = git push', 'program git push'],
        ['[int]$h.a = git push', 'program git push'],
        ['$x -eq 1', 'nothing'],
        ['$p,$q', 'nothing'],
        ['$p,b=git', 'nothing'],
        ['git commit -m x = y', 'program git commit -m x = y'],
        ["'x'.y = git push", 'program git push'],
        ['"x".y = git push', 'program git push'],
        ['[Console]::Title = git push', 'program git push'],
        ['[int]::y = git push', 'program git push'],
        ['$env:X = git push', 'program git push'],
        ['[int]$x = git push', 'program git push'],
        ['$x = & git push', 'program git push'],
        ['$x = . git push', 'program git push'],
      ],
      'powershell',
    );
    expectLastLaunches([
      ['(1).y = git push', 'program git push'],
      ['$(1).y = git push', 'program git push'],
      ['@(1).y = git push', 'program git push'],
      ['(1)[0] = git push', 'program git push'],
      ['@{a=1}.a = git push', 'program git push'],
      ['{x}.y = git push', 'program git push'],
    ]);
  });

  it('keeps a word only a quote or a path makes a program a program, whatever follows', () => {
    expectLaunches(
      [
        // 5.1 refuses this line when it parses it, so nothing runs: the guard reading a program is the stricter side.
        ["'$x' = git push", 'program $x = git push'],
        ['.\\x.ps1 = git push', 'program .\\x.ps1 = git push'],
      ],
      'powershell',
    );
    expectLastLaunches([['.\\x.ps1 (git push)', 'program .\\x.ps1 ~(git push)']]);
  });

  it('calls an expression head nothing unless `&` makes it a program', () => {
    expectLaunches(
      [
        ['[int]::y', 'nothing'],
        ['"x".y', 'nothing'],
      ],
      'powershell',
    );
    expectLastLaunches([['(1).y', 'nothing']]);
    assert.equal(of('& "x".y', 'powershell'), UNKNOWN_PROGRAM);
  });

  it('lists the commands of a block called at once with no opaque ask, and leaves a called value opaque', () => {
    assert.ok(launchesOf('& { git push }').includes('program git push'));
    assert.ok(!launchesOf('& { git push }').some((launched) => launched.startsWith('opaque')));
    assert.ok(launchesOf('. { git push }').includes('program git push'));
    assert.ok(launchesOf('& (Get-Command git) push').includes(UNKNOWN_PROGRAM));
  });

  it('lists a block handed to a command, or to the shell it starts', () => {
    for (const line of ['Invoke-Command { git push }', '% { git push }', 'ForEach-Object { git push }', 'Invoke-Command -ScriptBlock { git push }', 'powershell -Command { git push }']) {
      assert.ok(launchesOf(line).includes('program git push'), line);
    }
  });

  it('reads Invoke-Expression and Start-Process', () => {
    expectLaunches(
      [
        ["iex 'git push'", 'script(powershell, same) git push'],
        ["Invoke-Expression -Command 'git push'", 'script(powershell, same) git push'],
        ['iex', STDIN],
        ['Invoke-Expression -Verbose', STDIN],
        ["Start-Process -FilePath git -WorkingDirectory C:\\x -ArgumentList 'push origin main' -Wait", 'program git push origin main cd=C:\\x'],
        ['saps -NoNewWindow git push', 'program git push'],
        ['Start-Process -Verb RunAs git', 'program git'],
        ['start git push', 'program git push'],
        ['Start-Process', 'nothing'],
      ],
      'powershell',
    );
  });

  it('reads [Diagnostics.Process]::Start as the program it starts, the call on the line and not the list inside it (T2018)', () => {
    /** What the line's own command launches: the one outside every group, which the parser hands last. */
    const outer = (line: string): string => summary(launch(parseShell(line, 'powershell').commands.find((command) => command.nesting === 0)?.words ?? [], 'powershell'));
    const lines: readonly (readonly [string, string])[] = [
      ['[Diagnostics.Process]::Start("git", "push --force origin main")', 'program git push --force origin main'],
      ["[System.Diagnostics.Process]::Start('git', @('push'))", 'program git push'],
      ["[System.Diagnostics.Process]::Start('git', @('push', '-f'))", 'program git ~push -f'],
      ["[Diagnostics.Process]::Start('\"git\"', 'push origin main')", 'opaque: the program it runs is only known when it runs'],
      ["[Diagnostics.Process]::Start('git.exe.', 'push origin main')", 'opaque: the program it runs is only known when it runs'],
      ['$p = [diagnostics.process]::Start("cmd", "/c type .env")', 'script(cmd) type .env'],
      ['[Diagnostics.Process]::Start($psi)', 'opaque: the program it runs is only known when it runs'],
      ['[Diagnostics.Process]::Start("git", "push $remote main")', 'program git ~"push $remote main"'],
      ['[Math]::Max(1, 2)', 'nothing'],
    ];
    assert.deepEqual(lines.map(([line]) => outer(line)), lines.map(([, launched]) => launched));
  });
});

describe('launch: shells handed a command line', () => {
  it('reads POSIX shells', () => {
    expectLaunches([
      ["bash -c 'git push'", 'script(bash) git push'],
      ["bash -lc 'git push'", 'script(bash) git push'],
      ["bash -o pipefail -c 'git push'", 'script(bash) git push'],
      ["bash --norc -c 'git push'", 'script(bash) git push'],
      ['bash -c', 'nothing'],
      ['bash script.sh', 'file(bash) script.sh'],
      ['env -C sub bash script.sh', 'file(bash) script.sh cd=sub'],
      ['bash -- script.sh', 'file(bash) script.sh'],
      ['bash', STDIN],
      ['bash -s', STDIN],
    ]);
  });

  it('reads pwsh and powershell options, abbreviations and encoded commands', () => {
    const encoded = Buffer.from('git push origin main', 'utf16le').toString('base64');
    expectLaunches([
      ['pwsh -NoProfile -Command git push', 'script(powershell) git push'],
      ["pwsh --command 'git push'", 'script(powershell) git push'],
      ["pwsh /c 'git push'", 'script(powershell) git push'],
      ["pwsh -cwa 'git push'", 'script(powershell) git push'],
      ["pwsh -ExecutionPolicy Bypass -c 'git push'", 'script(powershell) git push'],
      ["pwsh -wd /x -c 'git push'", 'script(powershell) git push cd=/x'],
      ['powershell git push', 'script(powershell) git push'],
      [`pwsh -EncodedCommand ${encoded}`, 'script(powershell) git push origin main'],
      ['pwsh -enc $x', 'opaque!: an encoded PowerShell command cannot be read'],
      ["pwsh -e 'not base64!'", 'opaque!: an encoded PowerShell command cannot be read'],
      ['pwsh -ec', 'nothing'],
      ['pwsh -Command', 'nothing'],
      ['pwsh -File x.ps1', 'file(powershell) x.ps1'],
      ['pwsh -File', 'nothing'],
      ['pwsh script.ps1', 'file(powershell) script.ps1'],
      ['pwsh -c -', STDIN],
      ['pwsh -File -', STDIN],
      ['pwsh -', STDIN],
      ['pwsh -NoProfile', STDIN],
    ]);
  });

  it('reads cmd /c and /k, quoting words with spaces', () => {
    expectLaunches([
      ['cmd /c git push', 'script(cmd) git push'],
      ['cmd //c git push', 'script(cmd) git push'],
      ['cmd /cgit push', 'script(cmd) git push'],
      ['cmd /k git push', 'script(cmd) git push'],
      ['cmd /q /c git commit -m "a b"', 'script(cmd) git commit -m "a b"'],
      // The caller quotes only a blank, so cmd reads the caret as its escape: the line runs `rmdir xy`.
      ['cmd /c rmdir x^y', 'script(cmd) rmdir x^y'],
      ["cmd /c git commit -m ''", 'script(cmd) git commit -m ""'],
      ['cmd /c', 'nothing'],
      ['cmd', STDIN],
      ['cmd x', STDIN],
    ]);
  });

  it('reads eval in bash only', () => {
    expectLaunches([
      ['eval git push', 'script(bash, same) git push'],
      ['eval', 'nothing'],
    ]);
    assert.equal(of('eval x', 'powershell'), 'program eval x');
  });

  it("reads cmd's start: the title, the folder and its options", () => {
    expectLaunches(
      [
        ['start "" git push', 'program git push'],
        ['start "my title" /d C:\\x git push', 'program git push cd=C:\\x'],
        ['start /dC:\\x git push', 'program git push cd=C:\\x'],
        ['start /b /node 1 git push', 'program git push'],
        ['start git push', 'program git push'],
      ],
      'cmd',
    );
    assert.equal(of('start git push'), 'program git push');
  });
});
