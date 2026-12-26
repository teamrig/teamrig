import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { credentialWriteFindings, scriptCredentialWriteFindings } from './credential-writes.ts';

/** How the guard names each store write in `line`, read in `dialect`. */
function writes(line: string, dialect: ShellDialect = 'bash'): string[] {
  const runs = runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
  return credentialWriteFindings(line, runs).map((finding) => (finding.kind === 'store-write' ? finding.via : finding.kind));
}

describe('credentialWriteFindings (T6681)', () => {
  it('finds each command that adds, replaces or deletes a store entry, wherever its options stand', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['git credential approve < c.txt', 'git credential approve/reject'],
      ["printf 'host=github.com\\n' | git -C C:/w credential reject", 'git credential approve/reject'],
      ['git credential-manager store < c.txt', 'git credential-<helper> store/erase'],
      ['git credential-manager erase', 'git credential-<helper> store/erase'],
      ['C:/Git/mingw64/bin/git-credential-manager.exe erase', 'git-credential-<helper> store/erase'],
      ['gh auth logout --hostname github.com', 'gh auth login/logout'],
      ['gh auth login --with-token < t.txt', 'gh auth login/logout'],
      ['security add-generic-password -s svc -a me -w', 'security add-/delete-*-password'],
      ['security delete-internet-password -s github.com', 'security add-/delete-*-password'],
      ['security delete-keychain k.keychain', 'security add-/delete-*-password'],
      ['secret-tool store --label=x service svc', 'secret-tool store/clear'],
      ['secret-tool clear service svc', 'secret-tool store/clear'],
      ['cmdkey /add:host /user:me /pass:x', 'cmdkey /add, /generic or /delete'],
      ['cmdkey /generic:git:https://github.com /user:me', 'cmdkey /add, /generic or /delete'],
      ['cmdkey /delete:some-key', 'cmdkey /add, /generic or /delete'],
      ['vaultcmd /addcreds:"Windows Credentials" /credtype:x /identity:me /authenticator:x', 'vaultcmd /addcreds or /deletecreds'],
      ['vaultcmd /deletecreds:"Windows Credentials" /credtype:x /identity:me', 'vaultcmd /addcreds or /deletecreds'],
      ['keyring set svc user', 'keyring set/del'],
      ['keyring del svc user', 'keyring set/del'],
    ];
    for (const [line, via] of cases) {
      assert.deepEqual(writes(line), [via], line);
    }
    assert.deepEqual(writes('Set-Secret -Name gh -Secret $s', 'powershell'), ['Set-Secret/Remove-Secret']);
    assert.deepEqual(writes('Remove-Secret -Name gh', 'powershell'), ['Set-Secret/Remove-Secret']);
  });

  it('finds a write whose entry name or subcommand is only known when the line runs, as it names no key it could be told from', () => {
    assert.deepEqual(writes('N=some-key; cmdkey /delete:$N'), ['cmdkey /add, /generic or /delete']);
    assert.deepEqual(writes('cmdkey $SWITCH'), ['cmdkey /add, /generic or /delete']);
    assert.deepEqual(writes('cmdkey "/delete:$name"', 'powershell'), ['cmdkey /add, /generic or /delete']);
    assert.deepEqual(writes('security $op -s svc'), ['security <a word only known when it runs>']);
    assert.deepEqual(writes('vaultcmd "$OP"'), ['vaultcmd <a word only known when it runs>']);
    assert.deepEqual(writes('git credential $VERB < c.txt'), ['git credential <a word only known when it runs>']);
    assert.deepEqual(writes('gh auth $(echo logout)'), ['gh auth <a word only known when it runs>']);
  });

  it('finds a write whose deciding word a launcher adds, as xargs and find -exec do (T7102)', () => {
    const unknown = '<a word only known when it runs>';
    const cases: readonly (readonly [string, string])[] = [
      ['echo x | xargs security', `security ${unknown}`],
      ['echo x | xargs secret-tool', `secret-tool ${unknown}`],
      ['echo x | xargs git-credential-manager', `git-credential-manager ${unknown}`],
      ['find . -exec security {} \\;', `security ${unknown}`],
      ['echo x | xargs cmdkey', `cmdkey ${unknown}`],
      ['echo x | xargs git', `git ${unknown}`],
      ['echo x | xargs git -C d', `git ${unknown}`],
      ['echo x | xargs git $SUB', `git ${unknown}`],
      ['xargs -I{} git {} approve', `git ${unknown}`],
      ['echo x | xargs git credential', `git credential ${unknown}`],
      ['echo x | xargs git -C d credential', `git credential ${unknown}`],
      ['echo x | xargs git credential-manager', `git credential-manager ${unknown}`],
      ['xargs -I% git credential %', `git credential ${unknown}`],
      ['echo x | xargs gh', `gh ${unknown}`],
      ['echo x | xargs gh auth', `gh auth ${unknown}`],
      ['find . -exec gh auth {} +', `gh auth ${unknown}`],
    ];
    for (const [line, via] of cases) {
      assert.deepEqual(writes(line), [via], line);
    }
  });

  it('lets a launcher add words to a git or gh subcommand that writes no store (T7102)', () => {
    for (const line of [
      'git ls-files | xargs git add',
      'git ls-files | xargs git grep credential',
      'xargs -I{} git -C {} status',
      'find . -exec git log -- {} \\;',
      'xargs gh pr view',
      'xargs -I{} gh pr view {}',
    ]) {
      assert.deepEqual(writes(line), [], line);
    }
  });

  it('finds a store write API anywhere in the line, inline code and PowerShell types too', () => {
    const cases: readonly (readonly [string, string, ShellDialect])[] = [
      ['Add-Type -MemberDefinition "[DllImport(\\"advapi32\\")] public static extern bool CredWriteW(...)"', 'CredWrite/CredDelete', 'powershell'],
      ['[CredMan]::CredDelete("some-key", 1, 0)', 'CredWrite/CredDelete', 'powershell'],
      ['Remove-StoredCredential -Target x', 'New-/Remove-StoredCredential', 'powershell'],
      ['New-StoredCredential -Target x -UserName me -Password p', 'New-/Remove-StoredCredential', 'powershell'],
      ['python -c "import keyring; keyring.delete_password(\'svc\', \'me\')"', 'keyring.set_password/delete_password', 'bash'],
    ];
    for (const [line, via, dialect] of cases) {
      assert.deepEqual(writes(line, dialect), [via], line);
    }
  });

  it('lets a line that only lists or searches files name a store write API, which loads no code to call it', () => {
    for (const line of ['grep -rn CredWrite src', 'grep -rn "keyring.set_password" src', 'ls CredDelete']) {
      assert.deepEqual(writes(line), [], line);
    }
  });

  it('lets the lines that write no store pass: reads, listings, other subcommands and teamrig own helper', () => {
    for (const line of [
      'cmdkey /list',
      'cmdkey /list:git:https://github.com',
      'gh auth status',
      'git credential fill < req.txt',
      'git credential-manager get',
      'teamrig git-credential store',
      'teamrig git-credential erase',
      'security find-generic-password -s svc',
      'secret-tool lookup service svc',
      'keyring get svc user',
      'echo cmdkey /delete:x',
      'git commit -m "gh auth logout"',
    ]) {
      assert.deepEqual(writes(line), [], line);
    }
    assert.deepEqual(writes('Get-Secret -Name gh', 'powershell'), []);
  });

  it('names each write once, the commands before the APIs', () => {
    assert.deepEqual(writes('cmdkey /delete:a && cmdkey /delete:b && python -c "import keyring; keyring.set_password(1, 2, 3)"'), [
      'cmdkey /add, /generic or /delete',
      'keyring.set_password/delete_password',
    ]);
  });

  it('reads a long line in time in proportion to it', () => {
    const lineOf = (copies: number) => {
      const line = `gh ${'gh git git-credential-x security secret-tool cmdkey vaultcmd keyring credential auth '.repeat(copies)}x`;
      return { line, runs: runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' }) };
    };
    assertGrowsLinearly('a long line of store programs', lineOf, ({ line, runs }) => credentialWriteFindings(line, runs), {
      base: 1_250,
    });
  });
});

describe('scriptCredentialWriteFindings (T6681)', () => {
  it('finds each store write command and API a script holds as text, named with the script', () => {
    const cases: readonly (readonly [string, string])[] = [
      ["execSync('cmdkey /delete:' + name)", 'cmdkey /add, /generic or /delete'],
      ["spawnSync('git credential approve', { input })", 'git credential approve/reject'],
      ["exec('git credential-manager erase')", 'git credential-<helper> store/erase'],
      ["run('gh auth logout')", 'gh auth login/logout'],
      ["['security', 'delete-generic-password', '-s', svc]", 'security add-/delete-*-password'],
      ["exec('secret-tool clear service svc')", 'secret-tool store/clear'],
      ['vaultcmd.exe /deletecreds:x', 'vaultcmd /addcreds or /deletecreds'],
      ['Remove-Secret -Name gh', 'Set-Secret/Remove-Secret'],
      ['keyring.set_password(svc, user, value)', 'keyring.set_password/delete_password'],
      ['CredWriteW(ref cred, 0)', 'CredWrite/CredDelete'],
    ];
    for (const [text, via] of cases) {
      assert.deepEqual(
        scriptCredentialWriteFindings(text, 'x.js').map((finding) => (finding.kind === 'store-write' ? finding.via : finding.kind)),
        [`${via} in x.js`],
        text,
      );
    }
  });

  it('lets a script that writes no store pass', () => {
    for (const text of ["console.log('hello')", "execSync('cmdkey /list')", "exec('gh auth status')", '// the keyring sets nothing here']) {
      assert.deepEqual(scriptCredentialWriteFindings(text, 'x.js'), [], text);
    }
  });
});
