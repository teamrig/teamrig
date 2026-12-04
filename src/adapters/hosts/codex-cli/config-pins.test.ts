import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import type { PinnedStart } from '../../../plugin-api/index.ts';
import { codexConfigPins, codexHoldsPins } from './config-pins.ts';

/** A workspace-write start with the network off, as the team's restriction sets it. */
const OFF: PinnedStart = { sandbox: 'workspace-write', approval: 'on-request', network: undefined, pinsInConfig: true };

/** The four root lines that hold the pins, the network as `network`. */
function rootLines(network: boolean): string[] {
  return ['[sandbox_workspace_write]', 'writable_roots = []', `network_access = ${network}`, 'exclude_tmpdir_env_var = true', 'exclude_slash_tmp = true'];
}

const HOLDS = ['model = "gpt-5"', '', ...rootLines(false), ''].join('\n');

describe("Codex CLI's own config holding a workspace-write start's pins (T6512, security verdict T6462 C1, C4)", () => {
  it('holds them when the table sets each pinned key once as the pin does, comments and spacing aside', () => {
    assert.equal(codexHoldsPins(HOLDS, OFF), true);
    const spaced = ['[ sandbox_workspace_write ] # mine', 'writable_roots = [ ] # none', 'network_access = false', 'exclude_slash_tmp = true', 'exclude_tmpdir_env_var = true', '[features]', 'x = true', ''].join('\n');
    assert.equal(codexHoldsPins(spaced, OFF), true);
    assert.equal(codexHoldsPins(['sandbox_workspace_write.writable_roots = []', 'sandbox_workspace_write.network_access = false', 'sandbox_workspace_write.exclude_tmpdir_env_var = true', 'sandbox_workspace_write.exclude_slash_tmp = true', ''].join('\n'), OFF), true);
  });

  it('holds them with the network on only for a start that turns it on, and off for one that leaves it unset or off', () => {
    const on = rootLines(true).join('\n');
    assert.equal(codexHoldsPins(on, { ...OFF, network: true }), true);
    assert.equal(codexHoldsPins(on, OFF), false);
    assert.equal(codexHoldsPins(on, { ...OFF, network: false }), false);
    assert.equal(codexHoldsPins(HOLDS, { ...OFF, network: true }), false);
  });

  it('holds none for a start under any sandbox but workspace-write', () => {
    for (const sandbox of ['read-only', 'none', undefined] as const) assert.equal(codexHoldsPins(HOLDS, { ...OFF, sandbox }), false, String(sandbox));
  });

  it('holds none when a pinned key is missing, set otherwise or set twice', () => {
    const lines = rootLines(false);
    for (const left of lines.slice(1)) assert.equal(codexHoldsPins(lines.filter((line) => line !== left).join('\n'), OFF), false, left);
    assert.equal(codexHoldsPins(HOLDS.replace('writable_roots = []', 'writable_roots = ["/"]'), OFF), false);
    assert.equal(codexHoldsPins(HOLDS.replace('exclude_slash_tmp = true', 'exclude_slash_tmp = false'), OFF), false);
    assert.equal(codexHoldsPins(HOLDS.replace('exclude_tmpdir_env_var = true', 'exclude_tmpdir_env_var = "true"'), OFF), false);
    assert.equal(codexHoldsPins(`${HOLDS}sandbox_workspace_write.writable_roots = []\n`, OFF), false);
  });

  it('holds none when the table holds another key, a sub-table, or is an inline table', () => {
    assert.equal(codexHoldsPins(HOLDS.replace('exclude_slash_tmp = true', 'exclude_slash_tmp = true\nextra = 1'), OFF), false);
    assert.equal(codexHoldsPins(`${HOLDS}[sandbox_workspace_write.more]\nx = 1\n`, OFF), false);
    assert.equal(codexHoldsPins('sandbox_workspace_write = { writable_roots = [], network_access = false, exclude_tmpdir_env_var = true, exclude_slash_tmp = true }\n', OFF), false);
  });

  it('holds none when a root profile picks tables that load over the root ones', () => {
    assert.equal(codexHoldsPins(`profile = "wide"\n${HOLDS}`, OFF), false);
  });

  it('holds none in a file with a line teamrig cannot read or multi-line quotes, which may hide a key', () => {
    assert.equal(codexHoldsPins(`${HOLDS}roots = [\n  "/",\n]\n`, OFF), false);
    assert.equal(codexHoldsPins(`note = """x"""\n${HOLDS}`, OFF), false);
    assert.equal(codexHoldsPins(`note = '''x'''\n${HOLDS}`, OFF), false);
  });

  it("names the person's config.toml in Codex's folder, CODEX_HOME when set", () => {
    assert.equal(codexConfigPins({}, 'linux').ownFile('/u'), posix.join('/u', '.codex', 'config.toml'));
    assert.equal(codexConfigPins({ CODEX_HOME: 'D:\\codex' }, 'win32').ownFile('C:\\Users\\me'), win32.join('D:\\codex', 'config.toml'));
    assert.equal(codexConfigPins({}, 'linux').holds, codexHoldsPins);
  });
});
