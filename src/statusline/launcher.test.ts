import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { INSTALLED, KIT, KIT_REFUSES, NOT_INSTALLED, PLUGIN_ONLY, writeKit, type KitFixture } from '../testing/kit-fixture.ts';
import { LAUNCHER_SCRIPT, launcherPath } from './launcher.ts';

const MAIN = fileURLToPath(new URL('../cli/main.ts', import.meta.url));
/** A stand-in CLI that prints the words and input it was given. */
const ECHO_CLI = "let input = ''; for await (const chunk of process.stdin) input += chunk;\nprocess.stdout.write(JSON.stringify({ argv: process.argv.slice(2), input }));\n";

/**
 * A stand-in kit launcher: like the real one (src/kit/launcher.ts isRunBy), it runs `body` only when Node runs the file
 * itself, never when the status line launcher imports it, and it exports `exports`.
 */
function asKitLauncher(body: string, exports = ''): string {
  return [
    "import { realpathSync } from 'node:fs';",
    "import { fileURLToPath } from 'node:url';",
    exports,
    'const self = fileURLToPath(import.meta.url);',
    'if (process.argv[1] !== undefined && realpathSync.native(process.argv[1]) === realpathSync.native(self)) {',
    body,
    '}',
    '',
  ].join('\n');
}

/** The fixture with its kit launcher made a stand-in one (asKitLauncher) of its CLI text; its plugins keep that text. */
function withKitLauncher(fixture: KitFixture): KitFixture {
  if (fixture.kitLauncher !== true) return fixture;
  const cli = fixture.cliText ?? ECHO_CLI;
  return { ...fixture, cliText: asKitLauncher(cli), pluginText: fixture.pluginText ?? cli };
}

/**
 * The exports of a kit launcher that runs `entry.mjs` of the kit home in the importing process, as the real `launch`
 * does once the install checks out; it refuses through the host's exit when STAND_IN_REFUSES is set. It leaves the kit
 * home where the entry finds it only within one process.
 */
const LAUNCH_EXPORTS = [
  "import { join } from 'node:path';",
  'export const textHash = (text) => String(text.length);',
  'export const nodeLauncherFiles = {};',
  'export async function launch(host) {',
  "  if (process.env.STAND_IN_REFUSES === '1') return host.exit(1);",
  '  globalThis.standInKitHome = host.kitHome;',
  "  await host.run(join(host.kitHome, 'entry.mjs'), host.argv.slice(2));",
  '}',
].join('\n');

/** An entry that prints what it was given, and the kit home only the process that imported the launcher holds. */
const SHARED_ENTRY = "let input = ''; for await (const chunk of process.stdin) input += chunk;\nprocess.stdout.write(JSON.stringify({ kitHome: globalThis.standInKitHome, argv: process.argv.slice(2), input }));\n";

/** What a run of the launcher gave, with the real path of the temp kit home it ran in. */
interface LaunchResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly kitHome: string;
}

/**
 * Runs the real launcher with Node from the bin folder of a temp kit home, beside the fixture's Claude Code config;
 * `kitFiles` are written into the kit home, `env` added to the run's.
 */
function launch(fixture: KitFixture, args: readonly string[], input: string, kitFiles: Readonly<Record<string, string>> = {}, env: Readonly<Record<string, string>> = {}): LaunchResult {
  const root = mkdtempSync(join(tmpdir(), 'teamrig-launcher-'));
  try {
    const { kitHome, configDir } = writeKit(root, withKitLauncher(fixture), ECHO_CLI);
    for (const [name, text] of Object.entries(kitFiles)) writeFileSync(join(kitHome, name), text);
    const launcher = launcherPath(kitHome);
    writeFileSync(launcher, LAUNCHER_SCRIPT);
    const result = spawnSync(process.execPath, [launcher, ...args], {
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, TEAMRIG_HOME: kitHome, TEAMRIG_TEAM: 'app', ...env },
      cwd: root,
    });
    // Node's loader runs a script by its real path as fs.realpathSync reads it, so the launcher names its kit home that
    // way: macOS's /var link resolved to /private/var, a Windows 8.3 short name kept (realpathSync.native expands it).
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, kitHome: realpathSync(kitHome) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('statusline launcher', () => {
  it('lives in the kit home bin folder', () => {
    assert.equal(launcherPath(join('/', 'kit')), join('/', 'kit', 'bin', 'statusline.mjs'));
  });

  it('runs the lean entry through the kit launcher, else teamrig statusline from the plugin list, on the same input, with --pass when given', () => {
    for (const fixture of INSTALLED) {
      const words = fixture.kitLauncher === true ? ['--launcher-entry', 'statusline'] : ['statusline'];
      const plain = launch(fixture, [], '{"a":1}');
      assert.deepEqual([plain.status, JSON.parse(plain.stdout)], [0, { argv: words, input: '{"a":1}' }], JSON.stringify(fixture));
      const passing = launch(fixture, ['--pass'], '{"a":1}');
      assert.deepEqual(JSON.parse(passing.stdout), { argv: [...words, '--pass'], input: '{"a":1}' });
    }
  });

  it("runs the lean entry in its own process through the kit launcher's launch, on the unread input, with --pass when given", () => {
    const kitFiles = { 'bin/teamrig.mjs': asKitLauncher(ECHO_CLI, LAUNCH_EXPORTS), 'entry.mjs': SHARED_ENTRY };
    for (const args of [[], ['--pass']]) {
      const result = launch(KIT, args, '{"a":1}', kitFiles);
      assert.deepEqual([result.status, JSON.parse(result.stdout), result.stderr], [0, { kitHome: result.kitHome, argv: args, input: '{"a":1}' }, '']);
    }
  });

  it('runs the child processes on the whole input when the kit launcher refuses in its process, saying nothing twice', () => {
    const kitFiles = { 'bin/teamrig.mjs': asKitLauncher(ECHO_CLI, LAUNCH_EXPORTS), 'entry.mjs': SHARED_ENTRY };
    const result = launch(KIT, ['--pass'], '{"a":1}', kitFiles, { STAND_IN_REFUSES: '1' });
    assert.deepEqual([result.status, JSON.parse(result.stdout), result.stderr], [0, { argv: ['--launcher-entry', 'statusline', '--pass'], input: '{"a":1}' }, '']);
  });

  it('runs nothing again when the entry failed in its process, and still exits 0', () => {
    const kitFiles = { 'bin/teamrig.mjs': asKitLauncher(ECHO_CLI, LAUNCH_EXPORTS), 'entry.mjs': "throw new Error('entry broke');\n" };
    const plain = launch(KIT, [], '{"a":1}', kitFiles);
    assert.deepEqual([plain.status, plain.stdout, plain.stderr], [0, 'teamrig failed\n', 'teamrig statusline: teamrig failed\n']);
    assert.deepEqual([launch(KIT, ['--pass'], '{"a":1}', kitFiles).stdout], ['']);
  });

  it("names what the kit launcher exports, and hands launch every part of the process it runs in", async () => {
    const kit = await import('../kit/launcher.ts');
    assert.deepEqual([typeof kit.launch, typeof kit.textHash, typeof kit.nodeLauncherFiles], ['function', 'function', 'object']);
    const parts = Object.keys(kit.processLauncher(fileURLToPath(new URL('../kit/launcher.ts', import.meta.url))));
    for (const part of parts) assert.match(LAUNCHER_SCRIPT, new RegExp(`^ {6}${part}: `, 'm'), part);
  });

  it('runs teamrig statusline when an older kit launcher has no lean entry', () => {
    const older = `if (process.argv[2] === '--launcher-entry') process.exit(1);\n${ECHO_CLI}`;
    const result = launch({ ...KIT, cliText: older }, ['--pass'], '{"a":1}');
    assert.deepEqual([result.status, JSON.parse(result.stdout)], [0, { argv: ['statusline', '--pass'], input: '{"a":1}' }]);
  });

  it("runs a plugin's lean entry when it ships one, and teamrig statusline when that entry fails", () => {
    const lean = "process.stdout.write('lean ' + JSON.stringify(process.argv.slice(2)));\n";
    assert.equal(launch({ ...PLUGIN_ONLY, entryText: lean }, [], '{"a":1}').stdout, 'lean []');
    assert.equal(launch({ ...PLUGIN_ONLY, entryText: lean }, ['--pass'], '{"a":1}').stdout, 'lean ["--pass"]');
    const failing = launch({ ...PLUGIN_ONLY, entryText: 'process.exit(2);\n' }, [], '{"a":1}');
    assert.deepEqual([failing.status, JSON.parse(failing.stdout)], [0, { argv: ['statusline'], input: '{"a":1}' }]);
  });

  it('never breaks the status bar: nothing found, a failed run or a kit launcher refusing still exit 0', () => {
    const refusingBesideEntry: KitFixture = { ...KIT_REFUSES, entryText: "process.stdout.write('unchecked entry ran');\n" };
    for (const fixture of [...NOT_INSTALLED, { ...KIT, cliText: 'process.exit(3);\n' }, KIT_REFUSES, refusingBesideEntry]) {
      const plain = launch(fixture, [], '{"a":1}');
      assert.equal(plain.status, 0);
      assert.match(plain.stdout, /^teamrig (not found|failed)\n$/);
      assert.match(plain.stderr, /teamrig statusline: teamrig (not found|failed)/);
      assert.deepEqual([launch(fixture, ['--pass'], '{"a":1}').stdout], ['{"a":1}']);
    }
  });

  it('with the real CLI and --pass, saves nothing it cannot read and passes the input on', () => {
    const viaMain = `await import(${JSON.stringify(pathToFileURL(MAIN).href)});\n`;
    for (const fixture of [KIT, PLUGIN_ONLY]) {
      const result = launch({ ...fixture, cliText: viaMain }, ['--pass'], '{"model":{}}\n');
      assert.deepEqual([result.status, result.stdout], [0, '{"model":{}}\n']);
    }
  });
});
