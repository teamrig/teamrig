import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './launchers.ts';
import { perlCodeOf, readPerl, type PerlReading } from './perl-code.ts';
import { parseShell } from './tokenizer.ts';

function expectReadings(reading: PerlReading, codes: readonly string[]): void {
  for (const code of codes) {
    assert.equal(readPerl(code), reading, code);
  }
}

/** The reading of the perl call a bash line runs, or undefined when it holds no inline code. */
function readingOf(line: string): PerlReading | undefined {
  const command = parseShell(line, 'bash').commands.at(-1);
  assert.ok(command !== undefined, line);
  const launched = launch(command.words, 'bash');
  assert.equal(launched.kind, 'program', line);
  return launched.kind === 'program' ? perlCodeOf(launched, command.stdin)?.reading : undefined;
}

describe('readPerl', () => {
  it('reads backticks in strings, patterns, quoted bodies and comments as text', () => {
    expectReadings('none', [
      'print if /x/',
      's/a/b/g',
      's{`x`}{`y`}g',
      's/`x`/`y`/; tr/a-z/A-Z/; y/a/b/',
      'print q{`x`}, qw(`a` `b`)',
      'my $s = "`x`"; print $s',
      "print '`x`'",
      '# `x`\nprint 1',
      'print $1 while /`(x[^`]+)`/g',
      'print "$1\\n" while /`(.*?)`/g',
      'print $_ =~ m{a/`b`}',
      's/\\$\\{x\\}/y/',
      's|`a$|"$1\\t$&`"|',
      's!`(?:a|b$)`(?=c)!d!',
      'say for 1..3',
      'print join(",", sort keys %h)',
      'print 10 % 3, 2**3, $a && $b',
      '$_ = uc; print $F[0], $h{a}, "a" x 3',
      '$h{a}++; $x[0]++; $n{$_}--; print "`x`"',
      'print $h{s}, $a[-1], $a[$i + 1]',
      'print "$.: $_" if $. == 3',
      'print "`$x`$y, $x-1 @F; a\\@b \\$5 @ 5$"',
      'while (<STDIN>) { print } chomp(my $m = <STDIN>)',
      'print STDERR "x"',
      'my %h = (s => 1, y => 2); print 1 / 2 / 3, $x + 1',
      '$x++ / 2; $x-- / 2; ++$x; --$x; m/`x`/',
      'print 1x3, 1.5 / 2, q{`x`}',
      's/`x`/y/gi, tr/a/b/cd / 2, /`x`/ms',
      'print 2 ** 3 / 2, 7 % 3 / 2, f => q{`x`}',
      'print unless /`x`/ or $seen{$_}++',
      'my ($a, $b) = split /,/; print "$a$b" if $a > 1',
      'if (/`x`/) { s/a/b/ } elsif ($x eq q{`y`}) { next } else { print STDERR "z\\n" }',
      'for my $i (1..3) { print "`$i`" } for ($i = 0; $i < 3; $i++) { $n += $i }',
      'print grep { /`x`/ } map { lc } @F; END { print sort { $a <=> $b } @n }',
      '1 while s/(\\d)(\\d{3})/$1,$2/',
    ]);
  });

  it('finds what runs a command, loads code or reaches what it cannot see', () => {
    expectReadings('runs', [
      'print `x`',
      'system("x")',
      'exec "x"',
      'print qx{x}',
      'open(F, "x |")',
      'eval "x"',
      'require X',
      'use X',
      'do "x.pl"',
      '@ARGV = ("x |"); print while <>',
      '$SIG{INT} = "x"',
      'print ARGV',
    ]);
  });

  it('cannot tell code that reaches what it cannot see', () => {
    expectReadings('unknown', [
      'print CORE::system("x")',
      '&$f()',
      '&f',
      '$f->()',
      '$o->$m',
      '$o->m',
      'X->new("x |")',
      'STDIN->open("x |")',
      '@{"x"} = 1',
      '${\\ 1}',
      '*{"x"} = 1',
      'print @$x',
      'print $$x',
      '@ {"x"} = 1',
      'print & $f',
      'print <>',
      'print f 1',
    ]);
  });

  it('cannot tell an arrow or a subscript after a subscript, which may take a variable name from a string', () => {
    expectReadings('unknown', [
      '$x = "ARGV"; $x->[0] = "echo `x`|"; $y = <$x>',
      'BEGIN { $x = "ARGV"; $x->[0] = "echo `x`|" }',
      "BEGIN { $x = 'ARGV'; $x->[0] = 'echo `x`|' }",
      '$x = "main::ARGV"; $x->[0] = "echo `x`|"; $y = <$x>',
      '$x = "ARG" . "V"; $x->[0] = q{echo `x`|}; $y = <$x>',
      '$x = "main::"; $x->{b} = $x->{ARGV}; $b[0] = "echo `x`|"',
      '$x = "SIG"; $x->{__WARN__} = "CORE::system"; warn "x"',
      '$h{a} = "ARGV"; $h{a}[0] = "echo `x`|"',
      '$a[0]{b} = "`x`"',
      '$x->{k} = "`x`"',
      '$h{a}{b}++; print "`x`"',
      '$a[0][1]++; print "`x`"',
    ]);
  });

  it('cannot tell a line read from a handle in a variable, which may be named by a string such as ARGV', () => {
    expectReadings('unknown', [
      '$x = "ARGV"; print <$x>',
      '$x = "ARGV"; $y = <$x>',
      "$x = 'ARGV'; ($y) = <$x>",
      'my $l = <$fh>',
    ]);
  });

  it('cannot tell where perl may read code in a string or a pattern', () => {
    expectReadings('unknown', [
      's/x/`y`/e',
      'print "@{[ `x` ]}"',
      'print "${\\ `x`}"',
      'print "$h{`x`}"',
      '/(?{ `x` })/',
      '/(??{ `x` })/',
      '/(*{ `x` })/',
      '/(**{ `x` })/',
      'm(\\(?{ `x` })',
      // A name perl takes from a punctuation character or a caret, then a subscript.
      'print "$^][`x`]"',
      'print "$^^[`x`]"',
      'print "$^?{`x`}"',
      'print "$^\\[`x`]"',
      'print "@^[[`x`]"',
      '/a$^^{`x`}/',
      'print "$\\[`x`]"',
      'print "$\\{`x`}"',
      'print "@\\[`x`]"',
      'print "$::x[`x`]"',
      'print "$x::y[`x`]"',
      // An escape that perl drops, or that takes the next character whatever it is.
      'print qq{$x\\{`x`\\}}',
      'print qq[$x\\[`x`\\]]',
      'print "\\c\\$x[`x`]"',
      'print "\\N{U+24}x[`x`]"',
      'print "\\Q$x"',
    ]);
  });

  it('cannot tell a token that perl reads two ways, or one it does not know', () => {
    expectReadings('unknown', [
      'print <<EOF',
      'print STDERR /x/',
      'print -s "f"',
      'sub s { 1 }',
      "print 'x",
      's/x/',
      '=pod\n`x`',
      "print Foo'bar",
      "$x'y; print 'z'",
      "$o->m'x",
      'print length < 3',
      'print time </x/ > 1',
      'print <*.c>',
      'print <$h{x}>',
      'print <a\\>b>',
      'print % # "\n1; # "',
      '1; * # "\n1; # "',
      'f %% 2',
      'f ** 2',
      'print 1 ? $a:/"/.`x`./"/',
      'print $1x/"/,`x`,/"/',
      'my $y = $x x3./1 . `x` . 1/1',
      'print 1 %%s/ . `x` /1',
      'print ** / `x` /1',
      'print ** <q>">.`x`.q>">',
      'print q(1)x<q/>,`x` / //>1',
      'y/a/b/x<q/>,`x` / //>1',
      'print /a/lt',
      's/a/b/z',
      'print A:: /1/',
      '::/1 . `x` /1',
      'print ::q/1 . `x` /1',
      'print time x3./1/',
      'print $#++ /"/ . `x` . /"/',
      "print $'q/1 . `x` /1",
      'print A::B:: / 1',
      'x / 1',
      'say / 1',
      'print $fh /x/',
      'print($fh /"/,`x`,/"/)',
      'print(($fh /"/,`x`,/"/))',
      '$h{a}++ / 1',
      'print $x // q/`x`/',
      'print ?`x`?',
      'print "a" }{ print 1',
      '($x',
      '$x)',
      // A caret or punctuation variable whose name is read as an opener or an operator.
      '$^[ /1; `x`; #/',
      '$^? /1; `x`; #/',
      '$^^ /1; `x`; #/',
      '$^\\ /1; `x`; #/',
      '@^[ /1; `x`; #/',
      '$; /1; `x`; #/',
      // A prototype, and a name after a comment.
      'sub BEGIN(#){`x`}',
      '(sub (#){`x`})->()',
      '(sub :prototype(#){`x`})->()',
      'sub #c\nq; `x`; #;',
      'package #c\nq; `x`; #;',
      'format =\n`x`\n.',
      'q: `x`; #:',
      'm#`x`#',
      's{a} {`x`}',
    ]);
  });
});

describe('perlCodeOf', () => {
  it('cannot tell modulo or multiply after a bare word or a subscript from a sigil', () => {
    expectReadings('unknown', [
      'print time % `x #`',
      'print time *`x #`',
      'print wantarray % `x #`',
      'print __LINE__ %`x #`',
      'print __FILE__ %`x #`',
      'print $x{a} %`x #`',
      'print $a->{x} *`x #`',
      'print %`x #`',
      'print *`x #`',
    ]);
  });

  it('reads a subscript after a punctuation or caret variable in a string or pattern as code', () => {
    expectReadings('unknown', [
      'print "$-[`x`]"',
      'print "$+[`x`]"',
      'print "$+{`x`}"',
      'print "$-{`x`}"',
      'print "$![`x`]"',
      'print "$$[`x`]"',
      'print "$&[`x`]"',
      'print "@-[`x`]"',
      'print "$^W[`x`]"',
      'print "$;[`x`]"',
      'print "$,[`x`]"',
      'print "$.[`x`]"',
      'print "$/[`x`]"',
      'print "$-->[`x`]"',
      'print qq{$-[`x`]}',
      'print if /$+{`x`}/',
      'say "$x->@[`x`]"',
      'say qq{$x->@[`x`]}',
      'say "$x->%{`x`}"',
      'print if /$x->@[`x`]/',
      'print "$x\'y[`x`]"',
      'print qq{$x\'y[`x`]}',
    ]);
  });

  it('reads every -e and -E word of a perl call as one program', () => {
    assert.equal(readingOf("perl -ne 'print if /`x`/' f"), 'none');
    assert.equal(readingOf("perl -e '# `x`' -e 'print 1'"), 'none');
    assert.equal(readingOf("/usr/bin/perl -lE 'say q{`x`}'"), 'none');
    assert.equal(readingOf("perl -F, -lane 'print $F[0]' f"), 'none');
    assert.equal(readingOf("perl -i.bak -0777 -pe 's/`x`/y/' f"), 'none');
    assert.equal(readingOf("perl -e 'print 1;' -e 'print `x`'"), 'runs');
    assert.equal(readingOf("perl <<'EOF'\nprint `x`\nEOF"), 'runs');
    assert.equal(readingOf("perl x.pl '`x`'"), undefined);
    assert.equal(readingOf("ruby -e 'puts 1'"), undefined);
  });

  it('cannot tell when an option or variable loads other code, or a word may be no code at all', () => {
    for (const line of [
      "perl -Mx -e 'print 1'",
      "perl -d -e 'print 1'",
      "perl -e 'print 1' -mx",
      "PERL5OPT=-Mx perl -e 'print 1'",
      "perl -pie 'print 1' f",
      "perl -F/x/ -ane 'print 1' f",
      "perl -se 'print 1' -- -x=1",
      "perl -ee 'print 1' f",
      "perl -e 1 f -e 'print 1'",
      "perl -e 1 -- -e 'print 1'",
      'perl -e "print $X"',
    ]) {
      assert.equal(readingOf(line), 'unknown', line);
    }
  });

  it('reads a long run of record-end digits in bounded time, as an option it does not know', () => {
    const started = performance.now();
    assert.equal(readingOf(`perl -${'0'.repeat(64)}x -e 'print 1'`), 'unknown');
    assert.equal(readingOf(`perl -${'0'.repeat(5)} -e 'print 1'`), 'unknown');
    assert.equal(readingOf("perl -00 -ne 'print 1' f"), 'none');
    assert.equal(readingOf(`perl -0${'0'.repeat(30)}! -e 'print 1'`), 'unknown');
    assert.ok(performance.now() - started < 1000, 'took too long');
  });
});
