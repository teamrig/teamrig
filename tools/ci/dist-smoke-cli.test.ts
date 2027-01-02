import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT_MANIFEST, clientFileHash, clientManifestText } from '../../src/exec/client-integrity.ts';
import { TempRepo } from '../lib/temp-repo.ts';
import { PLUGIN_ROOT_VAR, POSIX_LAUNCHER } from './dist-smoke.ts';

const CLI = fileURLToPath(new URL('./dist-smoke-cli.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const VERSION = '1.2.3';

/** The repo's own launchers, so the smoke runs the shims the plugin ships. */
const LAUNCHERS = [POSIX_LAUNCHER, `${POSIX_LAUNCHER}.cmd`];

/**
 * A stand-in for the built CLI, which the launchers run: it takes its arguments as the real one does, rebuilt from the
 * cmd shim's line, then prints the version or names an unknown command with the usage exit.
 */
const MAIN = `import { CMD_SHIM_LINE_ENV, shimArgs } from ${JSON.stringify(new URL('../../src/cli/cmd-shim.ts', import.meta.url).href)};
const args = shimArgs(process.argv.slice(2), process.env[CMD_SHIM_LINE_ENV]);
if (args === undefined) {
  console.error('the command line was cut');
  process.exitCode = 64;
} else if (args[0] === '--version') {
  console.log('teamrig ${VERSION}');
} else {
  console.error('unknown command "' + args[0] + '"');
  process.exitCode = 64;
}
`;

/** One hook for every event: prints what dist-smoke expects of SessionStart and PreToolUse, nothing for the rest (Stop included). */
const HOOK = `let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const event = JSON.parse(input).hook_event_name;
  if (event === 'SessionStart') console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart' } }));
  if (event === 'PreToolUse') console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny' } }));
});
`;

/** A stand-in for the built adapter table: one adapter a side, as the real table's shape. */
const TABLES = `export const HOST_ADAPTERS = { 'claude-code': '../adapters/hosts/claude-code' };
export const CONNECTOR_ADAPTERS = { github: '../adapters/connectors/github', jira: '../adapters/connectors/jira' };
export const TERMINAL_ADAPTERS = { tmux: '../adapters/terminals/tmux' };
`;

/** A stand-in for the built loader: loads every id but those `refused` names, which it refuses as a missing file would. */
function loaderOf(refused: readonly string[]): string {
  return `const refused = ${JSON.stringify(refused)};
const load = (id) => Promise.resolve(refused.includes(id) ? { kind: 'refused', id, notices: ['its index.ts did not load'] } : { kind: 'loaded', id, value: {} });
export const loadHost = load;
export const loadConnector = load;
export const loadTerminal = load;
`;
}

/** A stand-in for the built guard runner's limit line. */
const GUARD_LIMIT = 'export const GUARD_LIMIT_MS = 12_000;\n';

/** A stand-in for the built guard entry: blocks at once, naming the runner's limit, as the real one does when it is over. */
const GUARD_ENTRY = `import { GUARD_LIMIT_MS } from './guard-runner.js';
console.error('its push-guard guard gave no answer within ' + GUARD_LIMIT_MS / 1000 + ' s');
process.exitCode = 2;
`;

/** The hook command each event runs, named as in the plugin's hooks.json, since dist-smoke picks its sample by command. */
const COMMANDS: Readonly<Record<string, string>> = {
  SessionStart: 'session-start',
  PreToolUse: 'push-guard',
  UserPromptSubmit: 'inbox-reminder',
  Stop: 'stop',
  Notification: 'unsampled',
};

function manifest(events: readonly string[]): string {
  const groupOf = (event: string) => [
    { hooks: [{ type: 'command', command: 'node', args: [`${PLUGIN_ROOT_VAR}/hook.mjs`, 'hook', COMMANDS[event] ?? event] }] },
  ];
  return JSON.stringify({ hooks: Object.fromEntries(events.map((event) => [event, groupOf(event)])) });
}

describe('dist-smoke-cli', () => {
  let repo: TempRepo;
  beforeEach(() => {
    repo = new TempRepo('dist-smoke').init();
  });
  afterEach(() => repo.remove());

  /** A built plugin with the repo's launchers running a stand-in CLI, and hooks that answer each event. */
  function writePlugin(events: readonly string[], refusedAdapters: readonly string[] = [], guardLimit: string = GUARD_LIMIT): void {
    repo.write('plugins/teamrig/.claude-plugin/plugin.json', JSON.stringify({ name: 'teamrig', version: VERSION }));
    repo.write('plugins/teamrig/package.json', JSON.stringify({ type: 'module' }));
    repo.write('plugins/teamrig/hooks/hooks.json', manifest(events));
    repo.write('plugins/teamrig/hook.mjs', HOOK);
    const dist: Readonly<Record<string, string>> = {
      'dist/cli/main.js': MAIN,
      'dist/cli/guard-main.js': GUARD_ENTRY,
      'dist/cli/guard-runner.js': guardLimit,
      'dist/cli/guard-worker.js': 'export {};\n',
      'dist/composition/adapters.js': TABLES,
      'dist/composition/loader.js': loaderOf(refusedAdapters),
      'dist/node_modules/@scope/dep/index.js': 'export const dep = 1;\n',
    };
    for (const [path, text] of Object.entries(dist)) repo.write(`plugins/teamrig/${path}`, text);
    const list = new Map(Object.entries(dist).map(([path, text]) => [path, clientFileHash(text)]));
    repo.write(`plugins/teamrig/${CLIENT_MANIFEST}`, clientManifestText(list));
    for (const launcher of LAUNCHERS) {
      repo.write(launcher, readFileSync(join(REPO_ROOT, ...launcher.split('/')), 'utf8'));
    }
  }

  it('passes a plugin whose launcher and hooks all run, with cmd.exe found on the PATH', () => {
    writePlugin(['SessionStart', 'PreToolUse', 'UserPromptSubmit', 'Stop']);
    chmodSync(join(repo.dir, ...POSIX_LAUNCHER.split('/')), 0o755);
    repo.git('add', '-A');
    repo.git('update-index', '--chmod=+x', POSIX_LAUNCHER);
    const result = repo.run(CLI, [], { ComSpec: undefined });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout, `dist-smoke: the launcher, every hook and every adapter run from the dist on ${process.platform}\n`);
  });

  it('lists a launcher that cannot start, a hook with no sample, a launcher committed without its executable bit and an adapter the dist cannot load', () => {
    writePlugin(['SessionStart', 'Notification'], ['jira']);
    repo.git('add', '-A');
    repo.git('update-index', '--chmod=-x', POSIX_LAUNCHER);
    // Neither launcher can start: the POSIX one has no executable bit, and cmd.exe is not where ComSpec says.
    const result = repo.run(CLI, [], { ComSpec: join(repo.outside, 'missing-cmd.exe') });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, new RegExp(`^dist-smoke: 5 problem\\(s\\) on ${process.platform}:$`, 'm'));
    assert.match(result.stdout, /^ {2}adapters: the connector adapter jira does not load from the dist: its index\.ts did not load$/m);
    assert.match(result.stdout, /^ {2}bin launcher --version: exit none: /m);
    assert.match(result.stdout, /^ {2}bin launcher with a multi-line argument: expected exit 64 and .*, got exit none /m);
    assert.match(result.stdout, /^ {2}Notification \(hook unsampled\): no smoke sample for hook unsampled; /m);
    assert.match(result.stdout, new RegExp(`^ {2}${POSIX_LAUNCHER} is committed with mode 100644, not 100755; `, 'm'));
  });

  it('lists a build the kit launcher would refuse to run: a node_modules outside dist/, or a dist file its list misses', () => {
    for (const [path, shown] of [
      ['plugins/teamrig/node_modules/dep/index.js', 'node_modules, node_modules/dep, node_modules/dep/index.js'],
      ['plugins/teamrig/dist/node_modules/@scope/dep/unlisted.js', 'dist/node_modules/@scope/dep/unlisted.js'],
    ] as const) {
      writePlugin(['SessionStart', 'PreToolUse', 'UserPromptSubmit', 'Stop']);
      repo.write(path, 'export {};\n');
      chmodSync(join(repo.dir, ...POSIX_LAUNCHER.split('/')), 0o755);
      repo.git('add', '-A');
      repo.git('update-index', '--chmod=+x', POSIX_LAUNCHER);
      const result = repo.run(CLI, [], { ComSpec: undefined });
      assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
      assert.equal(
        result.stdout,
        `dist-smoke: 1 problem(s) on ${process.platform}:\n  kit launcher: teamrig files changed: ${shown} not in the list; it would refuse every installed copy of this build\n`,
      );
      rmSync(join(repo.dir, 'plugins', 'teamrig'), { recursive: true, force: true });
    }
  });

  it('lists a build whose guards run at another limit, and leaves the built plugin as it was', () => {
    const built = 'export const GUARD_LIMIT_MS = 20_000;\n';
    writePlugin(['SessionStart', 'PreToolUse', 'UserPromptSubmit', 'Stop'], [], built);
    chmodSync(join(repo.dir, ...POSIX_LAUNCHER.split('/')), 0o755);
    repo.git('add', '-A');
    repo.git('update-index', '--chmod=+x', POSIX_LAUNCHER);
    const result = repo.run(CLI, [], { ComSpec: undefined });
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, new RegExp(`^dist-smoke: 2 problem\\(s\\) on ${process.platform}:$`, 'm'));
    assert.match(result.stdout, /^ {2}a guard that never answers: expected a block \(exit 2\) at 12 s, got exit 2: .* within 20 s$/m);
    assert.match(result.stdout, /^ {2}dist\/cli\/guard-runner\.js: expected the line .* got 20_000; rebuild the dist$/m);
    const dist = join(repo.dir, 'plugins', 'teamrig', 'dist', 'cli');
    assert.equal(readFileSync(join(dist, 'guard-runner.js'), 'utf8'), built);
    assert.equal(readFileSync(join(dist, 'guard-worker.js'), 'utf8'), 'export {};\n');
  });

  it('exits 2 when plugin.json declares no version', () => {
    for (const plugin of ['{"name": "teamrig"}', '[]']) {
      repo.write('plugins/teamrig/.claude-plugin/plugin.json', plugin);
      const result = repo.run(CLI);
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.stdout, 'dist-smoke: plugin.json has no version\n');
    }
  });

  it('exits 2 with the error when there is no plugin.json', () => {
    const result = repo.run(CLI);
    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stderr, /^dist-smoke: ENOENT/);
  });
});
