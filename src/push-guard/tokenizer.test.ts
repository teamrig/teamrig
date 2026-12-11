import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { globbedName, globbedText, globs, isStaticWord, parseHeldText, parseShell, type ShellDialect, type ShellWord } from './tokenizer.ts';

const show = (word: ShellWord): string => (word.dynamic ? `~${word.text}` : word.text);

/** The words of each command, a dynamic word marked with a leading `~`. */
function words(command: string, dialect: ShellDialect = 'bash'): string[][] {
  return parseShell(command, dialect).commands.map((parsed) => parsed.words.map(show));
}

/** As {@link words}, for a PowerShell line as its own parser holds it: the plain reading, ahead of 5.1's native ones. */
function plainWords(command: string): string[][] {
  const parse = parseShell(command, 'powershell');
  return (parse.readings?.[0] ?? parse).commands.map((parsed) => parsed.words.map(show));
}

/** Each command as one line of words, then ` < ` and what it reads on stdin, when the line gives it that. */
function withStdin(command: string): string[] {
  return parseShell(command, 'bash').commands.map((parsed) => {
    const line = parsed.words.map(show).join(' ');
    return parsed.stdin === undefined ? line : `${line} < ${show(parsed.stdin)}`;
  });
}

const complete = (command: string, dialect: ShellDialect = 'bash'): boolean => parseShell(command, dialect).complete;
const skipped = (command: string): boolean => parseShell(command, 'bash').skipped;

describe('parseShell: bash', () => {
  it('splits on separators and drops redirections with their targets', () => {
    assert.deepEqual(words('a 1 && b "two words" | c > out.log 2>&1; d &> all.log; e >&2'), [['a', '1'], ['b', 'two words'], ['c'], ['d'], ['e']]);
  });

  it('removes quotes and escapes, and joins a continued line', () => {
    assert.deepEqual(words('echo a\\ b "q\\"uote" \'single $x\' "lit\\eral"'), [['echo', 'a b', 'q"uote', 'single $x', 'lit\\eral']]);
    assert.deepEqual(words('git \\\npush "a\\\nb"'), [['git', 'push', 'ab']]);
    assert.deepEqual(words('echo end\\'), [['echo', 'end\\']]);
  });

  it("decodes $'...' quoting", () => {
    assert.deepEqual(words("git $'\\x70ush' $'\\u0041\\101\\n\\'\\q'"), [['git', 'push', "AA\n'\\q"]]);
    assert.deepEqual(words('echo $"text"'), [['echo', 'text']]);
  });

  it("ends a $'...' value at a NUL, and the word carries on after the closing quote", () => {
    assert.deepEqual(words("a $'\\0' b"), [['a', '', 'b']]);
    assert.deepEqual(words("a $'\\0'$'\\0' b"), [['a', '', 'b']]);
    assert.deepEqual(words("a $'x\\0y'z b"), [['a', 'xz', 'b']]);
    assert.deepEqual(words("a $'\\0'\"two words\" b"), [['a', 'two words', 'b']]);
  });

  it("decodes the $'...' escapes a shorter table misses", () => {
    assert.deepEqual(words("git $'\\560'ush $'\\x{2d}'-force $'\\U0000002d'-all"), [['git', 'push', '--force', '--all']]);
  });

  it("finds the closing quote of $'...' before it decodes, as bash does in two steps", () => {
    assert.deepEqual(words("a $'\\c\\'x' b"), [['a', "\x1c'x", 'b']]);
    assert.deepEqual(words("a $'\\c\\\\x' b"), [['a', '\x1cx', 'b']]);
  });

  it("calls a line with an open $'...' incomplete, a backslash at its very end too", () => {
    for (const line of ["a $'open", "a $'open\\'", "a $'open\\", "a $'\\0"]) {
      assert.equal(complete(line), false, line);
    }
    assert.equal(complete("a $'\\0' b"), true);
  });

  it('keeps variables, substitutions and brace lists as written and marks them dynamic', () => {
    assert.deepEqual(words('git push $R "${B}" $1 x$((1 + (2))) {a,b} {1..3} @{push} {} $'), [
      ['git', 'push', '~$R', '~${B}', '~$1', '~x$((1 + (2)))', '~{a,b}', '~{1..3}', '@{push}', '{}', '$'],
    ]);
  });

  it("reads a substitution's commands before the command that holds them", () => {
    assert.deepEqual(words('git push origin "$(git branch --show-current)" `git rev-parse \\`x\\``'), [
      ['git', 'branch', '--show-current'],
      ['x'],
      ['git', 'rev-parse', '~`x`'],
      ['git', 'push', 'origin', '~$(git branch --show-current)', '~`git rev-parse \\`x\\``'],
    ]);
  });

  it('reads the substitutions inside ${...}, which ends at the first } nothing holds', () => {
    assert.deepEqual(words('echo ${B:-$(git push origin main)} "${C:-`git fetch`}" ${D:-$(echo })}x'), [
      ['git', 'push', 'origin', 'main'],
      ['git', 'fetch'],
      ['echo', '}'],
      ['echo', '~${B:-$(git push origin main)}', '~${C:-`git fetch`}', '~${D:-$(echo })}x'],
    ]);
    assert.deepEqual(words("echo ${B:-'}'}x ${C:-\\}} ${D:-{a}b} ${E:-'$(git push)'}"), [
      ['echo', "~${B:-'}'}x", '~${C:-\\}}', '~${D:-{a}b}', "~${E:-'$(git push)'}"],
    ]);
    assert.deepEqual(words('cat <<EOF\n${B:-$(git push)}\nEOF'), [['git', 'push'], ['cat']]);
  });

  it('keeps a command substitution written in quotes or escapes as held text, read as commands only on demand', () => {
    const held = (command: string, dialect: ShellDialect = 'bash'): (string | undefined)[] =>
      parseShell(command, dialect).commands.at(-1)?.words.map((word) => word.held) ?? [];
    assert.deepEqual(held(`echo 'a[$(git push)]' "b\\\`git fetch\\\`" c\\$\\(d $'\\x24(e)' "$(git status)" 'plain'`), [
      undefined,
      'a[$(git push)]',
      'b`git fetch`',
      'c$(d',
      '$(e)',
      undefined,
      undefined,
    ]);
    assert.deepEqual(held("echo '$(git push)'", 'powershell'), [undefined, undefined]);
    const run = (text: string): string[][] => parseHeldText(text).commands.map((parsed) => parsed.words.map(show));
    assert.deepEqual(run(`a[$(git push origin "main")] \`git fetch\` \\$(no) '$(git status)'`), [
      ['git', 'push', 'origin', 'main'],
      ['git', 'fetch'],
      ['git', 'status'],
    ]);
    // Held text that never closes is read to its end: bash runs the substitutions before its error.
    const pattern = parseHeldText("^##\\|push(`##\\|'## ");
    assert.deepEqual([pattern.commands.length, pattern.complete, pattern.skipped], [0, false, false]);
    const unclosed = parseHeldText('$(git push) $(git status');
    assert.deepEqual([run('$(git push) $(git status'), unclosed.complete, unclosed.skipped], [[['git', 'push'], ['git', 'status']], false, false]);
    assert.equal(parseHeldText(`${'$('.repeat(20)}git push${')'.repeat(20)}`).skipped, true);
  });

  it('reads no command in held backticks that never close, as bash runs none there (T2764)', () => {
    const run = (text: string): string[][] => parseHeldText(text).commands.map((parsed) => parsed.words.map(show));
    // The escaped backtick is part of the open substitution's text, so the rest of the line is too.
    assert.deepEqual(run('x `\\` git push origin main'), []);
    assert.deepEqual(run('then `\\`'), []);
    // Here the first substitution closes before `git`; its own text is one open backtick, a word that runs nothing.
    assert.deepEqual(run('a `\\` b `git push`'), [['~` b ']]);
    assert.deepEqual(run('a `git push'), []);
    assert.equal(parseHeldText('a `git push').complete, false);
    // Closed, the escaped backtick opens a nested substitution once the text is read; one before an open one still runs.
    assert.deepEqual(run('say `\\`git push\\`` here'), [['git', 'push'], ['~`git push`']]);
    assert.deepEqual(run('`git fetch` then `git push'), [['git', 'fetch']]);
    // A command line still reads an open backtick's text as commands: its parse is not complete, so guards doubt it.
    assert.deepEqual(parseShell('echo `git push', 'bash').commands.map((parsed) => parsed.words.map(show)), [['git', 'push'], ['echo', '~`git push']]);
  });

  it('reads a single-quoted piece of a double-quoted ${...} with confidence only when it is plain text', () => {
    assert.equal(complete(`echo "\${B:-'a b'}"; cat <<EOF\n\${B:-'x'}\nEOF`), true);
    assert.equal(skipped(`echo "\${B:-'a b'}"`), false);
    for (const command of [`echo "\${B:-'}"'$(git push)''}"`, `echo "\${B:-'$(git push)'}"`, `echo "\${B:-'open}"`]) {
      assert.equal(complete(command), false, command);
      assert.equal(skipped(command), true, command);
    }
  });

  it('records the subshell each command runs in', () => {
    const parse = parseShell('cd a; (cd b && git push) ; x=$(git push) <(git status); `git log`', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words[0]?.text, command.subshells]),
      [
        ['cd', []],
        ['cd', [0]],
        ['git', [0]],
        ['git', [1]],
        ['git', [2]],
        ['x=$(git push)', []],
        ['git', [3]],
        ['`git log`', []],
      ],
    );
    assert.equal(parse.complete, true);
    assert.deepEqual(
      parseShell('(cd b) ; $(x)', 'powershell').commands.map((command) => command.subshells),
      [[], [], []],
    );
  });

  it('records how many substitutions deep each command sits', () => {
    const nesting = (line: string, dialect: ShellDialect = 'bash'): (readonly [string | undefined, number])[] =>
      parseShell(line, dialect).commands.map((command): readonly [string | undefined, number] => [command.words[0]?.text, command.nesting]);
    assert.deepEqual(nesting('a $(b `c`) <(d); (e)'), [
      ['c', 2],
      ['b', 1],
      ['d', 1],
      ['a', 0],
      ['e', 0],
    ]);
    assert.deepEqual(nesting('a $(b) @(c)', 'powershell'), [
      ['b', 1],
      ['c', 1],
      ['a', 0],
    ]);
  });

  it('records the separators after each command, newlines kept and blanks left out', () => {
    const parse = parseShell('a ; b &&\nc || d | e |& f & g\n\nh; (i) ; x=$(j; k) `l`\nm 2>&1', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words[0]?.text, command.terminator]),
      [
        ['a', ';'],
        ['b', '&&\n'],
        ['c', '||'],
        ['d', '|'],
        ['e', '|&'],
        ['f', '&'],
        ['g', '\n\n'],
        ['h', ';('],
        ['i', ');'],
        ['j', ';'],
        ['k', ''],
        ['l', ''],
        ['x=$(j; k)', '\n'],
        ['m', ''],
      ],
    );
  });

  it("records each command's redirections: the operator with its descriptor, then the target", () => {
    const parse = parseShell('a > out; b 2>&1 1>>"x y"; c <(d); e 2>', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words[0]?.text, command.redirections.map((redirection) => [redirection.operator, redirection.target?.text])]),
      [
        ['a', [['>', 'out']]],
        [
          'b',
          [
            ['2>&1', undefined],
            ['1>>', 'x y'],
          ],
        ],
        ['d', []],
        ['c', []],
        ['e', [['2>', undefined]]],
      ],
    );
  });

  it('reads &> and &>> as redirections, and keeps a command of redirections alone', () => {
    const parse = parseShell('a &>out; b&>>log && c &&>x; d |&>y; >new; e & 2>err', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words.map(show), command.redirections.map((redirection) => [redirection.operator, redirection.target?.text])]),
      [
        [['a'], [['&>', 'out']]],
        [['b'], [['&>>', 'log']]],
        [['c'], []],
        [[], [['>', 'x']]],
        [['d'], []],
        [[], [['>', 'y']]],
        [[], [['>', 'new']]],
        [['e'], []],
        [[], [['2>', 'err']]],
      ],
    );
  });

  it('reads a descriptor that is closed or moved, a {NAME} descriptor and a file named -, keeping the words after them', () => {
    const parse = parseShell('a 2>&- b; c >&1- d; e 2>& - f; g >- h; i {fd}>/dev/null j; k <<-EOF\n\tx\n\tEOF', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words.map(show), command.redirections.map(({ operator, target }) => [operator, target?.text])]),
      [
        [['a', 'b'], [['2>&-', undefined]]],
        [['c', 'd'], [['>&1-', undefined]]],
        [['e', 'f'], [['2>&', '-']]],
        [['g', 'h'], [['>', '-']]],
        [['i', 'j'], [['{fd}>', '/dev/null']]],
        [['k'], [['<<-', 'EOF']]],
      ],
    );
  });

  it('leaves a heredoc on a line of redirections alone unread', () => {
    const parse = parseShell('<<EOF\nbody\nEOF\ncat', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words.map(show), command.stdin === undefined]),
      [
        [[], true],
        [['cat'], true],
      ],
    );
    assert.deepEqual(parse.unreadBodies.map(show), ['body']);
  });

  it("gives the redirections after a ( ) group's ) to the command it closed on, which keeps the link after them", () => {
    const parse = parseShell('(a; (b)) > out 2>&1; c', 'bash');
    assert.deepEqual(
      parse.commands.map((command) => [command.words.map(show), command.terminator, command.redirections.map((redirection) => redirection.operator)]),
      [
        [['a'], ';(', []],
        [['b'], '));', ['>', '2>&1']],
        [['c'], '', []],
      ],
    );
  });

  it('splits a bash word into quoted and unquoted text and plain variable references', () => {
    const last = parseShell(`B='x'y "$C"\${D} \\E=f a$1 $(g) \${H:-i} {a,b}$J`, 'bash').commands.at(-1);
    assert.deepEqual(
      last?.words.map((word) => word.parts),
      [
        [
          { kind: 'text', text: 'B=', quoted: false },
          { kind: 'text', text: 'x', quoted: true },
          { kind: 'text', text: 'y', quoted: false },
        ],
        [
          { kind: 'variable', name: 'C', quoted: true },
          { kind: 'variable', name: 'D', quoted: false },
        ],
        [
          { kind: 'text', text: 'E', quoted: true },
          { kind: 'text', text: '=f', quoted: false },
        ],
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('gives words parts only in bash', () => {
    const dialects: readonly ShellDialect[] = ['powershell', 'cmd'];
    for (const dialect of dialects) {
      const parsed = parseShell('git push origin $B %B%', dialect).commands.flatMap((command) => command.words);
      assert.equal(
        parsed.some((word) => word.parts !== undefined),
        false,
        dialect,
      );
    }
  });

  it('reads # as a comment only at a word start', () => {
    assert.deepEqual(words('git push origin a#b # main\nls'), [['git', 'push', 'origin', 'a#b'], ['ls']]);
  });

  it('reports an unclosed quote, substitution or bracket as incomplete, and nesting too deep as skipped', () => {
    for (const command of ["echo 'open", 'echo "open', 'echo $(git push', 'echo `git push', 'echo ${open', "echo $'open", '(git push', 'echo $((1 + 2']) {
      assert.equal(complete(command), false, command);
      assert.equal(skipped(command), false, command);
    }
    assert.equal(complete('echo "closed" $(ok) `ok` ${ok}'), true);
    for (const command of [
      `echo ${'$('.repeat(20)}x${')'.repeat(20)}`,
      `echo ${'`'.repeat(1)}${'$('.repeat(16)}x${')'.repeat(16)}\``,
      `echo ${'${x:-'.repeat(20)}x${'}'.repeat(20)}`,
      `echo ${'$(('.repeat(20)}1${'))'.repeat(20)}`,
    ]) {
      assert.equal(complete(command), false, command);
      assert.equal(skipped(command), true, command);
    }
    assert.equal(complete(`echo ${'$(('.repeat(10)}1${'))'.repeat(10)}`), true);
  });

  it('reads the substitutions inside arithmetic, and a single quote there as unreadable', () => {
    assert.deepEqual(words('echo $(( $(git push) + `git fetch` + (1) ))x $[ "$(echo 1)" + a[2] ]'), [
      ['git', 'push'],
      ['git', 'fetch'],
      ['echo', '1'],
      ['echo', '~$(( $(git push) + `git fetch` + (1) ))x', '~$[ "$(echo 1)" + a[2] ]'],
    ]);
    assert.equal(complete("echo $(( '1' ))"), false);
    assert.equal(skipped("echo $(( '1' ))"), false);
  });
});

describe('parseShell: PowerShell', () => {
  it('applies the backtick escape, doubled quotes and comma arrays', () => {
    assert.deepEqual(words('Set-Location D:\\work\\app', 'powershell'), [['Set-Location', 'D:\\work\\app']]);
    assert.deepEqual(plainWords('echo "a`"b" \'it\'\'s\' "say ""hi""" a,b'), [['echo', 'a"b', "it's", 'say "hi"', 'a', 'b']]);
  });

  it('keeps the call operator, splits on braces and skips block comments', () => {
    assert.deepEqual(words("& 'C:\\Program Files\\Git\\cmd\\git.exe' push; if ($ok) { git push } <# git push #> x && y", 'powershell'), [
      ['&', 'C:\\Program Files\\Git\\cmd\\git.exe', 'push'],
      ['if'],
      ['~$ok'],
      ['git', 'push'],
      ['x'],
      ['y'],
    ]);
  });

  it('marks variables, subexpressions and splats dynamic', () => {
    assert.deepEqual(words('git push $env:REMOTE "$($b)" @(1) @args $', 'powershell'), [['~$b'], ['1'], ['git', 'push', '~$env:REMOTE', '~$($b)', '~@(1)', '~@args', '$']]);
  });

  it('passes the rest of the line verbatim after --%', () => {
    assert.deepEqual(words('git --% push "origin" %B% main | Out-Null', 'powershell'), [['git', 'push', 'origin', '~%B%', 'main'], ['Out-Null']]);
  });

  it('reads a here-string as one word: literal after @\', expanded after @"', () => {
    assert.deepEqual(words("$x = @'\nbody 'q' \"d\" $y\nx '@ y\n'@; z", 'powershell'), [['~$x', '=', "body 'q' \"d\" $y\nx '@ y"], ['z']]);
    assert.deepEqual(words('$x = @"\n$(git push) b\n"@; y', 'powershell'), [['git', 'push'], ['~$x', '=', '~$(git push) b'], ['y']]);
    assert.deepEqual(words('$e = @"\n"@', 'powershell'), [['~$e', '=', '']]);
    assert.deepEqual(words('$x = @"\n`$(no) b\n"@', 'powershell'), [['~$x', '=', '$(no) b']]);
    assert.equal(complete("x @'\nnever closes", 'powershell'), false);
  });

  it("marks a statement's start that a quote or a here-string opens as a string, and no other word", () => {
    /** Each command's words, a string-marked word ahead with `'`, a dynamic one with `~`, in the plain reading. */
    const marked = (command: string, dialect: ShellDialect = 'powershell'): string[][] => {
      const parse = parseShell(command, dialect);
      return (parse.readings?.[0] ?? parse).commands.map((parsed) => parsed.words.map((word) => `${word.string === true ? "'" : ''}${show(word)}`));
    };
    assert.deepEqual(marked("'DEL k' | kvcli"), [["'DEL k"], ['kvcli']]);
    assert.deepEqual(marked('"DEL k" | kvcli'), [["'DEL k"], ['kvcli']]);
    assert.deepEqual(marked("@'\nDEL k\n'@ | kvcli"), [["'DEL k"], ['kvcli']]);
    assert.deepEqual(marked('"a$b" | x'), [["'~a$b"], ['x']]);
    assert.deepEqual(marked("$x = 'a'"), [['~$x', '=', "'a"]]);
    assert.deepEqual(marked("x 'a' \"b\""), [['x', 'a', 'b']]);
    assert.deepEqual(marked("'a' | x", 'bash'), [['a'], ['x']]);
  });

  it('drops redirections, including *>', () => {
    assert.deepEqual(words('git push 2>&1 *> $null', 'powershell'), [['git', 'push']]);
  });

  it('keeps a < behind a digit word or * as word text: only > gives way to a descriptor', () => {
    assert.deepEqual(plainWords('x 1<y z'), [['x', '1<y', 'z']]);
    assert.deepEqual(plainWords('x 12<y'), [['x', '12<y']]);
    assert.deepEqual(plainWords('x 1<<y z'), [['x', '1<<y', 'z']]);
    assert.deepEqual(plainWords('x *<y z'), [['x', '*<y', 'z']]);
    assert.deepEqual(plainWords('x 1< z'), [['x', '1<', 'z']]);
    assert.deepEqual(plainWords("x 1<'a b' c"), [['x', '1<a b', 'c']]);
    assert.deepEqual(plainWords('x 1<;y'), [['x', '1<'], ['y']]);
    assert.deepEqual(words('x 1>y *>z w', 'powershell'), [['x', 'w']]);
    assert.deepEqual(words('x a>y w', 'powershell'), [['x', 'a>y', 'w']]);
    assert.deepEqual(words('x 1<y z'), [['x', 'z']]);
  });

  it('opens no comment at a # behind such a <', () => {
    assert.deepEqual(plainWords('x 1<#y z'), [['x', '1<#y', 'z']]);
    assert.deepEqual(plainWords('x *<#y z'), [['x', '*<#y', 'z']]);
    assert.equal(complete('x 1<#y z', 'powershell'), true);
  });

  it('reads a . ahead of a plain quote or $ as a word of its own', () => {
    assert.deepEqual(plainWords('x ."b c" y'), [['x', '.', 'b c', 'y']]);
    assert.deepEqual(plainWords("x .'b c' y"), [['x', '.', 'b c', 'y']]);
    assert.deepEqual(plainWords('x ."b c"d'), [['x', '.', 'b c', 'd']]);
    assert.deepEqual(plainWords('x .$v y'), [['x', '.', '~$v', 'y']]);
    assert.deepEqual(plainWords('x .(1) y'), [['1'], ['x', '.', '~(1)', 'y']]);
    assert.deepEqual(plainWords('."git" push'), [['.', 'git', 'push']]);
  });

  it('reads the same . in a value: the word ends behind it', () => {
    assert.deepEqual(plainWords('x -a:."b c" y'), [['x', '-a:.', 'b c', 'y']]);
    assert.deepEqual(plainWords('x -a: ."b c" y'), [['x', '-a:', '.', 'b c', 'y']]);
  });

  it('keeps any other . as word text', () => {
    const curly = `x .${String.fromCodePoint(0x201c)}b c${String.fromCodePoint(0x201d)} y`;
    assert.deepEqual(plainWords(curly), [['x', '.b c', 'y']]);
    assert.deepEqual(plainWords('x .a y'), [['x', '.a', 'y']]);
    assert.deepEqual(plainWords('x .b"c d" y'), [['x', '.bc d', 'y']]);
    assert.deepEqual(plainWords('x a."b c" y'), [['x', 'a.b c', 'y']]);
    assert.deepEqual(plainWords(`x ..'b c' y`), [['x', '..b c', 'y']]);
    assert.deepEqual(words('x ."b c" y'), [['x', '.b c', 'y']]);
  });

  it('cuts a -name at a . or [ right behind it', () => {
    assert.deepEqual(plainWords('x -a.b y'), [['x', '-a', '.b', 'y']]);
    assert.deepEqual(plainWords('x -a[b y'), [['x', '-a', '[b', 'y']]);
    assert.deepEqual(plainWords('x -a.b:c d'), [['x', '-a', '.b:c', 'd']]);
    assert.deepEqual(plainWords('x -a[1]'), [['x', '-a', '[1]']]);
    assert.deepEqual(plainWords('x -a-b.c'), [['x', '-a-b', '.c']]);
    assert.deepEqual(plainWords('x -a..b'), [['x', '-a', '..b']]);
    assert.deepEqual(plainWords('x -a.'), [['x', '-a', '.']]);
    assert.deepEqual(plainWords('x -a."b c"'), [['x', '-a', '.', 'b c']]);
    assert.deepEqual(plainWords('-a.b c'), [['-a', '.b', 'c']]);
  });

  it('cuts it in a value and in an array', () => {
    assert.deepEqual(plainWords('x -x:-a.b y'), [['x', '-x:-a', '.b', 'y']]);
    assert.deepEqual(plainWords('x -x: -a.b y'), [['x', '-x:', '-a', '.b', 'y']]);
    assert.deepEqual(plainWords('x -x:"q"-a.b y'), [['x', '-x:q', '-a', '.b', 'y']]);
    const nativeWords = (line: string): readonly string[] | undefined => parseShell(line, 'powershell').readings?.at(-1)?.commands[0]?.words.map((word) => word.text);
    assert.deepEqual(nativeWords('x -a.b,c'), ['x', '-a', '.b,c']);
    assert.deepEqual(nativeWords('x y,-a.b,c'), ['x', 'y,-a', '.b,c']);
    assert.deepEqual(nativeWords('x -a.b,-c.d'), ['x', '-a', '.b,-c', '.d']);
  });

  it('cuts a -name by the version, as a first letter newer than 5.1 opens none there', () => {
    const letter = String.fromCodePoint(0xa7c2);
    const readings = parseShell(`x -${letter}.b y`, 'powershell').readings?.map((reading) => reading.commands[0]?.words.map((word) => word.text));
    assert.deepEqual(readings?.at(0), ['x', `-${letter}.b`, 'y']);
    assert.deepEqual(readings?.at(-1), ['x', `-${letter}`, '.b', 'y']);
  });

  it('ends a -name: token at its colon in a value and past a comma', () => {
    assert.deepEqual(plainWords('x -y:-a:b c'), [['x', '-y:-a:', 'b', 'c']]);
    assert.deepEqual(plainWords('x -y: -a:b c'), [['x', '-y:', '-a:', 'b', 'c']]);
    assert.deepEqual(plainWords('x -y:<#c#>-a:b c'), [['x', '-y:', '-a:', 'b', 'c']]);
    assert.deepEqual(plainWords('x -y:-a::b c'), [['x', '-y:-a:', ':b', 'c']]);
    assert.deepEqual(plainWords('x -y: -a::b c'), [['x', '-y:', '-a:', ':b', 'c']]);
    assert.deepEqual(plainWords('x y,-a::b c'), [['x', 'y', '-a:', ':b', 'c']]);
    assert.deepEqual(plainWords('x -y:-a:-b:c d'), [['x', '-y:-a:', '-b:c', 'd']]);
    assert.deepEqual(plainWords('x -y: -a:--% b;c'), [['x', '-y:', '-a:', 'b;c']]);
  });

  it('keeps a -name: token whole elsewhere', () => {
    assert.deepEqual(plainWords('x -a::b c'), [['x', '-a::b', 'c']]);
    assert.deepEqual(plainWords('x -a:b c'), [['x', '-a:b', 'c']]);
    assert.deepEqual(plainWords('x -y:--a:b c'), [['x', '-y:--a:b', 'c']]);
    assert.deepEqual(plainWords('x -y:a:b c'), [['x', '-y:a:b', 'c']]);
    assert.deepEqual(plainWords('x -y:"q"-a:b c'), [['x', '-y:q', '-a:b', 'c']]);
  });

  it('cuts no word that opens no -name', () => {
    assert.deepEqual(plainWords('x -1.b --a.b -.b a-b.c'), [['x', '-1.b', '--a.b', '-.b', 'a-b.c']]);
    assert.deepEqual(plainWords('x -a:.b -a]b -a=b'), [['x', '-a:.b', '-a]b', '-a=b']]);
    assert.deepEqual(plainWords('x -a"b".c'), [['x', '-ab.c']]);
    assert.deepEqual(plainWords('x -x:q-a.b y'), [['x', '-x:q-a.b', 'y']]);
    assert.deepEqual(words('x -a.b y'), [['x', '-a.b', 'y']]);
  });
});

describe('parseShell: cmd', () => {
  it('applies the caret escape and reads %VAR% and !VAR! as dynamic', () => {
    assert.deepEqual(words('@git push ^"origin^" %REMOTE% !B! "%HOME%\\x" 100%% 5% a!b & ver', 'cmd'), [
      ['git', 'push', '"origin"', '~%REMOTE%', '~!B!', '~%HOME%\\x', '100%', '5%', 'a!b'],
      ['ver'],
    ]);
  });

  it('never reads # as a comment', () => {
    assert.deepEqual(words('echo #x', 'cmd'), [['echo', '#x']]);
  });
});

describe('parseShell: bash heredocs and here-strings', () => {
  it("reads a heredoc's body as its command's stdin, not as commands", () => {
    assert.deepEqual(withStdin("cat <<'EOF'\ngit push origin main\nEOF\necho done"), ['cat < git push origin main', 'echo done']);
    assert.deepEqual(withStdin('cat <<EOF\nEOF'), ['cat < ']);
    assert.deepEqual(withStdin('f <<A | g <<B\na\nA\nb\nB\nh'), ['f < a', 'g < b', 'h']);
  });

  it('closes a heredoc only at a line that is exactly its delimiter, after tabs for <<-', () => {
    assert.deepEqual(withStdin('cat <<EOF\n EOF\nEOF \ngit x\nEOF'), ['cat < \u0020EOF\nEOF \ngit x']);
    assert.deepEqual(withStdin('cat <<-EOF\n\t\tx\n\tEOF\ny'), ['cat < \t\tx', 'y']);
  });

  it("reads an unquoted body's substitutions as commands, before its reader, and keeps a quoted body literal", () => {
    assert.deepEqual(words('cat <<EOF\n$(git push origin main) `rm x` ${y} \\$(no)\nEOF\nz'), [['git', 'push', 'origin', 'main'], ['rm', 'x'], ['cat'], ['z']]);
    assert.deepEqual(withStdin("cat <<'E F'\n$(git push)\nE F"), ['cat < $(git push)']);
    assert.deepEqual(withStdin('cat <<E"OF"\n$x\nEOF'), ['cat < $x']);
  });

  it('keeps the lines as commands when a heredoc never closes or its delimiter is only known when it runs', () => {
    assert.deepEqual(withStdin('cat <<EOF\ngit push origin main'), ['cat', 'git push origin main']);
    assert.deepEqual(withStdin('cat <<$X\nbody\n$X'), ['cat', 'body', '~$X']);
  });

  it('opens no heredoc inside quotes or arithmetic', () => {
    assert.deepEqual(withStdin('echo "<<EOF"\ngit push'), ['echo <<EOF', 'git push']);
    assert.deepEqual(withStdin('((x<<2))\ngit push'), ['x', 'git push']);
  });

  it('gives a command its last input and keeps the bodies nothing reads', () => {
    const twice = parseShell('cat <<A <<B\na\nA\nb\nB', 'bash');
    assert.deepEqual([twice.commands.map((command) => command.stdin?.text), twice.unreadBodies.map(show)], [['b'], ['a']]);
    const file = parseShell('cat <<A < file\na\nA', 'bash');
    assert.deepEqual([file.commands.map((command) => command.stdin?.text), file.unreadBodies.map(show)], [[undefined], ['a']]);
  });

  it('reads a here-string as stdin', () => {
    assert.deepEqual(withStdin('grep x <<< "here string"; y <<<$v'), ['grep x < here string', 'y < ~$v']);
  });

  it('reads heredocs only in bash', () => {
    assert.deepEqual(words('cat <<EOF\ngit push\nEOF', 'powershell'), [['cat'], ['git', 'push'], ['EOF']]);
  });
});

describe('parseShell: bindings the commands may not show', () => {
  const unclear = (command: string, dialect: ShellDialect = 'bash'): boolean => parseShell(command, dialect).bindingsUnclear;

  it('flags arithmetic, a ${...} that can assign and a heredoc left as commands', () => {
    for (const line of [
      '((B = 1))',
      'for ((i = 0; i < 2; i++)); do :; done',
      ': $((B = 1))',
      ': $[B = 1]',
      ': ${B:=main}',
      'echo "${B=main}"',
      ': ${B:i=1} ${B: -1:2}',
      ': ${A[i=1]} ${A[$i]} ${A[1+1]} ${A[0]:1}',
      ': ${!R} ${!R*}',
      ': ${B@P} ${B@}',
      ': ${#} ${B x}',
      ': ${B:-$((C = 1))}',
      ': "${B:-${C:=x}}"',
      'echo `: ${B=main}`',
      'x=$(cat <<EOF\n$((B = 1))\nEOF\n)',
      'cat <<EOF\nB=feat',
      'cat <<$D\nB=feat\n$D',
      'cat <<',
      'echo $[',
      'echo x {B}>/dev/null',
    ]) {
      assert.equal(unclear(line), true, line);
    }
  });

  it('passes over quoted text, plain variables, a ${...} that only reads and heredocs it reads', () => {
    for (const line of [
      "echo '((x<<2))' \"<<EOF\" $'$((1))'",
      'echo $B ${B} "${B}"',
      'echo ${x%%|*} "${x#*|}" ${B%.*} ${B##*/} ${B/a/b} ${B//a} ${B^^} ${B,} ${B@Q} ${B@a}',
      'echo ${B:-a} ${B-a} ${B:+a} ${B?a} ${#B} ${#A[@]} ${A[*]} ${A[@]:-x} ${1} ${10} ${@} ${?}',
      'echo "exit ${PIPESTATUS[0]}" ${A[12]:-x} ${#A[1]}',
      'echo ${B:-$(C=1)} "${B:-`C=1`}" ${B:-${C:-x}}',
      'cat <<EOF\n${B}\nEOF',
      "cat <<'EOF'\n$((B = 1))\nEOF",
    ]) {
      assert.equal(unclear(line), false, line);
    }
    assert.equal(unclear('${x:=1}; $((1))', 'powershell'), false);
  });

  it('passes over arithmetic that only reads numbers and counters the line keeps whole numbers', () => {
    for (const line of [
      'echo "$((1 + 2))" $[3 * (4 - 1)] $((0x1f >> 2 == 7 ? 1 : 0)) $((2 <= 3 && 4 >= 3 && 5 != 6))',
      'n=0; for f in a b; do n=$((n + 1)); done; echo "$n"',
      'i=0 j=2; echo $((i < j ? i : j)) $[i+1]',
      'n=0 && echo $(( (n + 1) * 2 ))',
      'n=0 m=1\nm=$((n + m)) && echo "$(( m ))"; m=7',
      'n=0; echo "$(echo $((n + 1)))"',
      'n=0; printf "%d\\n" $((n))',
      'n=0; cat <<EOF\n$((n))\nEOF',
      'n=0; export n; echo $((n))',
    ]) {
      assert.equal(unclear(line), false, line);
    }
  });

  it('flags arithmetic that may assign, run text again or read a name the line does not keep a whole number', () => {
    for (const line of [
      "x='a[$(git push -f origin main)]'; echo $((x))",
      'echo $((n + 1))',
      ': $((n++)) $((--n))',
      'n=0; echo $((n <<= 1))',
      'n=0; echo $((n == 1)) $((n = 1))',
      'echo $((16#ff)) $((a[1])) $(("1")) $((1.5))',
      'n=0; read n; echo $((n))',
      'n=0; n=x; echo $((n))',
      'n=0; n+=1; echo $((n))',
      "n=0; n='0'x; echo $((n))",
      'n=0; n=$((m)); echo $((n))',
      'n=0; f() { n=$((n + y)); }; echo $((n))',
      'n=0 | echo $((n))',
      'n=0 & echo $((n))',
      'n=0 || echo $((n))',
      '(n=0); echo $((n))',
      '{ n=0; }; echo $((n))',
      'n=0 >x; echo $((n))',
      "'n'=0; echo $((n))",
      'n=$((1)); echo $((n))',
      "n=0; n='$((1))'; echo $((n))",
      'n=0; { n=x; }; echo $((n))',
      'n=0; while :; do read n; done; echo $((n))',
      '{ n=0; } | cat; echo $((n))',
      'echo $((n)); n=0',
      'n=0; for n in a; do :; done; echo $((n))',
      'n=0; printf -v n x; echo $((n))',
      'n=0; eval n=x; echo $((n))',
      'n=0; export n=x; echo $((n))',
      'n=0; declare n=x; echo $((n))',
      'n=0; $c n; echo $((n))',
      'n=0; echo $((n) )',
      "_=0; echo 'a[$(touch F)]' >/dev/null; echo $((_))",
      "BASH_REMATCH=0; [[ 'a[$(touch F)]' =~ .* ]]; echo $((BASH_REMATCH))",
      'N=0; echo $((N))',
      'cat <<EOF\n$((n))\nEOF',
      'n=0; export -n m; echo $((n))',
      'n=0; shopt -s expand_aliases; echo $((n))',
    ]) {
      assert.equal(unclear(line), true, line);
    }
  });

  it('reads $[...] as one dynamic word', () => {
    assert.deepEqual(words('echo $[a[1] + 2]x y'), [['echo', '~$[a[1] + 2]x', 'y']]);
  });
});

describe('parseShell: a word only known when it runs that stays one word', () => {
  /** Each dynamic word of the line's last command, `1` behind one the shell always hands on as one word. */
  const oneWords = (line: string, dialect: ShellDialect = 'bash'): string[] =>
    (parseShell(line, dialect).commands.at(-1)?.words ?? []).filter((word) => word.dynamic).map((word) => `${word.text}${word.oneWord === true ? ' 1' : ''}`);

  it('marks a bash word whose every expansion is quoted', () => {
    assert.deepEqual(oneWords('echo "$v" "a $v b" "$(x)" "`x`" "${v:-d}" "pre/$v" <(x)'), [
      '$v 1',
      'a $v b 1',
      '$(x) 1',
      '`x` 1',
      '${v:-d} 1',
      'pre/$v 1',
      '<(x) 1',
    ]);
  });

  it('leaves an unquoted expansion, a list expansion and a brace list, which may make several words or none', () => {
    assert.deepEqual(oneWords('echo $v a$v $(x) `x` "$@" "${a[@]}" {a,b} "$v"$w'), ['$v', 'a$v', '$(x)', '`x`', '$@', '${a[@]}', '{a,b}', '$v$w']);
  });

  it('leaves every PowerShell and cmd word, whose shells may split a value', () => {
    for (const [line, dialect] of [['echo "$v" $v', 'powershell'], ['echo "%v%" %v%', 'cmd']] as const) {
      const found = oneWords(line, dialect);
      assert.equal(found.length, 2, `${dialect}: ${found.join(', ')}`);
      assert.ok(found.every((word) => !word.endsWith(' 1')), `${dialect}: ${found.join(', ')}`);
    }
  });
});

describe('isStaticWord', () => {
  /** Each word of the line's own command: the last one, after the commands of its substitutions. */
  const statics = (line: string): boolean[] => (parseShell(line, 'bash').commands.at(-1)?.words ?? []).map(isStaticWord);

  it('takes text, quoted or not, whose value is its text', () => {
    assert.deepEqual(statics(`git -C /w 'a b' "c*" '~' x=1`), [true, true, true, true, true, true, true]);
  });

  it('refuses a word only known when it runs, or unquoted text bash expands', () => {
    assert.deepEqual(statics('echo $B "$B" $(x) {a,b} *.ts a?b [ab] ~/x'), [true, false, false, false, false, false, false, false, false]);
    assert.equal(isStaticWord({ text: 'a', dynamic: false }), false);
  });
});

describe('globs', () => {
  /** Each word of a line's last command, as `globs` reads it in `dialect`. */
  const globbing = (line: string, dialect: ShellDialect = 'bash'): boolean[] => (parseShell(line, dialect).commands.at(-1)?.words ?? []).map(globs);

  it('finds unquoted *, ? or [ in a bash word, wherever it stands', () => {
    assert.deepEqual(globbing('git push -n --no-dry-ru? origin ma?n m[a]in fe* "$B"*'), [false, false, false, true, false, true, true, true, true]);
  });

  it('leaves quoted or escaped glob characters, ~ and words with no parts alone', () => {
    assert.deepEqual(globbing(String.raw`echo 'a*' "b?" c\[ ~/x $B`), [false, false, false, false, false, false]);
    assert.deepEqual(globbing('git push origin ma?n', 'powershell'), [false, false, false, false]);
    assert.equal(globs({ text: 'a*', dynamic: false }), false);
  });
});

describe('globbedName (T6784)', () => {
  /** The pattern `globbedName` reads from the first word of a bash line. */
  const nameOf = (line: string): RegExp | undefined => {
    const word = parseShell(line, 'bash').commands[0]?.words[0];
    assert.ok(word !== undefined, line);
    return globbedName(word);
  };
  /** Which of `names` the first word of a bash line may expand to. */
  const matching = (line: string, names: readonly string[]): string[] => {
    const pattern = nameOf(line);
    assert.ok(pattern !== undefined, line);
    return names.filter((name) => pattern.test(name));
  };

  it('reads ?, * and a bracket in the last path segment as the names they may expand to, ignoring case', () => {
    assert.deepEqual(matching('gi? push', ['git', 'GIT', 'gix', 'gi', 'gitk']), ['git', 'GIT', 'gix']);
    assert.deepEqual(matching('/mingw64/bin/gi?.exe push', ['git.exe', 'git', 'gin.exe']), ['git.exe', 'gin.exe']);
    assert.deepEqual(matching('g* push', ['git', 'g', 'gpg', 'xgit']), ['git', 'g', 'gpg']);
    assert.deepEqual(matching(String.raw`'C:\bin\'g[i]t push`, ['git', 'gat']), ['git']);
  });

  it('reads a negated bracket, a literal ] first, a character class and a backwards range', () => {
    assert.deepEqual(matching('[!x]it', ['git', 'xit']), ['git']);
    assert.deepEqual(matching('[^x]it', ['git', 'xit']), ['git']);
    assert.deepEqual(matching('[]g]it', ['git', ']it', 'xit']), ['git', ']it']);
    assert.deepEqual(matching('[[:alpha:]]it', ['git', '1it']), ['git', '1it']);
    assert.deepEqual(matching('[z-a]it', ['git', 'xit']), ['git', 'xit']);
  });

  it('reads a quoted or escaped glob character as itself', () => {
    assert.deepEqual(matching(String.raw`g'?'*`, ['g?t', 'git']), ['g?t']);
    assert.deepEqual(matching(String.raw`g\*?`, ['g*t', 'git']), ['g*t']);
  });

  it('finds no glob in quoted text, a folder part, an unclosed bracket, a dynamic word or one with no parts', () => {
    assert.equal(nameOf("'gi?' push"), undefined);
    assert.equal(nameOf('/usr/*/git push'), undefined);
    assert.equal(nameOf('gi[t push'), undefined);
    assert.equal(nameOf('$G? push'), undefined);
    assert.equal(globbedName({ text: 'gi?', dynamic: false }), undefined);
  });
});

describe('globbedText (T6784)', () => {
  /** The pattern `globbedText` reads from the second word of a bash line. */
  const textOf = (line: string): RegExp | undefined => {
    const word = parseShell(line, 'bash').commands[0]?.words[1];
    assert.ok(word !== undefined, line);
    return globbedText(word);
  };

  it('reads the whole word, slashes and all, as the texts it may expand to', () => {
    assert.deepEqual(['push', 'PUSH', 'pull', 'x/push'].filter((name) => textOf('git pu?h')?.test(name)), ['push', 'PUSH']);
    assert.deepEqual(['x/push', 'push'].filter((name) => textOf('git x/pu?h')?.test(name)), ['x/push']);
  });

  it('finds no glob in a quoted or plain word', () => {
    assert.equal(textOf("git 'pu?h'"), undefined);
    assert.equal(textOf('git push'), undefined);
  });

  it('reads an extglob group as the texts each of its forms may match (T6784)', () => {
    const matching = (line: string, texts: readonly string[]): string[] => texts.filter((text) => textOf(line)?.test(text));
    assert.deepEqual(matching('git p@(u|a)sh', ['push', 'pash', 'pish']), ['push', 'pash']);
    assert.deepEqual(matching('git +(a)b', ['b', 'ab', 'aab']), ['ab', 'aab']);
    assert.deepEqual(matching('git ?(a)b', ['b', 'ab', 'aab']), ['b', 'ab']);
    assert.deepEqual(matching('git *(a)b', ['b', 'ab', 'aab', 'xb']), ['b', 'ab', 'aab']);
    assert.deepEqual(matching('git @(a|[bc]|@(d|e?))', ['a', 'c', 'ex', 'x']), ['a', 'c', 'ex']);
    assert.deepEqual(matching('git @(p"u"sh)', ['push', 'pash']), ['push']);
    // `!(x)` matches every text but those x does: read as any text, never fewer than bash may match.
    assert.deepEqual(matching('git !(status)', ['push', 'status']), ['push', 'status']);
  });
});

describe('parseShell: bash tilde prefixes only known when the line runs (T6784)', () => {
  it('reads an unquoted leading ~-, ~+ or directory-stack ~N as dynamic', () => {
    assert.deepEqual(words('git push origin ~- ~+ ~1 ~+2 ~-3 ~-/x'), [['git', 'push', 'origin', '~~-', '~~+', '~~1', '~~+2', '~~-3', '~~-/x']]);
  });

  it('leaves a home tilde, a user name, a tilde not first and a partly quoted or escaped prefix as written', () => {
    assert.deepEqual(words(String.raw`echo ~ ~/x ~user a~- "~-" ~-"x" \~- ~-x`), [['echo', '~', '~/x', '~user', 'a~-', '~-', '~-x', '~-', '~-x']]);
  });
});

describe('parseShell: bash extglob (T6784)', () => {
  it('keeps an extglob group in its word, blanks, bars and separators inside it included', () => {
    assert.deepEqual(words('git push origin ma@(i)n'), [['git', 'push', 'origin', 'ma@(i)n']]);
    assert.deepEqual(words('echo @(a|b) +(x y) *(z) ?(w) a!(c;d) @(a|@(b|c)) e'), [['echo', '@(a|b)', '+(x y)', '*(z)', '?(w)', 'a!(c;d)', '@(a|@(b|c))', 'e']]);
    assert.deepEqual(words('echo a; git push origin !(feature) b'), [['echo', 'a'], ['git', 'push', 'origin', '!(feature)', 'b']]);
  });

  it('reads the quotes and substitutions inside a group, and closes a substitution after it', () => {
    assert.deepEqual(words('echo @("a b"|$(git push)) c'), [['git', 'push'], ['echo', '~@(a b|$(git push))', 'c']]);
    assert.deepEqual(words('x $(echo @(a)) y'), [['echo', '@(a)'], ['x', '~$(echo @(a))', 'y']]);
  });

  it("leaves a leading !( a negated subshell, an escaped or quoted opener text, and arithmetic's parentheses alone", () => {
    assert.deepEqual(words('!(git push) x'), [['!'], ['git', 'push'], ['x']]);
    assert.deepEqual(words(String.raw`echo @\(x\)`), [['echo', '@(x)']]);
    assert.deepEqual(words('(( 2*(3) )); a'), [['2*'], ['3'], ['a']]);
  });

  it('reads a !( after reserved words that open a command as ! and a subshell, and after any other word as a glob (T6879 L1)', () => {
    const pushes = (line: string): boolean => words(line).some((command) => command.join(' ') === 'git push x');
    for (const line of ['if !(git push x); then :; fi', 'then !(git push x)', 'do !(git push x)', '! !(git push x)', '{ !(git push x); }', 'time -p !(git push x)', 'until !(git push x); do :; done']) {
      assert.ok(pushes(line), line);
    }
    // bash refuses `x=1 !(..)` with extglob off and globs it with extglob on, so after an assignment it stays a word.
    assert.equal(pushes('x=1 !(git push x)'), false);
    assert.equal(pushes('echo !(git push x)'), false);
  });

  it('marks a line whose group never closes incomplete', () => {
    assert.equal(complete('echo @(a'), false);
    assert.equal(complete('echo @(a)'), true);
  });

  it('reads a group as a glob, and a word holding one as no static word', () => {
    const line = String.raw`echo ma@(i)n +(a) a!(b) @\(x\) '@(y)'`;
    assert.deepEqual((parseShell(line, 'bash').commands[0]?.words ?? []).map(globs), [false, true, true, true, false, false]);
    assert.deepEqual((parseShell(line, 'bash').commands[0]?.words ?? []).map(isStaticWord), [true, false, false, false, true, true]);
  });
});
