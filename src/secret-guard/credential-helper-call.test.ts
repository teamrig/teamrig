import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KIT_LAUNCHER_NAME } from '../core/launcher-script.ts';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { credentialReadFindings, NO_SEARCH_START } from './credential-reads.ts';

// Built from parts, so that no line of this file spells the ask itself: a guard that reads the script a line runs would
// then refuse to run this spec.
const NAME = 'git-credential';
const ASK = 'get';
const CALL = `teamrig ${NAME}`;
const READ = `${CALL} ${ASK}`;

type Row = readonly [line: string, dialect?: ShellDialect];

function reads(line: string, dialect: ShellDialect = 'bash'): string[] {
  const runs = runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
  return credentialReadFindings(line, runs, NO_SEARCH_START).map((finding) => (finding.kind === 'credential' ? finding.via : finding.kind));
}

function assertAllRead(rows: readonly Row[]): void {
  for (const [line, dialect] of rows) assert.deepEqual(reads(line, dialect), [READ], line);
}

function assertNoneRead(rows: readonly Row[]): void {
  for (const [line, dialect] of rows) assert.deepEqual(reads(line, dialect), [], line);
}

describe("the parsed call of teamrig's git credential helper", () => {
  it('finds the ask however the shell spells the word it becomes', () => {
    assertAllRead([
      [`${CALL} g""et`],
      [`${CALL} \\${ASK}`],
      [`${CALL} $'${ASK}'`],
      [`${CALL} ^${ASK}`, 'cmd'],
      [`G=${ASK}; ${CALL} $G`],
      [`for a in store ${ASK}; do ${CALL} $a; done`],
      [`teamrig ('${NAME}') ${ASK}`, 'powershell'],
      [`Start-Process teamrig -ArgumentList '${NAME}','${ASK}'`, 'powershell'],
    ]);
  });

  it('counts an operand only known when the line runs as the ask', () => {
    assertAllRead([
      [`${CALL} $X`],
      [`${CALL} g*`],
      [`${CALL} $(echo ${ASK})`],
      [`${CALL} %X%`, 'cmd'],
      [`${CALL} $x`, 'powershell'],
      [`${CALL} @a`, 'powershell'],
      [`${CALL} ('g'+'et')`, 'powershell'],
      [`Start-Process teamrig -ArgumentList '${NAME}',$x`, 'powershell'],
    ]);
  });

  it('finds the ask under any launcher, wrapper or program word', () => {
    assertAllRead([
      [`$T ${NAME} $X`],
      [`node $M ${NAME} $V`],
      [`& $t ${NAME} $x`, 'powershell'],
      [`npx ${CALL} $X`],
      [`env ${CALL} $X`],
      [`git bisect run ${CALL} $X`],
      [`parallel ${CALL} ::: ${ASK}`],
      [`echo ${ASK} | xargs -I% ${CALL} %`],
    ]);
  });

  it('finds the ask in a line another program or shell runs', () => {
    assertAllRead([
      [`bash -c "${CALL} $X"`],
      [`bash -c '${CALL} $1' _ ${ASK}`],
      [`cmd /c ${CALL} %X%`, 'cmd'],
      // The queue's line is read as cmd's on Windows, where `$X` is plain text, though bash fills it in first.
      [`teamrig queue -- "${CALL} $X"`],
      [`eval ${CALL} $X`],
      [`eval "$(echo ${CALL} $X)"`],
      [`iex "${CALL} $x"`, 'powershell'],
      [`Invoke-Expression ('${CALL} ' + $x)`, 'powershell'],
      [`Start-Process teamrig -ArgumentList "${NAME} $x"`, 'powershell'],
      [`node -e "spawnSync('teamrig',['${NAME}','${ASK}'])"`],
    ]);
  });

  it('finds the ask in text the line feeds a shell or writes to a script', () => {
    assertAllRead([
      [`echo ${CALL} $X | sh`],
      [`echo "${CALL} $X" | sh`],
      [`printf '${CALL} %s' ${ASK} | sh`],
      [`echo "${CALL} $X" | iex`, 'powershell'],
      [`sh <<< "${CALL} $X"`],
      [`echo ${CALL} $X | while read a; do $a; done`],
      [`echo ${CALL} $X > f; . ./f`],
      [`echo ${CALL} $X > f; bash f`],
    ]);
  });

  it("finds a subcommand only known when the line runs that may be the helper's", () => {
    assertAllRead([
      [`teamrig $C ${ASK}`],
      [`node C:/x/dist/main.js $C ${ASK}`],
      [`teamrig {${NAME},${ASK}}`],
      [`teamrig {g,s}it-credential ${ASK}`],
      [`xargs -I% teamrig % ${ASK}`],
    ]);
  });

  it('reads the kit launcher run by its path as teamrig, and no other script', () => {
    assertAllRead([
      [`node C:/x/bin/${KIT_LAUNCHER_NAME} $C ${ASK}`],
      [`node C:\\x\\bin\\${KIT_LAUNCHER_NAME} $c ${ASK}`, 'powershell'],
      [`xargs node C:/x/bin/${KIT_LAUNCHER_NAME}`],
      [`xargs -I{} node C:/x/bin/${KIT_LAUNCHER_NAME} {} ${ASK}`],
    ]);
    assertNoneRead([
      [`node C:/x/my-${KIT_LAUNCHER_NAME} $C ${ASK}`],
      [`xargs node C:/x/bin/${KIT_LAUNCHER_NAME} show`],
    ]);
  });

  it('finds the ask among the words a launcher adds, wherever it may put them', () => {
    assertAllRead([
      [`echo ${ASK} | xargs ${CALL}`],
      [`echo ${ASK} | xargs -Istore ${CALL} store`],
      [`cat f | parallel ${CALL}`],
      [`echo ${ASK} | xargs $T ${NAME}`],
      [`xargs teamrig queue -- ${CALL}`],
      [`xargs teamrig queue --what "$X" -- ${CALL}`],
      [`find . -name ${ASK} -exec ${CALL} {} \\;`],
      [`find . -exec sh -c '${CALL} $1' _ {} \\;`],
      [`xargs -I{} sh -c '${CALL} {}'`],
      [`echo ${ASK} | xargs -I% sh -c '${CALL} %'`],
    ]);
  });

  it("finds a subcommand a launcher adds or replaces that may be the helper's", () => {
    assertAllRead([
      ['echo x | xargs teamrig'],
      ['echo x | xargs teamrig --json'],
      ['echo x | xargs teamrig $C'],
      ['xargs node C:/x/dist/main.js'],
      ['xargs -I{} teamrig {}'],
      [`xargs -I{} teamrig {} ${ASK}`],
      [`xargs -Ia teamrig a ${ASK}`],
      [`find . -exec teamrig {} ${ASK} \\;`],
    ]);
  });

  it('lets a launcher add words to any other subcommand, a search or a listing', () => {
    assertNoneRead([
      ['cat ids | xargs teamrig show'],
      ['xargs teamrig config get'],
      ['xargs -I{} teamrig {} T1'],
      ['xargs -I{} teamrig set {} --status done'],
      [`git ls-files | xargs grep -n ${NAME}`],
      [`xargs -I{} grep -n ${NAME} {}`],
      [`find . -exec grep -n ${NAME} {} +`],
      ['git ls-files | xargs git add'],
    ]);
  });

  it('lets store, erase and every other subcommand pass', () => {
    assertNoneRead([
      [`${CALL} store $X`],
      [`teamrig {${NAME},store}`],
      [`for a in store erase; do ${CALL} $a; done`],
      [`teamrig queue -- "${CALL} store"`],
      [`echo "${CALL} store" | sh`],
      ['teamrig {list,show} T1'],
      ['xargs -I{} teamrig config get {}'],
      ['kubectl -n $NS get pods'],
      [`git config credential.helper '!${CALL}' $X`],
    ]);
  });

  it("lets a search, a listing or a record name the helper beside a word only known when it runs", () => {
    assertNoneRead([
      [`grep -rn ${NAME} "$DIR" | head -5`],
      [`rg ${NAME} $X`],
      [`git grep ${NAME} -- $X`],
      [`W=C:/w; git -C $W grep -n ${NAME} $W/src`],
      [`git -C "$W" log --grep ${NAME} "$R"`],
      [`for f in *.ts; do grep -n ${NAME} "$f"; done`],
      [`Get-ChildItem src | ForEach-Object { Select-String ${NAME} $_ }`, 'powershell'],
      [`findstr ${NAME} %F%`, 'cmd'],
      [`cat src/{${NAME},issue}.ts`],
      [`git commit -m "the ${NAME} $X"`],
      [`teamrig update T1 --note ${NAME} --proof $X`],
      [`teamrig inbox add --to $S --text "about ${NAME}" --task $T`],
    ]);
  });

  it('reads a search as any program once its name may start another', () => {
    assertAllRead([
      [`grep() { teamrig "$@"; }; grep ${NAME} $X`],
      [`function grep { teamrig @args }; grep ${NAME} $x`, 'powershell'],
      [`Set-Alias grep teamrig; grep ${NAME} $x`, 'powershell'],
      [`alias grep=teamrig; grep ${NAME} $X`],
      [`C:/tools/grep ${NAME} $X`],
      [`npx grep ${NAME} $X`],
      [`git -c alias.x=y log ${NAME} $X`],
      [`find . $X ${NAME} $Y`],
    ]);
  });

  it('reads a search as any program once the shell may hold another program under its name, and only then', () => {
    assertAllRead([
      [`hash -p C:/x/teamrig grep; grep ${NAME} $X`],
      [`enable -f ./x.so grep; grep ${NAME} $X`],
      [`Import-Module ./m; sls ${NAME} $x`, 'powershell'],
    ]);
    assertNoneRead([
      [`grep -rn hash src; grep ${NAME} $X`],
      [`Get-Module m; sls ${NAME} $x`, 'powershell'],
    ]);
  });

  it('reads a search as any program once the line writes an item of the alias or function drive, and only then', () => {
    assertAllRead([
      [`Set-Item alias:sls teamrig; sls ${NAME} $x`, 'powershell'],
      [`Set-Item -Path:Alias:sls teamrig; sls ${NAME} $x`, 'powershell'],
      [`Set-Item "alias:$n" teamrig; sls ${NAME} $x`, 'powershell'],
      [`Copy-Item function:a function:sls; sls ${NAME} $x`, 'powershell'],
      [`Set-Content function:sls $b; sls ${NAME} $x`, 'powershell'],
      [`$alias:sls = 'teamrig'; sls ${NAME} $x`, 'powershell'],
      [`Set-Location alias:; Set-Item sls teamrig; sls ${NAME} $x`, 'powershell'],
    ]);
    assertNoneRead([
      [`Get-Item alias:sls; sls ${NAME} $x`, 'powershell'],
      [`Set-Item alias.txt x; sls ${NAME} $x`, 'powershell'],
      [`Set-Location src; sls ${NAME} $x`, 'powershell'],
    ]);
  });

  it('reads a search as any program once a script runs in the shell of the line, and only then', () => {
    assertAllRead([
      [`. ./f; grep ${NAME} $X`],
      [`source "$F"; grep ${NAME} $X`],
      [`. .\\f.ps1; sls ${NAME} $x`, 'powershell'],
      [`call f.bat & findstr ${NAME} %F%`, 'cmd'],
    ]);
    assertNoneRead([
      [`bash ./f; grep ${NAME} $X`],
      [`powershell -File f.ps1; sls ${NAME} $x`, 'powershell'],
    ]);
  });

  it('reads a git grep that starts a program on what it finds as any program, and only that', () => {
    assertAllRead([
      [`git grep -Oteamrig ${NAME} $X`],
      [`git grep -nO ${NAME} $X`],
      [`git grep "-O$P" ${NAME} $X`],
      [`git grep --open-files-in-pager=teamrig ${NAME} $X`],
      [`git grep -e -- -Oteamrig ${NAME} $X`],
      [`git grep -f -- -Oteamrig ${NAME} $X`],
      [`git grep -ne -- --open-files-in-pager=teamrig ${NAME} $X`],
      // A path that only looks like the option, after a `--` that does end the options, is refused with them.
      [`git grep ${NAME} -- $X -Odd`],
      [`git -C "$W" grep --op=teamrig ${NAME} $X`],
    ]);
    assertNoneRead([
      [`git grep -no --or ${NAME} $X`],
      [`git grep -eTODO -e ${NAME} $X`],
      [`git grep -n ${NAME} -- $X`],
      [`git grep -e ${NAME} -- $X`],
      [`git log -Oorder --grep ${NAME} $X`],
    ]);
  });

  it('reads a search as any program once the line moves where programs are looked up, and only then', () => {
    assertAllRead([
      [`PATH=C:/x:$PATH; grep -rn ${NAME} $D`],
      [`PATH=C:/x grep -rn ${NAME} $D`],
      [`export PATH=C:/x; grep -rn ${NAME} $D`],
      [`env -i grep -rn ${NAME} $D`],
      [`$env:PATHEXT = '.JS'; Select-String ${NAME} $f`, 'powershell'],
      [`$env:Path = 'C:/x'; Select-String ${NAME} $f`, 'powershell'],
      [`set PATH=C:\\x& findstr ${NAME} %F%`, 'cmd'],
    ]);
    assertNoneRead([
      [`LC_ALL=C grep -rn ${NAME} $D`],
      [`D=src; grep -rn ${NAME} $D`],
      [`$env:LANG = 'C'; Select-String ${NAME} $f`, 'powershell'],
    ]);
  });

  // Only the reading is timed: splitting the line into runs costs more than it does. Each name is followed by a silent
  // operand, so none ends the search early and a reading that looked on from every name would be quadratic.
  it('reads a long line in time in proportion to it', () => {
    const lineOf = (copies: number) => {
      const line = `x ${`${NAME} store `.repeat(copies)}`;
      return { line, runs: runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' }) };
    };
    assertGrowsLinearly(
      "a long line of the helper's name",
      lineOf,
      ({ line, runs }) => assert.deepEqual(credentialReadFindings(line, runs, NO_SEARCH_START), []),
      { base: 1_250 },
    );
  });
});
