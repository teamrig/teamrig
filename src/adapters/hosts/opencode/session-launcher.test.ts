import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUnsupported, type SessionStart } from '../../../plugin-api/index.ts';
import { CHILD_ENVIRONMENT } from './child-env.ts';
import { OpenCodeLaunchRefusedError, PROGRAM } from './launch-args.ts';
import { sessionLauncher } from './session-launcher.ts';

const NONE = { projectDir: undefined, startedAs: undefined, sessionKind: undefined, sessionId: undefined, forcedEffort: undefined };
const START: SessionStart = {
  name: 'lead',
  model: undefined,
  effort: 'high',
  resume: undefined,
  settingsFile: undefined,
  pluginDirs: [],
  prompt: undefined,
  sandbox: undefined,
  approval: undefined,
  network: undefined,
  pinsInConfig: false,
  writeFolders: [],
};

describe("OpenCode's session launcher", () => {
  it("reads the session id from OPENCODE_SESSION_ID, trimmed, and tells none of the other identity parts", () => {
    assert.deepEqual(sessionLauncher({ OPENCODE_SESSION_ID: ' ses_1 ' }).identity(), { ...NONE, sessionId: 'ses_1' });
    assert.deepEqual(sessionLauncher({}).identity(), NONE);
    assert.deepEqual(sessionLauncher({ OPENCODE_SESSION_ID: ' ' }).identity(), NONE);
  });

  it("reads no other host's variables, nor OpenCode's shell-only marks as identity", () => {
    const env = { CLAUDE_CODE_SESSION_ID: 's-1', CODEX_THREAD_ID: 't-1', OPENCODE: '1', AI_AGENT: 'opencode', OPENCODE_TERMINAL: '1' };
    assert.deepEqual(sessionLauncher(env).identity(), NONE);
  });

  it("names OpenCode, its program and its session variables, and builds the wake unsupported", () => {
    const launcher = sessionLauncher({});
    assert.equal(launcher.programName, 'OpenCode');
    assert.equal(launcher.program, PROGRAM);
    assert.deepEqual(launcher.variables, { marks: ['OPENCODE'], identity: ['OPENCODE_SESSION_ID'] });
    assert.equal(isUnsupported(launcher.wake), true);
  });

  it('names no plugin manifest, so a start with pluginDirs is refused, and passes no plugin folder on', () => {
    const launcher = sessionLauncher({});
    assert.equal(launcher.pluginManifest, undefined);
    assert.deepEqual(launcher.launchArgs({ ...START, pluginDirs: ['/opt/app/teamrig'] }), []);
  });

  it('starts OpenCode with no --auto, passes the prompt and resumes by --session', () => {
    const { launchArgs } = sessionLauncher({});
    assert.deepEqual(launchArgs(START), []);
    assert.deepEqual(launchArgs({ ...START, prompt: 'read the handover' }), ['--prompt', 'read the handover']);
    assert.deepEqual(launchArgs({ ...START, resume: 'ses_1' }), ['--session', 'ses_1']);
    for (const start of [START, { ...START, prompt: 'go', resume: 'ses_1' }, { ...START, model: 'opencode/model-one' }]) {
      assert.equal(launchArgs(start).includes('--auto'), false);
    }
  });

  it('starts the full TUI even when a model is set, passes no model flag, and refuses a session id that reads as a flag', () => {
    const { launchArgs } = sessionLauncher({});
    assert.deepEqual(launchArgs({ ...START, model: 'opencode/model-one' }), []);
    assert.deepEqual(launchArgs({ ...START, model: 'opencode/model-one', resume: 'ses_1', prompt: 'go' }), [
      '--session',
      'ses_1',
      '--prompt',
      'go',
    ]);
    for (const start of [START, { ...START, model: 'opencode/model-one', resume: 'ses_1', prompt: 'go' }]) {
      const args = launchArgs(start);
      assert.equal(args.includes('mini'), false);
      assert.equal(args.includes('--model'), false);
      assert.equal(args.includes('--auto'), false);
    }
    assert.throws(() => launchArgs({ ...START, resume: '--auto' }), OpenCodeLaunchRefusedError);
  });

  it('keeps every session variable from a child, parks the id and the mark, and holds no login variable', () => {
    assert.deepEqual(CHILD_ENVIRONMENT.session, ['OPENCODE', 'OPENCODE_SESSION_ID', 'OPENCODE_TERMINAL', 'AGENT', 'AI_AGENT']);
    assert.deepEqual(CHILD_ENVIRONMENT.parked, ['OPENCODE_SESSION_ID', 'AI_AGENT']);
    assert.deepEqual(CHILD_ENVIRONMENT.login, []);
    assert.equal(sessionLauncher({}).childEnv, CHILD_ENVIRONMENT);
  });

  it("tells OpenCode's own session process from its shared server, its shell helper and another program", () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe run --standalone --session ses_1' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe --prompt go' }), true);
    assert.equal(isSessionProcess({ name: 'opencode', commandLine: 'opencode mini --session ses_1' }), true);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js run' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode.exe serve --service' }), false);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: '"C:/Program Files/opencode/opencode.exe" serve --port 4096' }), false);
    assert.equal(isSessionProcess({ name: 'opencode', commandLine: 'opencode service start' }), false);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js serve --service' }), false);
    assert.equal(isSessionProcess({ name: 'opencode-pty.exe', commandLine: 'opencode-pty.exe daemon' }), false);
    assert.equal(isSessionProcess({ name: 'explorer.exe', commandLine: 'explorer.exe' }), false);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node server.js opencode.js' }), false);
  });

  it('reads a bare TUI, a folder, a session, a prompt and the launcher line as a session, and an empty command line as none', () => {
    const { isSessionProcess, launchArgs } = sessionLauncher({});
    for (const commandLine of [
      'opencode',
      'opencode "C:/work/my project"',
      'opencode /work/person/project',
      'opencode /work/serve',
      'opencode "C:/work/serve"',
      'opencode --standalone',
      'opencode --continue',
      'opencode --session ses_1',
      'opencode -s ses_1',
      'opencode --session=ses_1',
      'opencode --prompt "read the handover"',
      'opencode --model opencode/model-one --prompt go',
      `opencode ${launchArgs({ ...START, resume: 'ses_1' }).join(' ')}`,
      `opencode ${launchArgs({ ...START, prompt: 'go' }).join(' ')}`,
    ]) {
      assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: commandLine }), true, commandLine);
    }
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: '' }), false);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: '   ' }), false);
    assert.equal(isSessionProcess({ name: 'opencode', commandLine: '' }), false);
    assert.equal(isSessionProcess({ name: 'node', commandLine: 'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js' }), true);
  });

  it('skips the values of value-taking flags before the subcommand, so a flag value is never the subcommand', () => {
    const { isSessionProcess } = sessionLauncher({});
    for (const commandLine of [
      'opencode --log-level DEBUG serve',
      'opencode --log-level DEBUG serve --port 4096',
      'opencode --server http://127.0.0.1:4096 serve',
      'opencode --log-level DEBUG service start',
      'opencode --log-level DEBUG session export ses_1',
      'opencode --log-level DEBUG upgrade',
      'opencode --model opencode/model-one serve',
      'opencode --session ses_1 serve',
      'opencode -s ses_1 upgrade',
      'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js --log-level DEBUG session export ses_1',
      'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js --server http://127.0.0.1:4096 serve',
    ]) {
      assert.equal(isSessionProcess({ name: commandLine.startsWith('node ') ? 'node' : 'opencode.exe', commandLine }), false, commandLine);
    }
    for (const commandLine of [
      'opencode --session serve',
      'opencode --prompt serve',
      'opencode --log-level DEBUG run --session ses_1',
      'opencode --log-level DEBUG run --standalone --session ses_1',
      'opencode --model opencode/model-one run --standalone',
      'opencode --log-level DEBUG --session ses_1',
    ]) {
      assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine }), true, commandLine);
    }
  });

  it('reads the interactive TUI start and the launcher line with resume and prompt as a session', () => {
    const { isSessionProcess, launchArgs } = sessionLauncher({});
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode' }), true);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --standalone --continue' }), true);
    const line = `opencode ${launchArgs({ ...START, resume: 'ses_1', prompt: 'go' }).join(' ')}`;
    assert.equal(line, 'opencode --session ses_1 --prompt go');
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: line }), true);
  });

  it('reads an unquoted --prompt whose words hold service as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --session ses_1 --prompt fix the cloud service' }),
      true,
    );
  });

  it('reads an unquoted --prompt whose words hold serve as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --session ses_1 --prompt please serve the page' }),
      true,
    );
  });

  it('reads an unquoted -p prompt whose words hold a server word as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --session ses_1 -p fix the cloud service' }),
      true,
    );
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --session ses_1 -p please serve the page' }),
      true,
    );
  });

  it('reads a --prompt=value whose words hold a server word as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --session ses_1 --prompt=fix the cloud service' }),
      true,
    );
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --session ses_1 --prompt=please serve the page' }),
      true,
    );
  });

  it('does not read --port 4096 serve as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --port 4096 serve' }), false);
  });

  it('does not read --hostname 127.0.0.1 serve as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --hostname 127.0.0.1 serve' }), false);
  });

  it('does not read --cors https://example.test serve as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    assert.equal(
      isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode --cors https://example.test serve' }),
      false,
    );
  });

  it('does not read an unknown value flag before serve as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    for (const commandLine of ['opencode --made-up x serve', 'opencode --made-up serve']) {
      assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine }), false, commandLine);
    }
  });

  it('does not read acp or service in a non-first position as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    for (const commandLine of [
      'opencode run acp',
      'opencode run service',
      'opencode --made-up x acp',
      'opencode --made-up x service',
      'node /usr/lib/node_modules/@opencode/cli/bin/opencode.js run acp',
    ]) {
      assert.equal(isSessionProcess({ name: commandLine.startsWith('node ') ? 'node' : 'opencode.exe', commandLine }), false, commandLine);
    }
  });

  it('does not read any one-shot or server subcommand from opencode 2.5.1 --help as a session', () => {
    const { isSessionProcess } = sessionLauncher({});
    const nonSession = [
      'upgrade',
      'update',
      'uninstall',
      'acp',
      'api',
      'debug',
      'auth',
      'mcp',
      'plugin',
      'models',
      'stats',
      'session',
      'service',
      'reload',
      'machine',
      'pair',
      'serve',
    ];
    for (const subcommand of nonSession) {
      assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: `opencode ${subcommand}` }), false, subcommand);
      assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: `"C:/Program Files/opencode/opencode.exe" ${subcommand} --help` }), false, subcommand);
      assert.equal(
        isSessionProcess({ name: 'node', commandLine: `node /usr/lib/node_modules/@opencode/cli/bin/opencode.js ${subcommand}` }),
        false,
        subcommand,
      );
    }
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode session export ses_1' }), false);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode plugin update teamrig' }), false);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode reload' }), false);
    assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: 'opencode models' }), false);
    for (const subcommand of ['run', 'mini']) {
      assert.equal(isSessionProcess({ name: 'opencode.exe', commandLine: `opencode ${subcommand} --session ses_1` }), true, subcommand);
    }
  });

  it('reads a --fork of a named session from a command line, not a plain resume or a fork of another', () => {
    const { isForkOf, backgroundJobSession, sessionPlaceOf } = sessionLauncher({});
    assert.equal(isForkOf('opencode run --fork --session ses_1', 'ses_1'), true);
    assert.equal(isForkOf('opencode mini --fork -s=ses_1', 'ses_1'), true);
    assert.equal(isForkOf('opencode mini --fork --session ses_2', 'ses_1'), false);
    assert.equal(isForkOf('opencode --session ses_1', 'ses_1'), false);
    assert.equal(isForkOf('opencode run --fork "--session" "ses_x"', 'ses_x'), true);
    assert.equal(isForkOf('opencode run --fork "--session" "ses_x"', 'ses_1'), false);
    assert.equal(isForkOf('', 'ses_1'), false);
    assert.equal(backgroundJobSession([{ name: 'opencode.exe', commandLine: 'opencode run --session ses_1' }]), undefined);
    assert.equal(sessionPlaceOf({ startedAs: 'terminal', sessionKind: 'background' }), undefined);
  });
});
