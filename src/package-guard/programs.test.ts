import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { DASH_QUOTES, NOTHING_QUOTES } from '../testing/ansi-c-quotes.ts';
import { programsOf, runsCutBefore, runsOf, type BareCommand, type LineRuns, type ProgramRun } from './programs.ts';

const APP = resolve('/', 'work', 'app');
const HOME = resolve('/', 'u');

/**
 * Each program the line's own shells start, as `name args @ dir`, with `?` for a folder only known when it runs. What a
 * package runner starts (`eslint` in `npx eslint`) is left out here; `packaged` lists it.
 */
function runs(command: string, dialect: ShellDialect = 'bash'): string[] {
  return programsOf(command, { cwd: APP, home: HOME, dialect }).filter((run) => run.packageRunner === undefined).map(
    (run) => `${[run.name, ...run.args.map((arg) => arg.text)].join(' ')} @ ${run.dir ?? '?'}`,
  );
}

describe('programsOf', () => {
  it('names each program a line starts, with its arguments and folder', () => {
    assert.deepEqual(runs('npx eslint . && git status'), [`npx eslint . @ ${APP}`, `git status @ ${APP}`]);
    assert.deepEqual(runs('C:/nodejs/npx.cmd tsc'), [`npx tsc @ ${APP}`]);
  });

  it('follows cd, keeps a subshell cd inside its subshell, and loses a folder only known when it runs', () => {
    assert.deepEqual(runs('cd sub && npx tsc'), [`npx tsc @ ${join(APP, 'sub')}`]);
    assert.deepEqual(runs('(cd sub; npx a); npx b'), [`npx a @ ${join(APP, 'sub')}`, `npx b @ ${APP}`]);
    assert.deepEqual(runs('cd "$D" && npx a'), ['npx a @ ?']);
  });

  it('reads through launchers and nested shells, a launcher folder included', () => {
    assert.deepEqual(runs('bash -c "pnpm dlx cowsay"'), [`pnpm dlx cowsay @ ${APP}`]);
    assert.deepEqual(runs('env -C sub npx x'), [`npx x @ ${join(APP, 'sub')}`]);
    assert.deepEqual(runs("env -C sub bash -c 'npx x'"), [`npx x @ ${join(APP, 'sub')}`]);
    assert.deepEqual(runs('eval "cd sub"; npx x'), [`npx x @ ${join(APP, 'sub')}`]);
  });

  it("reads a program, a launcher or its option behind a $'...' string whose value is nothing", () => {
    const sub = join(APP, 'sub');
    for (const quote of NOTHING_QUOTES) {
      assert.deepEqual(runs(`${quote}npx cowsay`), [`npx cowsay @ ${APP}`], quote);
      assert.deepEqual(runs(`npx ${quote}cowsay`), [`npx cowsay @ ${APP}`], quote);
      assert.deepEqual(runs(`env ${quote}-C sub npx x`), [`npx x @ ${sub}`], quote);
      assert.deepEqual(runs(`${quote}env -C sub npx x`), [`npx x @ ${sub}`], quote);
      assert.deepEqual(runs(`bash ${quote}-c 'npx x'`), [`npx x @ ${APP}`], quote);
      assert.deepEqual(runs(`${quote}bash -c 'npx x'`), [`npx x @ ${APP}`], quote);
      assert.deepEqual(runs(`${quote}eval 'npx x'`), [`npx x @ ${APP}`], quote);
      assert.deepEqual(runs(`${quote}cd sub && npx a`), [`npx a @ ${sub}`], quote);
    }
  });

  it('reads a launcher option whose dash only bash spells out', () => {
    for (const dash of DASH_QUOTES) {
      assert.deepEqual(runs(`sh ${dash}c 'npx x'`), [`npx x @ ${APP}`], dash);
      assert.deepEqual(runs(`env ${dash}C sub npx x`), [`npx x @ ${join(APP, 'sub')}`], dash);
    }
  });

  it('reads a script a plain cat pipes into a shell', () => {
    assert.deepEqual(
      runs('cat <<EOF | bash\nnpx x\nEOF').filter((run) => run.startsWith('npx')),
      [`npx x @ ${APP}`],
    );
  });

  it('reads PowerShell and its Set-Location', () => {
    assert.deepEqual(runs('Set-Location sub; npx.cmd eslint', 'powershell'), [`npx eslint @ ${join(APP, 'sub')}`]);
  });

  it('marks a program that reads a pipe, and keeps its redirections', () => {
    const piped = (command: string, dialect: ShellDialect = 'bash'): string[] =>
      programsOf(command, { cwd: undefined, home: HOME, dialect }).map((run) => `${run.name}${run.piped ? ' piped' : ''}`);
    assert.deepEqual(piped('git log | grep x && grep -rn y src'), ['git', 'grep piped', 'grep']);
    assert.deepEqual(piped('(git log) | grep x || grep y'), ['git', 'grep piped', 'grep']);
    assert.deepEqual(piped('a $(b | c) | d'), ['b', 'c piped', 'a', 'd piped']);
    assert.deepEqual(piped('Get-Content x | Select-String y', 'powershell'), ['get-content', 'select-string piped']);
    const [cat] = programsOf('cat <<EOF > out.txt\nhi\nEOF', { cwd: APP, home: HOME, dialect: 'bash' });
    assert.deepEqual(
      cat?.redirections.map((redirection) => `${redirection.operator} ${redirection.target?.text ?? ''}`),
      ['<< EOF', '> out.txt'],
    );
  });

  it('marks what a teamrig runner starts, at any depth, and nothing after it on the line', () => {
    const marked = (command: string): string[] =>
      programsOf(command, { cwd: APP, home: HOME, dialect: 'bash' }).map((run) => `${run.name}${run.runner ? ' runner' : ''}`);
    assert.deepEqual(marked('npm test'), ['npm']);
    assert.deepEqual(marked('teamrig queue --what x -- npm test && npm run build'), ['npm runner', 'npm']);
    assert.deepEqual(marked('teamrig queue --what x -- "tsc && bash -c \'node --test\'"'), ['tsc runner', 'node runner']);
    assert.deepEqual(marked('teamrig test -- teamrig queue --what x -- npx jest'), ['npx runner', 'jest runner']);
    assert.deepEqual(marked('teamrig start --session a; teamrig queue --what x'), ['teamrig', 'teamrig']);
    // freeze --while runs its command in its own process, outside the queue and its host lock.
    assert.deepEqual(marked('teamrig pipeline freeze --while --reason x -- npm test'), ['npm']);
    assert.deepEqual(marked('teamrig queue --what x -- teamrig pipeline freeze --while --reason x -- npm test'), ['npm runner']);
  });

  it("keeps the innermost teamrig runner's own words up to its -- on what it starts", () => {
    const words = (command: string): string[] =>
      programsOf(command, { cwd: APP, home: HOME, dialect: 'bash' }).map((run) => `${run.name}: ${run.runnerArgs?.map((arg) => arg.text).join(' ') ?? '-'}`);
    assert.deepEqual(words('teamrig queue --what check --task T1 -- npm run check && npm test'), ['npm: queue --what check --task T1', 'npm: -']);
    assert.deepEqual(words('teamrig queue --what x -- "tsc && bash -c \'node --test\'"'), ['tsc: queue --what x', 'node: queue --what x']);
    assert.deepEqual(words('teamrig test -- teamrig queue --what x -- npx jest').slice(0, 1), ['npx: queue --what x']);
    assert.deepEqual(words('teamrig queue --what x'), ['teamrig: -']);
  });

  it('runs the command teamrig queue and teamrig test start after their --', () => {
    assert.deepEqual(runs('teamrig queue --session a --what "x y" -- npx tsc -p .'), [`npx tsc -p . @ ${APP}`]);
    assert.deepEqual(runs('teamrig test -- teamrig queue --what x -- npx jest'), [`npx jest @ ${APP}`]);
    assert.deepEqual(runs('teamrig queue --what x -- "npx eslint ."'), [`npx eslint . @ ${APP}`]);
    assert.deepEqual(runs('teamrig add --description "teamrig queue -- npx x"'), [`teamrig add --description teamrig queue -- npx x @ ${APP}`]);
    assert.deepEqual(runs('teamrig queue --what x --'), []);
    assert.deepEqual(runs('teamrig $SUB -- npx x'), []);
  });

  it('still runs the command teamrig heavy, the old name of queue, starts after its --', () => {
    assert.deepEqual(runs('teamrig heavy --what x -- npx tsc -p .'), [`npx tsc -p . @ ${APP}`]);
  });

  it('names a program under the home folder that $HOME or a leading ~ in a value names', () => {
    assert.deepEqual(runs('N=~/bin/npx; $N eslint'), [`npx eslint @ ${APP}`]);
    assert.deepEqual(runs('$HOME/bin/npx eslint'), [`npx eslint @ ${APP}`]);
  });

  it('reads what a package runner or a version manager starts, naming the outermost one, in its folder and scope (T3069)', () => {
    // A runner's shell line is read in each shell that may run it, so each distinct run is listed once.
    const packaged = (command: string, dialect: ShellDialect = 'bash'): string[] => [
      ...new Set(
        programsOf(command, { cwd: APP, home: HOME, dialect })
          .filter((run) => run.packageRunner !== undefined)
          .map((run) => `${[run.name, ...run.args.map((arg) => arg.text)].join(' ')} < ${run.packageRunner?.text ?? ''}${run.runner ? ' runner' : ''} @ ${run.dir ?? '?'}`),
      ),
    ];
    const sub = join(APP, 'sub');
    assert.deepEqual(packaged('npx bash -c "teamrig exec approve R1"'), [`teamrig exec approve R1 < npx @ ${APP}`]);
    assert.deepEqual(packaged('npx -c "teamrig exec approve R1 && git status"'), [`teamrig exec approve R1 < npx @ ${APP}`, `git status < npx @ ${APP}`]);
    assert.deepEqual(packaged('C:/nodejs/npx.cmd -c "teamrig status"'), [`teamrig status < C:/nodejs/npx.cmd @ ${APP}`]);
    assert.deepEqual(packaged('corepack pnpm exec teamrig status'), [`pnpm exec teamrig status < corepack @ ${APP}`, `teamrig status < corepack @ ${APP}`]);
    assert.deepEqual(packaged('cd sub && env -C .. npx -c "cd sub && teamrig status"'), [`teamrig status < npx @ ${sub}`]);
    assert.deepEqual(packaged('teamrig queue --what x -- npx jest'), [`jest < npx runner @ ${APP}`]);
    assert.deepEqual(packaged('npx.cmd teamrig status', 'powershell'), [`teamrig status < npx.cmd @ ${APP}`]);
    assert.deepEqual(packaged('npm test && npm run build && yarn build'), []);
  });

  it("reads a package runner's shell line in bash, cmd and PowerShell, and keeps a shell the line names but no guard reads", () => {
    const named = (command: string): string[] =>
      programsOf(command, { cwd: APP, home: HOME, dialect: 'bash' })
        .filter((run) => run.packageRunner !== undefined && run.name === 'teamrig')
        .map((run) => run.args.map((arg) => arg.text).join(' '));
    assert.ok(named(`npx --script-shell=bash -c "teamrig e''xec approve R1"`).includes('exec approve R1'));
    assert.ok(named(`npm_config_script_shell=bash npx -c "teamrig e''xec approve R1"`).includes('exec approve R1'));
    assert.ok(named('npx -c "teamrig e^xec approve R1"').includes('exec approve R1'));
    const foreign = (command: string): string[] =>
      runsOf(command, { cwd: APP, home: HOME, dialect: 'bash' }).foreignShells.map((shell) => (shell.dynamic ? `~${shell.text}` : shell.text));
    assert.deepEqual(foreign('npx --script-shell=node -c "x"'), ['node']);
    assert.deepEqual(foreign('ComSpec=C:/tools/run.exe npx -c "x"'), ['C:/tools/run.exe']);
    assert.deepEqual(foreign('npx --script-shell "$S" -c "x"'), ['~$S']);
    assert.deepEqual(foreign('npx --script-shell=bash -c "x" && ComSpec=cmd.exe npx -c "y" && npx --script-shell=node eslint'), []);
  });

  it('keeps a word a package runner starts that is only known when it runs as an opaque run (T3069)', () => {
    const opaque = runsOf('npx "$P" exec approve R1', { cwd: APP, home: HOME, dialect: 'bash' }).opaque;
    assert.deepEqual(opaque.map((run) => [run.program.text, ...run.args.map((arg) => arg.text)].join(' ')), ['$P exec approve R1']);
  });

  it('names no program only known when the line runs, and stops at a script nested too deep', () => {
    assert.deepEqual(runs('$RUNNER eslint'), []);
    const nested = Array.from({ length: 10 }).reduce<string>((line) => `bash -c ${JSON.stringify(line)}`, 'npx deep');
    assert.deepEqual(runs(nested), []);
  });
});

describe('runsOf', () => {
  const context = (dialect: ShellDialect) => ({ cwd: APP, home: HOME, dialect });

  it('keeps each command that starts no program: a bare env, a PowerShell expression', () => {
    const bare = (command: string, dialect: ShellDialect = 'bash'): string[] =>
      runsOf(command, context(dialect)).bare.map((run) => `${run.dialect}: ${run.words.map((word) => word.text).join(' ')}`);
    assert.deepEqual(bare('env -i && env X=1 node a.js'), ['bash: env -i']);
    assert.deepEqual(bare('$env:HOME; Get-Date', 'powershell'), ['powershell: $env:HOME']);
    assert.deepEqual(bare('bash -c "env"'), ['bash: env']);
    assert.deepEqual(bare('cd sub && git status'), []);
  });

  it('starts a shell handed a script file at the shell, past the wrappers before it (T1302)', () => {
    const bare = (command: string, dialect: ShellDialect = 'bash'): string[] =>
      runsOf(command, context(dialect)).bare.map((run) => run.words.map((word) => word.text).join(' '));
    assert.deepEqual(bare('env -u FOO sh run'), ['sh run']);
    assert.deepEqual(bare('nohup env -C dir bash -x run a'), ['bash -x run a']);
    assert.deepEqual(bare('env -u FOO pwsh -File a.ps1'), ['pwsh -File a.ps1']);
    assert.deepEqual(bare('env -u FOO pwsh a.ps1'), ['pwsh a.ps1']);
    assert.deepEqual(bare('env -u FOO'), ['env -u FOO']);
  });

  it('keeps each program word as the line writes it, after its literal variables', () => {
    const words = (command: string): string[] => runsOf(command, context('bash')).programs.map((run) => `${run.name}: ${run.program.text}`);
    assert.deepEqual(words('C:/nodejs/npx.cmd tsc && teamrig list'), ['npx: C:/nodejs/npx.cmd', 'tsc: tsc', 'teamrig: teamrig']);
    assert.deepEqual(words('T=/opt/kit/bin/teamrig; $T exec status R1'), ['teamrig: /opt/kit/bin/teamrig']);
  });

  it('keeps each command whose program is only known when it runs, with its arguments and dialect, and no other', () => {
    const opaque = (command: string, dialect: ShellDialect = 'bash'): string[] =>
      runsOf(command, context(dialect)).opaque.map((run) => `${run.dialect}: ${[run.program.text, ...run.args.map((arg) => arg.text)].join(' ')}`);
    assert.deepEqual(opaque('$T exec approve R1 && git status'), ['bash: $T exec approve R1']);
    assert.deepEqual(opaque('bash -c "$RUNNER eslint ."'), ['bash: $RUNNER eslint .']);
    assert.deepEqual(opaque('teamrig "$G" approve R1'), ['bash: teamrig $G approve R1']);
    assert.deepEqual(opaque('teamrig $G approve R1', 'powershell'), ['powershell: teamrig $G approve R1']);
    assert.deepEqual(opaque('T=/opt/kit/bin/teamrig; $T exec status R1'), []);
    assert.deepEqual(opaque('teamrig exec status R1'), []);
    // A function body defined in a literal loop takes the loop value only while no read or eval may change it (T3148).
    const npx = (command: string): string[] => runs(command).filter((run) => run.startsWith('npx'));
    assert.deepEqual(npx('for p in cowsay; do f() { npx $p; }; f; done'), [`npx cowsay @ ${APP}`]);
    assert.deepEqual(npx('for p in cowsay; do f() { npx $p; }; done; read -r p <<< x; f'), [`npx $p @ ${APP}`]);
  });

  it('marks a command it cannot name that gets more words from stdin, and leaves the mark off any other', () => {
    const marks = (command: string): (true | undefined)[] => runsOf(command, context('bash')).opaque.map((run) => run.stdinArgs);
    for (const line of [
      'echo a | xargs $T b',
      'echo a | xargs teamrig $C',
      'echo a | xargs teamrig queue --what "$X" -- npm test',
      'echo a | xargs env A=1 $T b',
    ]) {
      assert.deepEqual(marks(line), [true], line);
    }
    for (const line of ['$T b', 'teamrig $C', 'teamrig queue --what "$X" -- npm test', 'echo a | xargs ls; $T b']) {
      assert.deepEqual(marks(line), [undefined], line);
    }
  });

  it('reads the script of an xargs -I shell, each replace string as a word only known when it runs', () => {
    const read = (command: string): string[] => {
      const { programs, opaque } = runsOf(command, context('bash'));
      return [...programs, ...opaque].map((run) => [run.program, ...run.args].map((word) => (word.dynamic ? `<${word.text}>` : word.text)).join(' '));
    };
    assert.deepEqual(read("xargs -I{} sh -c 'npm install {}; git status'"), ['npm install <${1}>', 'git status']);
    assert.deepEqual(read("xargs -I % bash -c 'npm install a% now'"), ['npm install <a${1}> now']);
    assert.deepEqual(read("xargs -i sh -c '{} install left-pad'"), ['<${1}> install left-pad']);
    assert.deepEqual(programsOf("xargs -I{} sh -c 'cd {} && npm test'", context('bash')).map((run) => run.dir), [undefined]);
    // A script that is all placeholder shows no command of its own.
    assert.deepEqual(read('xargs -I{} sh -c {}'), []);
    // What the pipe puts in may hold commands too, so the shell still counts as fed.
    assert.deepEqual(runsOf("cat f | xargs -I{} sh -c 'npm install {}'", context('bash')).fedShells, ['bash']);
  });

  it('keeps each shell whose commands come down a pipe it cannot read, also one a nested script inherits the pipe for', () => {
    const fed = (command: string, dialect: ShellDialect = 'bash'): readonly ShellDialect[] => runsOf(command, context(dialect)).fedShells;
    for (const line of [
      'echo x | bash',
      'printf x | sh -s',
      'a | b | bash',
      'cat f | env -i bash',
      'git log && echo x | timeout 5 bash',
      'echo x | (bash)',
      'echo x | { bash; }',
      "bash -c 'echo x | sh'",
      'echo x | bash -c bash',
      "echo x | bash -c 'a; sh'",
      'bash -c sh <<EOF\nx\nEOF',
      'echo a | xargs bash',
    ]) {
      assert.deepEqual(fed(line), ['bash'], line);
    }
    for (const line of ["'x' | pwsh -", "'x' | pwsh -Command -", "'x' | powershell -NoProfile", "'x' | iex", '$c | Invoke-Expression', "'x' | cmd"]) {
      assert.deepEqual(fed(line, 'powershell'), ['powershell'], line);
    }
  });

  it('keeps no shell that no pipe feeds, that reads a file, or whose commands it reads', () => {
    for (const line of [
      'bash',
      'bash --version',
      'sh -s',
      'a; bash',
      'a && bash',
      'a || bash',
      'bash < x.sh',
      'echo x | bash script.sh',
      'echo x | bash -c "cat"',
      'bash <<EOF\nx\nEOF',
      'cat <<EOF | bash\nx\nEOF',
      'a | b',
    ]) {
      assert.deepEqual(runsOf(line, context('bash')).fedShells, [], line);
    }
    for (const line of ['iex', 'pwsh --version', 'cmd', "'x' | pwsh -File a.ps1"]) {
      assert.deepEqual(runsOf(line, context('powershell')).fedShells, [], line);
    }
  });

  it('gives each program the dialect of the script that starts it', () => {
    const dialects = runsOf('cat a; pwsh -Command "Get-Content b"', context('bash')).programs.map((run) => `${run.name} ${run.dialect}`);
    assert.deepEqual(dialects, ['cat bash', 'get-content powershell']);
  });

  it('names the program a command pipes its output into, unknown when the line cannot tell', () => {
    const into = (command: string): string[] =>
      runsOf(command, context('bash')).programs.map((run) => `${run.name}${run.pipe === undefined ? '' : ` | ${run.pipe.into?.name ?? '?'}`}`);
    assert.deepEqual(into('echo "$T" | docker login --password-stdin'), ['echo | docker', 'docker']);
    assert.deepEqual(into('a | $X; b | c | d'), ['a | ?', 'b | c', 'c | d', 'd']);
    assert.deepEqual(into('a $(b | c) | d'), ['b | c', 'c', 'a | d', 'd']);
    assert.deepEqual(into('a | bash -c "b"'), ['a | ?', 'b']);
    const [bare] = runsOf('$env:T | docker login --password-stdin > out.txt', context('powershell')).bare;
    assert.equal(bare?.pipe?.into?.name, 'docker');
    assert.deepEqual(runsOf('$env:T > out.txt', context('powershell')).bare[0]?.redirections.map((redirection) => redirection.operator), ['>']);
  });

  it('sends the output of a launched script on through the pipe of the command that launches it', () => {
    const into = (command: string): string[] =>
      runsOf(command, context('bash')).programs.map((run) => `${run.name}${run.pipe === undefined ? '' : ` | ${run.pipe.into?.name ?? '?'}`}`);
    assert.deepEqual(into('bash -c "a | b; c" | wc -c'), ['a | b', 'b | wc', 'c | wc', 'wc']);
  });

  it('gives a pipe after a PowerShell group to the command holding the group, or to the command the group starts', () => {
    const into = (command: string): string[] =>
      runsOf(command, context('powershell')).programs.map((run) => `${run.name}${run.pipe === undefined ? '' : ` | ${run.pipe.into?.name ?? '?'}`}`);
    // An argument's group runs before the command holding it, measured on 5.1.
    assert.deepEqual(into('Get-Item (Join-Path a b) | Set-Clipboard'), ['join-path', 'get-item | set-clipboard', 'set-clipboard']);
    assert.deepEqual(into('(Get-Content a) | Set-Clipboard'), ['get-content | set-clipboard', 'set-clipboard']);
    assert.deepEqual(into('Write-Output (Get-Item (Join-Path a b) | Select-Object x) | Set-Clipboard'), [
      'join-path',
      'get-item | select-object',
      'select-object',
      'write-output | set-clipboard',
      'set-clipboard',
    ]);
  });

  it('names the command whose value a substitution or a PowerShell group gives its output to', () => {
    const named = (command: ProgramRun | BareCommand | undefined): string =>
      command === undefined ? '?' : 'name' in command ? command.name : command.words.map((word) => word.text).join(' ');
    const holders = (command: string, dialect: ShellDialect): string[] => {
      const runs = runsOf(command, context(dialect));
      return [...runs.programs, ...runs.bare].map((run) => `${named(run)}${run.substitution === undefined ? '' : ` in ${named(run.substitution.holder)}`}`);
    };
    assert.deepEqual(holders('curl -H "A: $(cat t | tr -d x)" u; X=$(cat .env)', 'bash'), ['cat in curl', 'tr in curl', 'curl', 'cat in X=$(cat .env)', 'X=$(cat .env)']);
    assert.deepEqual(holders('echo $(echo `cat f`) | wc -c; X=$(bash -c "cat g")', 'bash'), [
      'cat in echo',
      'echo in echo',
      'echo',
      'wc',
      'cat in X=$(bash -c "cat g")',
      'X=$(bash -c "cat g")',
    ]);
    assert.deepEqual(holders('$v = (Get-Content f); Write-Output (Get-Content g); if ($env:T) { gc h }', 'powershell'), [
      'get-content in $v =',
      'get-content in write-output',
      'write-output',
      'gc',
      '$v =',
      'if',
      '$env:T in if',
    ]);
    assert.deepEqual(holders('$X $(cat f)', 'bash'), ['cat in ?']);
  });

  it('keeps what each command changes in the environment, and nothing for a command that changes none', () => {
    const edits = (command: string, dialect: ShellDialect = 'bash'): string[] =>
      runsOf(command, context(dialect)).envEdits.map(
        ({ set, unset, emptied }) =>
          [...set.map((assignment) => `set ${assignment.name}`), ...unset.map((word) => `unset ${word.dynamic ? '~' : ''}${word.text}`), ...(emptied ? ['emptied'] : [])].join(', '),
      );
    assert.deepEqual(edits('A=1 git status'), ['set A']);
    assert.deepEqual(edits('A='), ['set A']);
    assert.deepEqual(edits('env -u A -uB --unset=C git status'), ['unset A, unset B, unset C']);
    assert.deepEqual(edits('env -u "$V" git status'), ['unset ~$V']);
    assert.deepEqual(edits('env -i PATH=/bin git status'), ['set PATH, emptied']);
    assert.deepEqual(edits('env - git status'), ['emptied']);
    assert.deepEqual(edits('bash -c "A=1 git status"'), ['set A']);
    assert.deepEqual(edits("$env:A = ''; ${env:B}=1; [string]$env:C = git rev-parse HEAD", 'powershell'), ['set A', 'set B', 'set C']);
    assert.deepEqual(edits('$x = 1; git status', 'powershell'), []);
    assert.deepEqual(edits('git status && echo "$A"'), []);
  });

  it('keeps each script file a shell runs, in the folder the shell starts in, and none for a command line or stdin (T3038)', () => {
    const files = (command: string, dialect: ShellDialect = 'bash'): (readonly [string, ShellDialect, string | undefined])[] =>
      runsOf(command, context(dialect)).files.map(({ file, dialect: named, dir }) => [file.text, named, dir] as const);
    assert.deepEqual(files('bash x.sh'), [['x.sh', 'bash', APP]]);
    assert.deepEqual(files('cd sub && sh -e x.sh'), [['x.sh', 'bash', resolve(APP, 'sub')]]);
    assert.deepEqual(files('env -C sub bash x.sh'), [['x.sh', 'bash', resolve(APP, 'sub')]]);
    assert.deepEqual(files('pwsh -NoProfile -File x.ps1', 'powershell'), [['x.ps1', 'powershell', APP]]);
    assert.deepEqual(files('bash -c "pwsh x.ps1"'), [['x.ps1', 'bash', APP]]);
    assert.deepEqual(files('cd "$D" && bash x.sh'), [['x.sh', 'bash', undefined]]);
    assert.deepEqual(files('bash -c "git status"'), []);
    assert.deepEqual(files('bash -s x.sh'), []);
    assert.deepEqual(files('pwsh -File', 'powershell'), []);
  });

  it('marks a program whose output a PowerShell assignment takes', () => {
    const captured = (command: string): boolean[] => runsOf(command, context('powershell')).programs.map((run) => run.captured);
    assert.deepEqual(captured('$c = Get-Content a; $n=Get-Content b; Get-Content c'), [true, true, false]);
  });

  it('gives a program the body it reads on stdin from the line, a piped one too', () => {
    const bodies = (command: string): (string | undefined)[] => runsOf(command, context('bash')).programs.map((run) => run.stdin?.text);
    assert.deepEqual(bodies("node <<'EOF'\nconsole.log(1)\nEOF"), ['console.log(1)']);
    assert.deepEqual(bodies('python3 <<< "print(2)"'), ['print(2)']);
    assert.deepEqual(bodies('cat <<EOF | node\nx()\nEOF'), ['x()', 'x()']);
    assert.deepEqual(bodies('node a.js'), [undefined]);
  });
});

describe('runsCutBefore', () => {
  const context = { cwd: APP, home: HOME, dialect: 'bash' } as const;
  const cut = (command: string): LineRuns[] => runsCutBefore(command, context, (run) => run.name === 'git');
  const names = (parts: readonly LineRuns[]): string[] => parts.map(({ programs }) => programs.map((run) => run.name).join(' '));

  it('cuts what a line runs before each picked program, in the order it runs', () => {
    assert.deepEqual(names(cut('a; b; git x; c; git y')), ['a b', 'git c', 'git']);
    assert.deepEqual(names(cut('git x')), ['', 'git']);
    assert.deepEqual(names(cut('a; b')), ['a b']);
    assert.deepEqual(names(cut('a; bash -c "b; git x"; c')), ['a b', 'git c']);
  });

  it('keeps what a command sets for its program before it, and each other run in one part', () => {
    const command = 'A=1 b; B=2 git x; C=3 c; bash x.sh; cd sub; $P; D=4; git y';
    const parts = cut(command);
    assert.deepEqual(parts.map(({ envEdits }) => envEdits.length), [2, 2, 0]);
    const { programs, bare, opaque, envEdits, files, moves } = runsOf(command, context);
    const all = {
      programs: parts.flatMap((part) => part.programs),
      bare: parts.flatMap((part) => part.bare),
      opaque: parts.flatMap((part) => part.opaque),
      envEdits: parts.flatMap((part) => part.envEdits),
      files: parts.flatMap((part) => part.files),
      moves: parts.flatMap((part) => part.moves),
    };
    assert.deepEqual(all, { programs, bare, opaque, envEdits, files, moves });
  });
});
