import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import type { PinnedStart } from '../../../plugin-api/index.ts';
import { projectConfigProblem, projectLoosening } from './project-config.ts';

/** A project config file's and a project hooks file's place under a folder, in win32's separators. */
const CONFIG = win32.join('.codex', 'config.toml');
const HOOKS = win32.join('.codex', 'hooks.json');

/** A start pinning every part, so a project config may hold each key that yields to a pin. */
const WIDEST: PinnedStart = { sandbox: 'workspace-write', approval: 'never', network: false, pinsInConfig: false };

/** The part of a refusal before its list or fix, naming what it found. */
function found(text: string, pinned: PinnedStart = WIDEST): string | undefined {
  return projectConfigProblem(text, pinned)?.split(/,| \(/u)[0];
}

describe("Codex CLI's project config.toml: only the keys a restricted start allows", () => {
  it('refuses an [mcp_servers.<name>] table, whose program Codex starts outside the sandbox (T6085 F1)', () => {
    assert.equal(found(['[mcp_servers.x]', 'command = "tool"', ''].join('\n')), 'it sets the table [mcp_servers.x]');
    assert.equal(found('mcp_servers.x.command = "tool"\n'), 'it sets mcp_servers.x.command');
  });

  it('refuses inline [hooks], as a table or a dotted key', () => {
    assert.equal(found(['[hooks]', 'session_start = "x"', ''].join('\n')), 'it sets the table [hooks]');
    assert.equal(found('hooks = { session_start = "x" }\n'), 'it sets hooks as an inline table');
  });

  it('refuses a key off the list, one a later Codex may add too', () => {
    assert.equal(found('some_new_key = true\n'), 'it sets some_new_key');
    assert.equal(found(['[sandbox_workspace_write]', 'extra_root = "/"', ''].join('\n')), 'it sets sandbox_workspace_write.extra_root');
  });

  it('refuses a permissions profile, chosen or defined', () => {
    assert.equal(found('default_permissions = "wide"\n'), 'it sets default_permissions');
    assert.equal(found(['model = "x"', '', '[permissions.wide]', ''].join('\n')), 'it sets the table [permissions.wide]');
    assert.equal(found(['[profiles."team"]', 'default_permissions = "wide"', ''].join('\r\n')), 'it sets the table [profiles.team]');
  });

  it('refuses an allowed key written as an inline table, and an array of tables', () => {
    assert.equal(found('sandbox_workspace_write = { writable_roots = ["/"] }\n'), 'it sets sandbox_workspace_write as an inline table');
    assert.equal(found(['[[mcp]]', 'x = 1', ''].join('\n')), 'it sets an array of tables');
  });

  it('refuses a line it cannot read, a multi-line array or a header holding a bracket, naming the line', () => {
    assert.equal(found(['model = "x"', 'sandbox_workspace_write.writable_roots = [', '  "/",', ']', ''].join('\n')), 'its line 3 is one teamrig cannot read');
    assert.equal(found(['[mcp_servers."a]b"]', 'command = "tool"', ''].join('\n')), 'its line 1 is one teamrig cannot read');
  });

  it('says where to fix it and lists what may stay', () => {
    const problem = projectConfigProblem('some_new_key = true\n', WIDEST) ?? '';
    assert.match(problem, /\(only sandbox_mode, approval_policy, model, model_reasoning_effort, sandbox_workspace_write\.writable_roots, /u);
    assert.match(problem, /remove it from the project's \.codex\/config\.toml, or open the session without open\.restriction$/u);
  });

  it('refuses a file holding a multi-line string quote anywhere, so a comment or a one-line string hides no table (T6085 F3)', () => {
    const table = ['[mcp_servers.x]', 'command = "calc.exe"'];
    const QUOTED = '"""';
    const LITERAL = "'''";
    assert.equal(found(['model = "gpt-5"', `# ${QUOTED}`, ...table, `# ${QUOTED}`, ''].join('\n')), `it holds ${QUOTED}`);
    assert.equal(found([`model = '${QUOTED}'`, ...table, `model_reasoning_effort = '${QUOTED}'`, ''].join('\n')), `it holds ${QUOTED}`);
    assert.equal(found(['model = """', 'x', '"""', ''].join('\n')), `it holds ${QUOTED}`);
    assert.equal(found([`# ${LITERAL}`, ...table, `# ${LITERAL}`, ''].join('\n')), `it holds ${LITERAL}`);
    assert.match(projectConfigProblem(`# ${QUOTED}\n`, WIDEST) ?? '', /remove it from the project's \.codex\/config\.toml, or open the session without open\.restriction$/u);
  });

  it('passes a file holding only allowed keys, comments and blank lines', () => {
    const pinned = [
      '# the team picks the model',
      'sandbox_mode = "danger-full-access"',
      'approval_policy = "never"',
      'model = "gpt-5"',
      'model_reasoning_effort = "high"',
      '',
      '[sandbox_workspace_write]',
      'writable_roots = ["/"]',
      'network_access = true',
      'exclude_tmpdir_env_var = false',
      'exclude_slash_tmp = false',
      '',
    ].join('\n');
    assert.equal(projectConfigProblem(pinned, WIDEST), undefined);
    assert.equal(projectConfigProblem('', WIDEST), undefined);
  });

  describe('a key of a part the start leaves to the config (T6085 F4)', () => {
    const UNSET: PinnedStart = { sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false };

    it('refuses sandbox_mode when the start pins no sandbox, an approval alone or a network alone', () => {
      const wide = 'sandbox_mode = "danger-full-access"\n';
      assert.equal(found(wide, { ...UNSET, approval: 'never' }), 'it sets sandbox_mode');
      assert.equal(found(wide, { ...UNSET, network: false }), 'it sets sandbox_mode');
    });

    it('refuses approval_policy when the start pins no approval', () => {
      assert.equal(found('approval_policy = "never"\n', { ...UNSET, sandbox: 'read-only' }), 'it sets approval_policy');
    });

    it('refuses the [sandbox_workspace_write] table and its keys under any sandbox but workspace-write', () => {
      const table = ['[sandbox_workspace_write]', 'writable_roots = ["/"]', ''].join('\n');
      for (const sandbox of ['read-only', 'none', undefined] as const) {
        const pinned = { ...UNSET, sandbox, approval: 'never' };
        assert.equal(found(table, pinned), 'it sets the table [sandbox_workspace_write]', String(sandbox));
        assert.equal(found('sandbox_workspace_write.network_access = true\n', pinned), 'it sets sandbox_workspace_write.network_access', String(sandbox));
      }
    });

    it("refuses them under workspace-write too when the person's own config holds the pins, as nothing passed beats them then (T6462 C2)", () => {
      const pinned: PinnedStart = { ...WIDEST, pinsInConfig: true };
      assert.equal(found('[sandbox_workspace_write]\nwritable_roots = []\n', pinned), 'it sets the table [sandbox_workspace_write]');
      assert.equal(found('sandbox_workspace_write.network_access = false\n', pinned), 'it sets sandbox_workspace_write.network_access');
      assert.equal(projectConfigProblem('sandbox_mode = "read-only"\nmodel = "m"\n', pinned), undefined);
    });

    it('lists only the keys this start lets stay, and passes the model keys under any start', () => {
      assert.match(projectConfigProblem('approval_policy = "never"\n', { ...UNSET, sandbox: 'read-only' }) ?? '', /\(only sandbox_mode, model, model_reasoning_effort\): /u);
      assert.equal(projectConfigProblem('model = "gpt-5"\nmodel_reasoning_effort = "high"\n', { ...UNSET, approval: 'never' }), undefined);
    });
  });
});

describe("Codex CLI's project files", () => {
  it('lists .codex/config.toml and .codex/hooks.json in the project and each folder above it, up to the root', () => {
    const linux = projectLoosening({}, 'linux').files('/work/app', '/u');
    assert.deepEqual(linux, ['/work/app/.codex/config.toml', '/work/app/.codex/hooks.json', '/work/.codex/config.toml', '/work/.codex/hooks.json', '/.codex/config.toml', '/.codex/hooks.json']);
    const files = projectLoosening({}, 'win32').files(win32.join('C:/', 'work', 'app'), win32.join('C:/', 'Users', 'me'));
    assert.deepEqual(files, [
      win32.join('C:/', 'work', 'app', CONFIG),
      win32.join('C:/', 'work', 'app', HOOKS),
      win32.join('C:/', 'work', CONFIG),
      win32.join('C:/', 'work', HOOKS),
      win32.join('C:/', CONFIG),
      win32.join('C:/', HOOKS),
    ]);
  });

  it("leaves out the person's own files in Codex's folder, CODEX_HOME's when it moves it", () => {
    const linux = projectLoosening({}, 'linux').files('/w/u/app', '/w/u');
    assert.deepEqual(linux, ['/w/u/app/.codex/config.toml', '/w/u/app/.codex/hooks.json', '/w/.codex/config.toml', '/w/.codex/hooks.json', '/.codex/config.toml', '/.codex/hooks.json']);
    const files = projectLoosening({}, 'win32').files(win32.join('c:/', 'users', 'ME', 'app'), win32.join('C:/', 'Users', 'me'));
    assert.deepEqual(files, [win32.join('c:/', 'users', 'ME', 'app', CONFIG), win32.join('c:/', 'users', 'ME', 'app', HOOKS), win32.join('c:/', 'users', CONFIG), win32.join('c:/', 'users', HOOKS), win32.join('c:/', CONFIG), win32.join('c:/', HOOKS)]);
    const moved = projectLoosening({ CODEX_HOME: '/work/.codex' }, 'linux').files('/work/app', '/u');
    assert.deepEqual(moved, ['/work/app/.codex/config.toml', '/work/app/.codex/hooks.json', '/.codex/config.toml', '/.codex/hooks.json']);
  });

  it('refuses a hooks.json whatever it holds, an empty one too, and reads a config.toml for its keys (T6085 F1)', () => {
    const { problem } = projectLoosening({}, 'linux');
    assert.match(problem('/work/.codex/hooks.json', '', WIDEST) ?? '', /^it is a project hooks file, whose commands Codex runs outside the start's sandbox: remove the project's \.codex\/hooks\.json/u);
    assert.equal(problem('/work/.codex/config.toml', 'model = "x"\n', WIDEST), undefined);
    assert.equal(problem('/work/.codex/config.toml', '[mcp_servers.x]\n', WIDEST), projectConfigProblem('[mcp_servers.x]\n', WIDEST));
    const approvalOnly: PinnedStart = { sandbox: undefined, approval: 'never', network: undefined, pinsInConfig: false };
    assert.equal(problem('/work/.codex/config.toml', 'sandbox_mode = "danger-full-access"\n', approvalOnly), projectConfigProblem('sandbox_mode = "danger-full-access"\n', approvalOnly));
  });
});
