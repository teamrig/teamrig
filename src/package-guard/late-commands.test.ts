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

  it('marks a block PowerShell keeps, hands to a command or runs per value, not one it runs in place', () => {
    expectLate([
      ['$b = { a; b }; c; & $b', 'a b'],
      ['[scriptblock]$b = { a }; c', 'a'],
      ['$x.ForEach({ a }); c', 'a'],
      ['(1, 2).ForEach({ a }); c', 'a'],
      ['$h = @{ k = { a } }; c', 'a'],
      ['Invoke-Command -ScriptBlock { a; b }; c', 'a b'],
      ['switch (1, 2) { 1 { a } default { b } }; c', '1 a b 1'],
      ['if (a) { b } else { c }; d', ''],
      ['try { a } catch { b } finally { c }; d', ''],
      ['& { a; b }; c', ''],
      ['. { a }; c', ''],
      ['x (a); y $(b); z "$(c) ${env:X}"; $r = (d); w @{ k = (e) }', ''],
    ], 'powershell');
  });

  it('marks what a process substitution runs beside the command that holds it, not a plain substitution', () => {
    expectLate([
      ['x <(a; b); c', 'a b'],
      ['x > >(a); c', 'a'],
      ['x "$(a)" $(b) > "$(c)"; d', ''],
      ['x 2>&1 | y; (a); b', ''],
    ]);
  });

  it("marks the rest of the line after cmd's for, and nothing else there, whose & runs commands in turn", () => {
    expectLate([
      ['a & b', ''],
      ['x & for %i in (1 2) do a & b', '1 a b'],
      ['if exist x for %i in (1 2) do (a & b)', '1 a b'],
    ], 'cmd');
  });

  it('marks what PowerShell runs per value, in a job or on an event, not what follows it', () => {
    expectLate([
      ['x | Where-Object { a }; c', 'a where-object'],
      ['x | where { a }; c', 'a where'],
      ['x | ? { a }; c', 'a ?'],
      ['Start-Job { a }; c', 'a start-job'],
      ['$j = Start-Job -ScriptBlock { a; b }; c', 'a b start-job'],
      ['sajb { a }; c', 'a sajb'],
      ['Start-ThreadJob { a }; c', 'a start-threadjob'],
      ['Register-ObjectEvent $w Changed -Action { a }; c', 'a register-objectevent'],
      ['Register-EngineEvent PowerShell.Exiting -Action { a }; c', 'a register-engineevent'],
    ], 'powershell');
  });
});

describe('programs started by one that may run them again or not wait for them', () => {
  it('marks what a launcher may run more than once', () => {
    expectLate([
      ['x | xargs a; c', 'a'],
      ["x | xargs -n1 sh -c 'a; b'; c", 'a b'],
      ['x | entr a; c', 'a'],
      ["x | entr -s 'a; b'; c", 'a b'],
      ['find . -exec a {} \\; ; c', 'a'],
      ['find . -execdir a {} + ; c', 'a'],
      ['find . -ok a {} \\; ; c', 'a'],
      ['find . -okdir a {} \\; ; c', 'a'],
    ]);
  });

  it('marks what a launcher may not wait for, also with an option that makes it wait, which is not read', () => {
    expectLate([
      ['setsid a; c', 'a'],
      ["setsid sh -c 'a'; c", 'a'],
      ['nohup setsid a; c', 'a'],
      ['systemd-run a; c', 'a'],
      ['sudo -b a; c', 'a'],
      ['sudo -nb a; c', 'a'],
      ['sudo --background a; c', 'a'],
      ['teamrig queue --what x --detach -- a b; c', 'a'],
      ['setsid -w a; setsid --wait b; systemd-run --wait d; systemd-run --scope e', 'a b d e'],
    ]);
  });

  it('marks what PowerShell starts and may not wait for', () => {
    expectLate([
      ['Start-Process a; c', 'a'],
      ['Start-Process -FilePath a -ArgumentList b; c', 'a'],
      ["[Diagnostics.Process]::Start('a', 'b'); c", 'a'],
    ], 'powershell');
  });

  it("marks what cmd's start may not wait for", () => {
    expectLate([
      ['start a & c', 'a'],
      ['start "" /b a & c', 'a'],
    ], 'cmd');
  });

  it('marks what a package runner may start once per package', () => {
    expectLate([
      ['npm exec --workspaces -- a; c', 'a'],
      ['npm exec -ws -- a; c', 'a'],
      ['npm exec -w x -w y -- a; c', 'a'],
      ['npm exec --workspace=x -- a; c', 'a'],
      ['npx --workspaces a; c', 'a'],
      ['pnpm -r exec a; c', 'a'],
      ['pnpm --recursive exec a; c', 'a'],
      ['pnpm --filter x exec a; c', 'a'],
      ['pnpm -F x exec a; c', 'a'],
    ]);
  });

  it('marks nothing a launcher runs once and waits for', () => {
    const once = [
      ...['nohup a', 'timeout 5 a', 'env X=1 a', 'time a', 'nice -n 5 a', 'command a', 'exec a', 'stdbuf -oL a', 'flock /x a', "sh -c 'a'", 'eval a'],
      ...['sudo a', 'sudo -u b a', 'sudo -E a', 'find . -name a', 'teamrig queue --what x -- a b', 'npm exec -- a', 'npx a', 'pnpm exec a'],
    ];
    expectLate(once.map((line) => [`${line}; c`, '']));
    expectLate([['Start-Process -Wait a; c', ''], ['Start-Process a -ArgumentList b -Wait; c', ''], ['a; c', '']], 'powershell');
    expectLate([['start /wait a & c', ''], ['start "" /b /WAIT a & c', '']], 'cmd');
  });
});
