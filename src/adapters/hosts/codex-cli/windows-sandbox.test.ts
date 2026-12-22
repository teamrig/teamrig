import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { sessionLauncher } from './session-launcher.ts';
import { codexWindowsSandbox, codexWindowsSandboxMissing, codexWindowsSandboxOf } from './windows-sandbox.ts';

describe("Codex CLI's Windows sandbox (T7676)", () => {
  it('reads the root [windows] sandbox, a dotted root key too, and none from a file without it', () => {
    assert.equal(codexWindowsSandboxOf('model = "m"\n[windows]\nsandbox = "unelevated" # mine\n'), 'unelevated');
    assert.equal(codexWindowsSandboxOf("windows.sandbox = 'elevated'\n"), 'elevated');
    assert.equal(codexWindowsSandboxOf('model = "m"\n'), undefined);
    assert.equal(codexWindowsSandboxOf('[windows]\nsandbox = 1\n'), undefined);
  });

  it("reads the chosen profile's Windows sandbox over the root one, and the root one where the profile sets none", () => {
    const profiled = 'profile = "work"\n[windows]\nsandbox = "unelevated"\n[profiles.work.windows]\nsandbox = "off"\n';
    assert.equal(codexWindowsSandboxOf(profiled), 'off');
    assert.equal(codexWindowsSandboxOf('profile = "work"\n[windows]\nsandbox = "unelevated"\n[profiles.home.windows]\nsandbox = "off"\n'), 'unelevated');
  });

  it('asks a workspace-write start for a Windows sandbox the config lacks, naming the line to add', () => {
    for (const text of [undefined, '', 'model = "m"\n', '[windows]\nsandbox = "off"\n']) {
      assert.match(codexWindowsSandboxMissing(text, 'workspace-write') ?? '', /add a \[windows\] table with sandbox = "unelevated"/u, String(text));
    }
  });

  it('asks nothing of a config that picks one, or of a read-only or full-access start', () => {
    assert.equal(codexWindowsSandboxMissing('[windows]\nsandbox = "unelevated"\n', 'workspace-write'), undefined);
    assert.equal(codexWindowsSandboxMissing('[windows]\nsandbox = "elevated"\n', 'workspace-write'), undefined);
    assert.equal(codexWindowsSandboxMissing(undefined, 'read-only'), undefined);
    assert.equal(codexWindowsSandboxMissing(undefined, 'none'), undefined);
  });

  it("names the person's config.toml in Codex's folder, CODEX_HOME when set", () => {
    assert.equal(codexWindowsSandbox({}).ownFile('C:\\Users\\me'), win32.join('C:\\Users\\me', '.codex', 'config.toml'));
    assert.equal(codexWindowsSandbox({ CODEX_HOME: 'D:\\codex' }).ownFile('C:\\Users\\me'), win32.join('D:\\codex', 'config.toml'));
  });

  it('is the launcher sandbox setup on Windows only, as other systems run workspace-write as asked', () => {
    assert.notEqual(sessionLauncher({}, 'win32').sandboxSetup, undefined);
    assert.equal(sessionLauncher({}, 'linux').sandboxSetup, undefined);
    assert.equal(sessionLauncher({}, 'darwin').sandboxSetup, undefined);
  });
});
