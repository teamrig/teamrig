import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { processStartWords } from './process-start.ts';
import type { ShellWord } from './tokenizer.ts';

/** The words a `[Diagnostics.Process]::Start` call with this argument list starts, a dynamic one marked `~`. */
function started(group: string, head = '[Diagnostics.Process]::Start'): string[] | undefined {
  const words: ShellWord[] = [
    { text: head, dynamic: false },
    { text: group, dynamic: true },
  ];
  return processStartWords(words)?.map((word) => (word.dynamic ? `~${word.text}` : word.text));
}

describe('processStartWords', () => {
  it('reads the program and its argument string, split on spaces and tabs as the program splits it (T2018)', () => {
    assert.deepEqual(started('("git", "push --force\torigin  main")'), ['git', 'push', '--force', 'origin', 'main']);
    assert.deepEqual(started("('C:\\Program Files\\Git\\cmd\\git.exe', 'push')"), ['C:\\Program Files\\Git\\cmd\\git.exe', 'push']);
    assert.deepEqual(started("('git', 'commit -m ''a, (b)''')"), ['git', 'commit', '-m', "'a,", "(b)'"]);
    assert.deepEqual(started('("notepad")', '[System.Diagnostics.Process]::Start'), ['notepad']);
  });

  it('reads an array of arguments one word each (T2018)', () => {
    assert.deepEqual(started('("git", ("push", "-f"))'), ['git', 'push', '-f']);
    assert.deepEqual(started('("git", @("push", $branch))'), ['git', 'push', '~$branch']);
    assert.deepEqual(started("('git', @('add', 'C:\\work\\a.txt'))"), ['git', 'add', 'C:\\work\\a.txt']);
  });

  it('keeps an argument the program splits by its own quote rules as one dynamic word, so the guards ask (T2018)', () => {
    assert.deepEqual(started('(\'git\', \'push origin "main"\')'), ['git', '~push origin "main"']);
    assert.deepEqual(started('(\'git\', \'push --force origin "ma"in\')'), ['git', '~push --force origin "ma"in']);
    assert.deepEqual(started('(\'git\', \'push origin \\"main\\"\')'), ['git', '~push origin \\"main\\"']);
    assert.deepEqual(started("('git', @('push', 'origin main'))"), ['git', 'push', '~origin main']);
    assert.deepEqual(started('(\'git\', @(\'push\', \'"main"\'))'), ['git', 'push', '~"main"']);
    assert.deepEqual(started("('git', 'add C:\\work\\a.txt')"), ['git', 'add', 'C:\\work\\a.txt']);
  });

  it('keeps what is only known when it runs as one dynamic word, so the guards ask about it (T2018)', () => {
    assert.deepEqual(started('($psi)'), ['~$psi']);
    assert.deepEqual(started('("$git", "push")'), ['~"$git"', 'push']);
    assert.deepEqual(started('("git", "push `"x`" $(Get-Branch)")'), ['git', '~"push `"x`" $(Get-Branch)"']);
    assert.deepEqual(started('("git", $args)'), ['git', '~$args']);
  });

  it('takes no arguments from the overload that names a user, and none from an empty call (T2018)', () => {
    assert.deepEqual(started('("git", "admin", $password, "corp")'), ['git']);
    assert.deepEqual(started('("git", "push", "admin", $password, "corp")'), ['git', 'push']);
    assert.deepEqual(started('()'), []);
    assert.deepEqual(started('("git", "push"'), ['git', 'push'], 'a call that never closes reads to the end');
  });

  it('reads no other command (T2018)', () => {
    assert.equal(started('("git")', '[Diagnostics.Process]::GetProcesses'), undefined);
    assert.equal(started('("git")', '[Diagnostics.ProcessStartInfo]::new'), undefined);
    assert.equal(processStartWords([{ text: '[Diagnostics.Process]::Start', dynamic: false }]), undefined);
    assert.equal(processStartWords([{ text: '[Diagnostics.Process]::Start', dynamic: false }, { text: '.Invoke()', dynamic: false }]), undefined);
    assert.equal(processStartWords([{ text: '$start', dynamic: true }, { text: '("git")', dynamic: true }]), undefined);
  });
});
