import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { powerShellRequest } from '../../../plugin-api/index.ts';
import { FOCUS_SCRIPT, KEEP_FOCUS_EXIT, KEEP_FOCUS_QUIET_MS, KEEP_FOCUS_SCRIPT, KEEP_FOCUS_WIN32 } from './scripts.ts';

/** The longest command line CreateProcess takes, in characters. */
const WINDOWS_COMMAND_LINE_MAX = 32_767;

const SCRIPTS = [
  ['the focus script', FOCUS_SCRIPT],
  ['the keep-focus script', KEEP_FOCUS_SCRIPT],
] as const;

describe("Windows Terminal's UI Automation scripts", () => {
  it('keep the progress record of their first module load off the caller', () => {
    for (const [name, script] of SCRIPTS) {
      assert.match(script, /^\$ProgressPreference = 'SilentlyContinue'$/m, name);
    }
  });

  // Parsed only, never run: a run would open or select a real tab.
  it('are scripts Windows PowerShell parses without an error', () => {
    if (process.platform !== 'win32') {
      return;
    }
    const check = [
      '$errors = $null',
      "[void][System.Management.Automation.Language.Parser]::ParseInput($env:TEAMRIG_TEST_SCRIPT, [ref]$null, [ref]$errors)",
      'if ($errors.Count -gt 0) { [Console]::Error.WriteLine(($errors | ForEach-Object { $_.Message }) -join "; "); exit 1 }',
    ].join('\n');
    for (const [name, script] of SCRIPTS) {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(check, 'utf16le').toString('base64')], {
        env: { ...process.env, TEAMRIG_TEST_SCRIPT: script },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    }
  });

  // Compiled and read only: IdleMs reads the time since the last key; nothing is focused.
  it("has Win32 calls Windows PowerShell's Add-Type compiles", () => {
    if (process.platform !== 'win32') {
      return;
    }
    const check = ['Add-Type -TypeDefinition $env:TEAMRIG_TEST_SOURCE', '[void][TeamrigKeepFocus]::IdleMs()', '[void][TeamrigKeepFocus]::Front()'].join('\n');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(check, 'utf16le').toString('base64')], {
      env: { ...process.env, TEAMRIG_TEST_SOURCE: KEEP_FOCUS_WIN32 },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  });

  it('keeps its Win32 source free of the single quote that would end its PowerShell string', () => {
    assert.doesNotMatch(KEEP_FOCUS_WIN32, /'/);
  });

  it('fit a Windows command line as -EncodedCommand', () => {
    for (const [name, script] of SCRIPTS) {
      assert.ok(powerShellRequest(script).args.join(' ').length < WINDOWS_COMMAND_LINE_MAX, name);
    }
  });
});

describe('the keep-focus script', () => {
  const step = (pattern: RegExp): number => {
    const at = KEEP_FOCUS_SCRIPT.search(pattern);
    assert.ok(at >= 0, `no ${pattern.source}`);
    return at;
  };

  it('waits for a pause in the typing before it records the front window and starts the launcher', () => {
    assert.match(KEEP_FOCUS_SCRIPT, new RegExp(`IdleMs\\(\\) -ge ${KEEP_FOCUS_QUIET_MS}`));
    assert.ok(step(/IdleMs\(\)/) < step(/\$front = \[TeamrigKeepFocus\]::Front\(\)/));
    assert.ok(step(/\$front = \[TeamrigKeepFocus\]::Front\(\)/) < step(/Process\]::Start/));
  });

  // T6723: a tab counted but not yet selected took the selection back after the recorded tabs were restored.
  it('restores the recorded tabs only once Windows Terminal has selected one it did not record', () => {
    assert.doesNotMatch(KEEP_FOCUS_SCRIPT, /\.Count -gt \$before/);
    assert.ok(step(/Process\]::Start/) < step(/if \(Test-NewSelected\) \{ break \}/));
    assert.ok(step(/if \(Test-NewSelected\) \{ break \}/) < step(/\$tabsHeld = Restore-Tabs/));
  });

  it('hands the foreground back and retries until the window and the tabs both hold, else exits focusLost', () => {
    assert.match(KEEP_FOCUS_SCRIPT, /if \(\[TeamrigKeepFocus\]::GiveBack\(\$front\) -and \$tabsHeld\) \{ exit \$code \}/);
    assert.match(KEEP_FOCUS_SCRIPT, new RegExp(`exit ${KEEP_FOCUS_EXIT.focusLost}`));
    assert.match(KEEP_FOCUS_WIN32, /AttachThreadInput\(mine, theirs, true\)[\s\S]*SetForegroundWindow\(window\)[\s\S]*AttachThreadInput\(mine, theirs, false\)/);
  });
});
