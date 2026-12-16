import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import type { ConfigPinChange, PinnedStart } from '../../../plugin-api/index.ts';
import { codexConfigPins, codexHoldsPins, codexRestorePins, codexWritePins } from './config-pins.ts';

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
    const pins = codexConfigPins({}, 'linux');
    assert.equal(pins.holds, codexHoldsPins);
    assert.equal(pins.write, codexWritePins);
    assert.equal(pins.restore, codexRestorePins);
  });
});

/** The text a write gives, failing the spec on a refusal or no change. */
function written(text: string | undefined, pinned: PinnedStart): { text: string; changes: readonly ConfigPinChange[] } {
  const result = codexWritePins(text, pinned);
  assert.ok(result.ok, result.ok ? '' : result.problem);
  assert.ok(result.text !== undefined, 'expected a change');
  return { text: result.text, changes: result.changes };
}

describe("teamrig install writing a workspace-write start's pins into Codex CLI's own config (T7021, security condition T6953 C6)", () => {
  it('writes the four keys into a file there is none of, and the result holds the pins', () => {
    const { text, changes } = written(undefined, OFF);
    assert.equal(codexHoldsPins(text, OFF), true);
    assert.deepEqual(
      changes.map((change) => [change.key, change.old, change.new]),
      [
        ['sandbox_workspace_write.writable_roots', undefined, '[]'],
        ['sandbox_workspace_write.network_access', undefined, 'false'],
        ['sandbox_workspace_write.exclude_tmpdir_env_var', undefined, 'true'],
        ['sandbox_workspace_write.exclude_slash_tmp', undefined, 'true'],
      ],
    );
  });

  it('keeps every other line and table, and names a key it changes with the value it had', () => {
    const mine = ['model = "gpt-5"', '', '[features]', 'x = true', '', '[sandbox_workspace_write]', 'writable_roots = ["/data"]', 'network_access = false', ''].join('\n');
    const { text, changes } = written(mine, OFF);
    assert.equal(codexHoldsPins(text, OFF), true);
    for (const line of ['model = "gpt-5"', '[features]', 'x = true']) assert.ok(text.includes(line), line);
    assert.ok(!text.includes('"/data"'));
    assert.deepEqual(
      changes.map((change) => [change.key, change.old]),
      [
        ['sandbox_workspace_write.writable_roots', '["/data"]'],
        ['sandbox_workspace_write.exclude_tmpdir_env_var', undefined],
        ['sandbox_workspace_write.exclude_slash_tmp', undefined],
      ],
    );
  });

  it('writes the network on for a start that turns it on, naming the change from off', () => {
    const { text, changes } = written(HOLDS, { ...OFF, network: true });
    assert.equal(codexHoldsPins(text, { ...OFF, network: true }), true);
    assert.deepEqual(changes, [{ key: 'sandbox_workspace_write.network_access', old: 'false', new: 'true' }]);
  });

  it('changes nothing in a file that holds the pins already, so a re-run writes nothing', () => {
    assert.deepEqual(codexWritePins(HOLDS, OFF), { ok: true, text: undefined, changes: [] });
    const { text } = written('', OFF);
    assert.deepEqual(codexWritePins(text, OFF), { ok: true, text: undefined, changes: [] });
  });

  it('refuses a start under any other sandbox, writing nothing', () => {
    for (const sandbox of ['read-only', 'none', undefined] as const) {
      const result = codexWritePins(HOLDS, { ...OFF, sandbox });
      assert.equal(result.ok, false, String(sandbox));
    }
  });

  it('refuses a root profile, multi-line quotes, an unread line and an inline table, each named', () => {
    const refusals: ReadonlyArray<readonly [string, RegExp]> = [
      [`profile = "wide"\n${HOLDS}`, /root profile/u],
      [`note = """x"""\n${HOLDS}`, /multi-line string/u],
      [`a = 1\nroots = [\n  "/",\n]\n`, /line 3, 4/u],
      ['sandbox_workspace_write = { writable_roots = [] }\n', /inline table/u],
    ];
    for (const [text, problem] of refusals) {
      const result = codexWritePins(text, OFF);
      assert.ok(!result.ok, text);
      assert.match(result.problem, problem);
    }
  });

  it('refuses a table that would still hold another key, a sub-table or a key twice, naming it', () => {
    const extra = codexWritePins(HOLDS.replace('exclude_slash_tmp = true', 'exclude_slash_tmp = true\nextra = 1'), OFF);
    assert.ok(!extra.ok);
    assert.match(extra.problem, /also sets sandbox_workspace_write\.extra/u);
    const sub = codexWritePins(`${HOLDS}[sandbox_workspace_write.more]\nx = 1\n`, OFF);
    assert.ok(!sub.ok);
    assert.match(sub.problem, /also sets sandbox_workspace_write\.more/u);
    const twice = codexWritePins(HOLDS.replace('exclude_slash_tmp = true', 'exclude_slash_tmp = true\nwritable_roots = []'), OFF);
    assert.ok(!twice.ok);
    assert.match(twice.problem, /twice/u);
  });
});

describe("teamrig uninstall putting back what install wrote into Codex CLI's own config (T7021, security condition T6953 C6)", () => {
  it('puts each old value back and takes out each key the write added, the rest of the file kept', () => {
    const mine = ['model = "gpt-5"', '', '[sandbox_workspace_write]', 'writable_roots = ["/data"]', 'network_access = false', ''].join('\n');
    const { text, changes } = written(mine, OFF);
    const result = codexRestorePins(text, changes);
    assert.ok(result.ok);
    assert.equal(result.text, mine);
    assert.deepEqual(result.kept, []);
  });

  it('keeps and names a key the person set otherwise since, or took out when it had a value before', () => {
    const mine = ['[sandbox_workspace_write]', 'writable_roots = ["/data"]', ''].join('\n');
    const { text, changes } = written(mine, OFF);
    const edited = text.replace('exclude_slash_tmp = true', 'exclude_slash_tmp = false').replace('writable_roots = []\n', '');
    const result = codexRestorePins(edited, changes);
    assert.ok(result.ok);
    assert.deepEqual([...result.kept].sort(), ['sandbox_workspace_write.exclude_slash_tmp', 'sandbox_workspace_write.writable_roots']);
    assert.ok(result.text !== undefined && !result.text.includes('exclude_tmpdir_env_var'));
    assert.ok(result.text.includes('exclude_slash_tmp = false'));
  });

  it('names no key the person set back to its old value since, putting back the rest', () => {
    const mine = ['[sandbox_workspace_write]', 'network_access = true', ''].join('\n');
    const { text, changes } = written(mine, OFF);
    const reverted = text.replace('network_access = false', 'network_access = true');
    assert.notEqual(reverted, text);
    const result = codexRestorePins(reverted, changes);
    assert.ok(result.ok);
    assert.deepEqual(result.kept, []);
    assert.equal(result.text, mine);
  });

  it('changes nothing when every added key is gone already', () => {
    const { changes } = written(undefined, OFF);
    assert.deepEqual(codexRestorePins('model = "gpt-5"\n', changes), { ok: true, text: undefined, kept: [], put: [] });
  });

  it('names each key it puts back with the value it reads now and the old one, none for a key taken out', () => {
    const mine = ['[sandbox_workspace_write]', 'network_access = true', ''].join('\n');
    const { text, changes } = written(mine, OFF);
    const result = codexRestorePins(text, changes);
    assert.ok(result.ok);
    assert.deepEqual(
      [...result.put].sort((left, right) => left.key.localeCompare(right.key)),
      [
        { key: 'sandbox_workspace_write.exclude_slash_tmp', from: 'true', to: undefined },
        { key: 'sandbox_workspace_write.exclude_tmpdir_env_var', from: 'true', to: undefined },
        { key: 'sandbox_workspace_write.network_access', from: 'false', to: 'true' },
        { key: 'sandbox_workspace_write.writable_roots', from: '[]', to: undefined },
      ],
    );
  });

  it('refuses a record whose old value holds a line break and a table header, writing nothing (T7191 F1 a)', () => {
    for (const old of ['true\n[profiles.x]\nmodel = "y"', 'true\r\napproval_policy = "never"']) {
      const result = codexRestorePins(HOLDS, [{ key: 'sandbox_workspace_write.network_access', old, new: 'false' }]);
      assert.ok(!result.ok);
      assert.match(result.problem, /line break/u);
    }
    const planted = codexRestorePins(HOLDS, [{ key: 'sandbox_workspace_write.network_access', old: 'true', new: 'false\nx = 1' }]);
    assert.ok(!planted.ok);
  });

  it('refuses a recorded key in the pinned table that is none of the four pins (T7191 F1 a)', () => {
    const result = codexRestorePins(HOLDS, [{ key: 'sandbox_workspace_write.more', old: '1', new: '2' }]);
    assert.ok(!result.ok);
    assert.match(result.problem, /sandbox_workspace_write\.more is no \[sandbox_workspace_write\] key/u);
  });

  it('refuses a put-back whose result would no longer read line by line, as an opening multi-line quote (T7191 F1 a)', () => {
    const result = codexRestorePins(HOLDS, [{ key: 'sandbox_workspace_write.network_access', old: "'''", new: 'false' }]);
    assert.ok(!result.ok);
    assert.match(result.problem, /would change other lines too/u);
  });

  it('refuses a recorded key outside the pinned table, touching nothing', () => {
    const result = codexRestorePins(HOLDS, [{ key: 'model', old: '"gpt-4"', new: '"gpt-5"' }]);
    assert.ok(!result.ok);
    assert.match(result.problem, /model is no \[sandbox_workspace_write\] key/u);
  });
});
