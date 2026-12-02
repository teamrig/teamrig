import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { INSTALLED, KIT, KIT_REFUSES, NOT_INSTALLED, PLUGIN_ONLY, writeKit, type KitFixture } from '../testing/kit-fixture.ts';
import { CACHE_FIELDS_FILE, CACHED_LINE_MS, CACHED_LINES_FOLDER, STATUS_LINE_CACHE_FORMAT, statusLineCacheDir } from './cache.ts';
import { LAUNCHER_SCRIPT, launcherPath } from './launcher.ts';

const MAIN = fileURLToPath(new URL('../cli/main.ts', import.meta.url));
/** A stand-in CLI that prints the words and input it was given. */
const ECHO_CLI = "let input = ''; for await (const chunk of process.stdin) input += chunk;\nprocess.stdout.write(JSON.stringify({ argv: process.argv.slice(2), input }));\n";

/** Runs the real launcher with Node from the bin folder of a temp kit home, beside the fixture's Claude Code config. */
function launch(fixture: KitFixture, args: readonly string[], input: string): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const root = mkdtempSync(join(tmpdir(), 'teamrig-launcher-'));
  try {
    const { kitHome, configDir } = writeKit(root, fixture, ECHO_CLI);
    const launcher = launcherPath(kitHome);
    writeFileSync(launcher, LAUNCHER_SCRIPT);
    const result = spawnSync(process.execPath, [launcher, ...args], {
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, TEAMRIG_HOME: kitHome, TEAMRIG_TEAM: 'app' },
      cwd: root,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('statusline launcher', () => {
  it('lives in the kit home bin folder', () => {
    assert.equal(launcherPath(join('/', 'kit')), join('/', 'kit', 'bin', 'statusline.mjs'));
  });

  it('runs teamrig statusline through the kit launcher, else the plugin list, on the same input, with --pass when given', () => {
    for (const fixture of INSTALLED) {
      const plain = launch(fixture, [], '{"a":1}');
      assert.deepEqual([plain.status, JSON.parse(plain.stdout)], [0, { argv: ['statusline'], input: '{"a":1}' }], JSON.stringify(fixture));
      const passing = launch(fixture, ['--pass'], '{"a":1}');
      assert.deepEqual(JSON.parse(passing.stdout), { argv: ['statusline', '--pass'], input: '{"a":1}' });
    }
  });

  it('never breaks the status bar: nothing found, a failed run or a kit launcher refusing still exit 0', () => {
    for (const fixture of [...NOT_INSTALLED, { ...KIT, cliText: 'process.exit(3);\n' }, KIT_REFUSES]) {
      const plain = launch(fixture, [], '{"a":1}');
      assert.equal(plain.status, 0);
      assert.match(plain.stdout, /^teamrig (not found|failed)\n$/);
      assert.match(plain.stderr, /teamrig statusline: teamrig (not found|failed)/);
      assert.deepEqual([launch(fixture, ['--pass'], '{"a":1}').stdout], ['{"a":1}']);
    }
  });

  describe('its line cache', () => {
    /** A stand-in CLI that counts its runs in the file `RUNS_FILE` names and prints its words and how many runs. */
    const COUNTING_CLI =
      "import { appendFileSync, readFileSync } from 'node:fs';\nlet input = ''; for await (const chunk of process.stdin) input += chunk;\n" +
      "appendFileSync(process.env.RUNS_FILE, 'x');\nprocess.stdout.write(JSON.stringify({ argv: process.argv.slice(2), runs: readFileSync(process.env.RUNS_FILE, 'utf8').length }) + '\\n');\n";
    const FIELDS = { v: STATUS_LINE_CACHE_FORMAT, session: ['session_id'], fields: [['session_id'], ['model', 'display_name']] };
    let costs = 0;

    /** A status input; its cost changes at every call, as Claude Code's does, and no field names it. */
    function status(session: string, model = 'Opus'): string {
      costs += 1;
      return `${JSON.stringify({ session_id: session, model: { display_name: model }, cost: { total_cost_usd: costs } })}\n`;
    }

    interface CacheKit {
      readonly kitHome: string;
      readonly run: (args: readonly string[], input: string) => { readonly status: number | null; readonly stdout: string };
    }

    /** A temp kit home holding the launcher, the counting CLI and, unless undefined, the fields the core names. */
    function withKit(fields: unknown, body: (kit: CacheKit) => void): void {
      const root = mkdtempSync(join(tmpdir(), 'teamrig-launcher-'));
      try {
        const { kitHome, configDir } = writeKit(root, KIT, COUNTING_CLI);
        const launcher = launcherPath(kitHome);
        writeFileSync(launcher, LAUNCHER_SCRIPT);
        if (fields !== undefined) {
          mkdirSync(statusLineCacheDir(kitHome), { recursive: true });
          writeFileSync(join(statusLineCacheDir(kitHome), CACHE_FIELDS_FILE), JSON.stringify(fields));
        }
        const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir, TEAMRIG_HOME: kitHome, RUNS_FILE: join(root, 'runs') };
        body({
          kitHome,
          run: (args, input) => {
            const result = spawnSync(process.execPath, [launcher, ...args], { input, encoding: 'utf8', env, cwd: root });
            return { status: result.status, stdout: result.stdout };
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    function runsOf(stdout: string): unknown {
      const printed: unknown = JSON.parse(stdout);
      return printed !== null && typeof printed === 'object' && 'runs' in printed ? printed.runs : undefined;
    }

    it('shows the last line again, without starting the CLI, while the named fields hold; other fields may change', () => {
      withKit(FIELDS, (kit) => {
        const first = kit.run([], status('s1'));
        assert.deepEqual([first.status, runsOf(first.stdout)], [0, 1]);
        assert.deepEqual(kit.run([], status('s1')), { status: 0, stdout: first.stdout });
        assert.equal(runsOf(kit.run([], status('s1', 'Fable')).stdout), 2, 'a named field changed');
        assert.equal(runsOf(kit.run([], status('s2', 'Fable')).stdout), 3, 'another session has its own line');
        assert.equal(runsOf(kit.run([], status('s1', 'Fable')).stdout), 2, "the first session's line is still kept");
      });
    });

    it('starts the CLI again once the line is CACHED_LINE_MS old, or kept in another format', () => {
      const changes = [{ at: Date.now() - CACHED_LINE_MS - 1 }, { v: STATUS_LINE_CACHE_FORMAT + 1 }];
      for (const change of changes) {
        withKit(FIELDS, (kit) => {
          kit.run([], status('s1'));
          const file = join(statusLineCacheDir(kit.kitHome), CACHED_LINES_FOLDER, 's1.json');
          const entry: unknown = JSON.parse(readFileSync(file, 'utf8'));
          assert.ok(entry !== null && typeof entry === 'object');
          writeFileSync(file, JSON.stringify({ ...entry, ...change }));
          assert.equal(runsOf(kit.run([], status('s1')).stdout), 2, JSON.stringify(change));
        });
      }
    });

    it('with --pass, passes the current input on while the fields hold, keyed apart from the plain line', () => {
      withKit(FIELDS, (kit) => {
        const first = kit.run(['--pass'], status('s1'));
        assert.deepEqual(JSON.parse(first.stdout), { argv: ['statusline', '--pass'], runs: 1 });
        const input = status('s1');
        assert.deepEqual(kit.run(['--pass'], input), { status: 0, stdout: input });
        assert.equal(runsOf(kit.run([], status('s1')).stdout), 2);
      });
    });

    it('runs the CLI every time with no fields named, a bad fields file, an unreadable input or a session id that is no file name', () => {
      const cases: ReadonlyArray<readonly [unknown, string]> = [
        [undefined, status('s1')],
        [{ ...FIELDS, session: 'session_id' }, status('s1')],
        [{ ...FIELDS, v: STATUS_LINE_CACHE_FORMAT + 1 }, status('s1')],
        [FIELDS, 'not json\n'],
        [FIELDS, status('..')],
        [FIELDS, status('a/b')],
        [FIELDS, JSON.stringify({ model: { display_name: 'Opus' } })],
      ];
      for (const [fields, input] of cases) {
        withKit(fields, (kit) => {
          kit.run([], input);
          assert.equal(runsOf(kit.run([], input).stdout), 2, `${JSON.stringify(fields)} ${input}`);
        });
      }
    });
  });

  it('with the real CLI and --pass, saves nothing it cannot read and passes the input on', () => {
    const viaMain = `await import(${JSON.stringify(pathToFileURL(MAIN).href)});\n`;
    for (const fixture of [KIT, PLUGIN_ONLY]) {
      const result = launch({ ...fixture, cliText: viaMain }, ['--pass'], '{"model":{}}\n');
      assert.deepEqual([result.status, result.stdout], [0, '{"model":{}}\n']);
    }
  });
});
