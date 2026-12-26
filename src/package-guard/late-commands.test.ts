import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { programsOf } from './programs.ts';

/** The programs `line` starts that may run later than they stand; a word at a loop's head may read as one. */
function late(line: string, dialect: ShellDialect = 'bash'): string {
  const runs = programsOf(line, { cwd: resolve('/', 'work'), home: resolve('/', 'u'), dialect });
  return runs.filter((run) => run.late).map((run) => run.name).join(' ');
}

function expectLate(rows: readonly (readonly [line: string, expected: string])[], dialect?: ShellDialect): void {
  assert.deepEqual(rows.map(([line]) => [line, late(line, dialect)]), rows);
}

describe('lateCommands', () => {
  it('marks what a loop holds, its condition too, not what stands around it', () => {
    expectLate([
      ['x; for i in 1 2; do a; b; done; c', 'a b'],
      ['for ((i = 0; i < 2; i++)); do a; done; c', 'i i i++ a'],
      ['x; while a; do b; done; c', 'a b'],
      ['until a\ndo b\ndone\nc', 'a b'],
      ['select i in 1 2; do a; done; c', 'a'],
      ['while x=$(a); do b; done; c', 'a b'],
      ['if x; then while a; do b; done; fi; c', 'a b'],
      ['time while a; do b; done; c', 'while b'],
      ['for i in 1; do while a; do b; done; c; done; d', 'a b c'],
      ["bash -c 'while a; do b; done; c'; d", 'a b'],
    ]);
  });

  it('marks all to the end when a loop has no end it can see', () => {
    expectLate([['while a; do b; c', 'a b c']]);
  });

  it('marks what a function holds and its name before the brackets, read as a program, not what follows it', () => {
    expectLate([
      ['f() { a; b; }; c', 'f a b'],
      ['function f { a; }; c', 'a'],
      ['function f() { a; }\nc', 'a'],
      ['if x; then f() { a; }; fi; c', 'f a'],
    ]);
  });

  it('marks all to the end when a deferred block opens with no brace', () => {
    expectLate([
      ['f() ( a ); c', 'f a c'],
      ['coproc a; c', 'a c'],
    ]);
  });

  it('marks all up to the last list that runs in the background', () => {
    expectLate([
      ['a & b', 'a'],
      ['a & b & c', 'a b'],
      ['a && b & c', 'a b'],
      ['( a ) & b', 'a'],
      ['{ a; } & b', 'a'],
      ["bash -c 'a' & b", 'a'],
      ['a && b || c; d |& e 2>&1', ''],
    ]);
  });

  it("marks a trap's handler, not what follows it", () => {
    expectLate([
      ["trap 'a' EXIT; b", 'a'],
      ["bash -c \"trap 'a' EXIT; b\"", 'a'],
    ]);
  });

  it('marks the loops and the blocks PowerShell runs later', () => {
    expectLate([
      ['x; foreach ($i in 1, 2) { a; b }; c', 'a b'],
      ['For ($i = 0; $i -lt 2; $i++) { a }; c', '0 a'],
      ['while (a) { b }; c', 'a b'],
      ['do { a } while (b); c', 'a b'],
      ['do { a } until (b); c', 'a b'],
      ['$r = foreach ($i in 1, 2) { a }; c', 'a'],
      ['x | ForEach-Object { a; b }; c', 'a b foreach-object'],
      ['x | % { a } | % { b }; c', 'a % b %'],
      ['x | foreach { a }; c', 'a'],
      ['function f { a }; b', 'a'],
      ['Trap { a }; b', 'a'],
      ['a; b', ''],
    ], 'powershell');
  });

  it("marks the rest of the line after cmd's for, and nothing else there, whose & runs commands in turn", () => {
    expectLate([
      ['a & b', ''],
      ['x & for %i in (1 2) do a & b', '1 a b'],
      ['if exist x for %i in (1 2) do (a & b)', '1 a b'],
    ], 'cmd');
  });
});
