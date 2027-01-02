import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { APP, CliHarness, CONFIG_PATH, KIT, TEAM, type CliResult, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeCpuCounters } from '../../testing/fake-cpu-counters.ts';
import { FakeHttp } from '../../testing/fake-http.ts';
import { KEEP_FOCUS_ARGS_VAR } from '../../adapters/terminals/windows-terminal/scripts.ts';
import { FakeProcesses, NO_POWERSHELL } from '../../testing/fake-processes.ts';
import { normalisePath } from '../../testing/memory-files.ts';
import { ARCHIVE_FORMAT, sha256Hex } from '../../ui/archive.ts';
import { RELEASED_UI } from '../../ui/pin.ts';
import type { UiPin } from '../../ui/released.ts';
import { parseArgs, UsageError, type ParsedArgs } from '../args.ts';
import { COMMAND_FLAGS, COMMAND_SWITCHES } from '../run.ts';
import { EXIT, RefusedError } from '../runtime.ts';
import type { Sleep } from '../../core/lock.ts';
import type { UiGuard } from '../ui-guard.ts';
import type { UiIdleTicker } from '../ui-idle-ticker.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { UI_ERRORS_KEPT, UI_NOWHERE, UI_START_WAIT_MS, uiCommand, uiFailurePath, uiFailureShownPath, uiStartedPath } from './ui.ts';

const NODE = '/usr/bin/node';
const SCRIPT = '/opt/teamrig/dist/cli/main.js';
const VERSION = '0.77.0';
const URL = 'https://releases.example/pane/teamrig-ui.json';
const ARCHIVE = `${JSON.stringify({
  format: ARCHIVE_FORMAT,
  version: VERSION,
  interface: '1.0',
  entry: 'ui/main.js',
  files: [
    { path: 'package.json', text: '{"type":"module"}\n' },
    { path: 'ui/main.js', text: 'export {};\n' },
  ],
})}\n`;
const PIN: UiPin = { version: VERSION, url: URL, sha256: sha256Hex(new TextEncoder().encode(ARCHIVE)) };

/** Where the pinned UI installs under the kit home `home`, and so the script each start runs. */
function releasedEntry(home: string = KIT): string {
  return `${normalisePath(home)}/ui/${VERSION}-${PIN.sha256}/ui/main.js`;
}
const ENTRY = releasedEntry();

/** A release host that serves the pinned UI's archive. */
function serving(): FakeHttp {
  return new FakeHttp().answers('GET', URL, 200, ARCHIVE);
}

/**
 * Runs `teamrig <argv>` the way the CLI does, its line parsed with the CLI's own flags and a refusal or usage error
 * printed as the CLI prints it, but on `PIN` in place of the pin this teamrig ships, served by a fake release host.
 */
async function runUi(kit: CliHarness, argv: readonly string[], options: RunOptions = {}): Promise<CliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const runtime = kit.runtime({ http: serving(), ...options }, { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });
  try {
    const code = await uiCommand(PIN)(parseArgs(argv, COMMAND_FLAGS, COMMAND_SWITCHES), runtime);
    return { code, stdout, stderr };
  } catch (error) {
    if (error instanceof RefusedError) {
      return { code: EXIT.refused, stdout: [...stdout, `REFUSED ${error.message}`], stderr };
    }
    if (error instanceof UsageError) {
      return { code: EXIT.usage, stdout, stderr: [...stderr, error.message] };
    }
    throw error;
  }
}

/** `teamrig ui` with no flags, parsed as the CLI parses it, for specs that call `uiCommand` with their own ticker or guard. */
function uiArgs(): ParsedArgs {
  return parseArgs(['ui'], COMMAND_FLAGS, COMMAND_SWITCHES);
}

/** Each run's script, as an installed path reads on every OS, and the words after it. */
function argsRun(processes: FakeProcesses): readonly (readonly string[])[] {
  return processes.ran.map((ran) => [normalisePath(ran.args[0] ?? ''), ...ran.args.slice(1)]);
}

describe('teamrig ui', () => {
  it('runs the released UI under its own node, for every team, starting on the team here, in the caller’s folder', async () => {
    const processes = new FakeProcesses();
    const result = await runUi(new CliHarness(), ['ui'], { processes, env: { PATH: '/bin' } });
    assert.deepEqual(result, { code: 0, stdout: [], stderr: [] });
    assert.deepEqual(
      processes.ran.map((ran) => [ran.command, ran.cwd, ran.env]),
      [[NODE, APP, { TEAMRIG_HOME: KIT, PATH: '/bin', TEAMRIG_TEAM: 'app', TEAMRIG_CLI: SCRIPT, TEAMRIG_NODE: NODE }]],
    );
    assert.deepEqual(argsRun(processes), [[ENTRY]]);
  });

  it('starts the pin this teamrig ships, refusing it when its release cannot be fetched (T5129)', async () => {
    const processes = new FakeProcesses();
    const result = await new CliHarness().run(['ui'], { processes, http: new FakeHttp() });
    assert.equal(result.code, 2);
    assert.match(result.stdout.join('\n'), new RegExp(`^REFUSED the UI ${RELEASED_UI?.version.replaceAll('.', '\\.') ?? ''} could not be fetched`));
    assert.deepEqual(processes.ran, []);
  });

  it('runs the released UI even when the team config still names ui.path, which it reports (T5129)', async () => {
    const processes = new FakeProcesses();
    const result = await runUi(new CliHarness({ ...TEAM, ui: { path: resolve('/', 'pane', 'out', 'ui', 'main.js') } }), ['ui'], { processes });
    assert.equal(result.code, 0);
    assert.deepEqual(argsRun(processes), [[ENTRY]]);
  });

  it('runs the idle ticker while the UI runs here, stopped once it ends (T5634)', async () => {
    const processes = new FakeProcesses();
    const steps: string[] = [];
    const startTicker = (): UiIdleTicker => {
      steps.push(`start, ${processes.ran.length} run`);
      return { stop: () => steps.push(`stop, ${processes.ran.length} run`), ended: Promise.resolve() };
    };
    assert.equal(await uiCommand(PIN, startTicker)(uiArgs(), new CliHarness().runtime({ processes, http: serving() })), 0);
    assert.deepEqual(steps, ['start, 0 run', 'stop, 1 run']);
  });

  it('ends as ok, saying why, when its guard ended the UI, and prints the guard’s last problem (T5813)', async () => {
    const processes = new FakeProcesses();
    processes.onRun(NODE, { kind: 'exited', code: 1 });
    let stops = 0;
    const startGuard = (): UiGuard => ({
      reason: () => ({ kind: 'superseded', current: '9.0.0' }),
      problem: () => 'WARN the UI guard could not end 901: denied; the next look tries again',
      stop: () => {
        stops += 1;
      },
    });
    const harness = new CliHarness();
    const out: string[] = [];
    const err: string[] = [];
    const runtime = { ...harness.runtime({ processes, http: serving() }), out: { stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) } };
    const ticker = (): UiIdleTicker => ({ stop: () => undefined, ended: Promise.resolve() });
    assert.equal(await uiCommand(PIN, ticker, startGuard)(uiArgs(), runtime), 0);
    assert.match(out.join('\n'), /^ENDED the UI: teamrig 9\.0\.0 is installed/);
    assert.deepEqual(err, ['WARN the UI guard could not end 901: denied; the next look tries again']);
    assert.equal(stops, 1);
  });

  it('keeps the UI’s own exit when its guard ended nothing', async () => {
    const processes = new FakeProcesses();
    processes.onRun(NODE, { kind: 'exited', code: 3 });
    const startGuard = (): UiGuard => ({ reason: () => undefined, problem: () => undefined, stop: () => undefined });
    const ticker = (): UiIdleTicker => ({ stop: () => undefined, ended: Promise.resolve() });
    const runtime = new CliHarness().runtime({ processes, http: serving() });
    assert.equal(await uiCommand(PIN, ticker, startGuard)(uiArgs(), runtime), 1);
  });

  it('opens on the session --session names, by its id', async () => {
    const processes = new FakeProcesses();
    const result = await runUi(new CliHarness(), ['ui', '--session', 'app-alpha'], { processes });
    assert.equal(result.code, 0);
    assert.deepEqual(argsRun(processes), [[ENTRY, '--team', 'app', '--session', 'alpha']]);
  });

  it('refuses a session the team lacks and starts nothing', async () => {
    const processes = new FakeProcesses();
    const result = await runUi(new CliHarness(), ['ui', '--session', 'zulu'], { processes });
    assert.equal(result.code, 2);
    assert.deepEqual(processes.ran, []);
  });

  it('shows the team --team names from a folder of no team', async () => {
    const processes = new FakeProcesses();
    const cwd = resolve('/', 'elsewhere');
    const result = await runUi(new CliHarness(TEAM, null), ['ui', '--team', 'app'], { processes, cwd });
    assert.equal(result.code, 0);
    assert.deepEqual([argsRun(processes), processes.ran[0]?.cwd], [[[ENTRY, '--team', 'app']], cwd]);
  });

  it('refuses a --team that is no team id, or one with no config, and starts nothing', async () => {
    const processes = new FakeProcesses();
    const kit = new CliHarness();
    const bad = await runUi(kit, ['ui', '--team', join('..', 'app')], { processes });
    assert.equal(bad.code, 64);
    const none = await runUi(kit, ['ui', '--team', 'other'], { processes });
    assert.equal(none.code, 2);
    assert.match(none.stdout.join('\n'), /^REFUSED no team config/);
    assert.deepEqual(processes.ran, []);
  });

  it('is refused in a build that pins no release, saying so', async () => {
    const processes = new FakeProcesses();
    await assert.rejects(
      uiCommand(undefined)(parseArgs(['ui'], COMMAND_FLAGS), new CliHarness().runtime({ processes })),
      (error: unknown) => error instanceof RefusedError && /^no released UI is pinned in this teamrig; update teamrig /.test(error.message),
    );
    assert.deepEqual(processes.ran, []);
  });

  it('fails with the UI’s exit code named, and when node is gone or cannot start', async () => {
    const outcomes = [
      [{ kind: 'exited', code: 143 }, 'FAILED the UI exited with code 143'],
      [{ kind: 'missing' }, `FAILED ${NODE} is gone`],
      [{ kind: 'failed', error: 'EACCES' }, `FAILED ${NODE}: EACCES`],
    ] as const;
    for (const [outcome, line] of outcomes) {
      const processes = new FakeProcesses().onRun(NODE, outcome);
      const result = await runUi(new CliHarness(), ['ui'], { processes });
      assert.deepEqual([result.code, result.stderr], [1, [line]]);
    }
  });

  it('keeps the last of a failed UI’s error output, and names it once at the next run (T5404)', async () => {
    const kit = new CliHarness();
    const processes = new FakeProcesses().onRun(NODE, { kind: 'exited', code: 1, errors: 'TypeError: x is undefined\n    at main.js:3\n' });
    assert.equal((await runUi(kit, ['ui'], { processes })).code, 1);
    assert.equal(processes.ran[0]?.keepErrors, UI_ERRORS_KEPT);
    assert.equal(
      await kit.files.read(uiFailurePath(KIT)),
      [
        `at: ${new Date(kit.clock.now()).toISOString()}`,
        `teamrig: ${KIT_VERSION}`,
        `ui: ${VERSION}`,
        'failed: the UI exited with code 1',
        `stderr (its last ${UI_ERRORS_KEPT} characters at most):`,
        'TypeError: x is undefined\n    at main.js:3\n',
      ].join('\n'),
    );

    const next = await runUi(kit, ['ui'], { processes: new FakeProcesses() });
    assert.deepEqual(next, { code: 0, stdout: [`NOTE the last UI run failed; why, with its error output, is in ${uiFailureShownPath(KIT)}`], stderr: [] });
    assert.equal(await kit.files.read(uiFailurePath(KIT)), undefined);
    assert.match((await kit.files.read(uiFailureShownPath(KIT))) ?? '', /^failed: the UI exited with code 1$/m);
    assert.deepEqual((await runUi(kit, ['ui'], { processes: new FakeProcesses() })).stdout, []);
  });

  it('saves a UI run that could not start too, with no error output, and none when the guard ended it', async () => {
    const kit = new CliHarness();
    await runUi(kit, ['ui'], { processes: new FakeProcesses().onRun(NODE, { kind: 'missing' }) });
    assert.match((await kit.files.read(uiFailurePath(KIT))) ?? '', new RegExp(`^failed: ${NODE} is gone\nstderr: none\n$`, 'm'));

    const guarded = new CliHarness();
    const processes = new FakeProcesses().onRun(NODE, { kind: 'exited', code: 1, errors: 'killed' });
    const startGuard = (): UiGuard => ({ reason: () => ({ kind: 'superseded', current: '9.0.0' }), problem: () => undefined, stop: () => undefined });
    const ticker = (): UiIdleTicker => ({ stop: () => undefined, ended: Promise.resolve() });
    assert.equal(await uiCommand(PIN, ticker, startGuard)(uiArgs(), guarded.runtime({ processes, http: serving() })), 0);
    assert.equal(await guarded.files.read(uiFailurePath(KIT)), undefined);
  });

  describe('the released UI', () => {
    const CALLER_ENV = { PATH: '/bin', LANG: 'C.UTF-8', GH_TOKEN: 'token', NODE_OPTIONS: '--require /x.js' };

    it('fetches and installs the pinned UI once, then runs it with only the allowed variables', async () => {
      const kit = new CliHarness();
      const http = serving();
      const processes = new FakeProcesses();
      assert.equal((await runUi(kit, ['ui'], { processes, http, env: CALLER_ENV })).code, 0);
      assert.equal((await runUi(kit, ['ui'], { processes, http, env: CALLER_ENV })).code, 0);
      assert.equal(http.requests.length, 1);
      assert.deepEqual(
        processes.ran.map((ran) => [ran.command, normalisePath(ran.args[0] ?? ''), ran.args.slice(1), ran.env]),
        [0, 1].map(() => [NODE, ENTRY, [], { TEAMRIG_HOME: KIT, PATH: '/bin', LANG: 'C.UTF-8', TEAMRIG_TEAM: 'app', TEAMRIG_CLI: SCRIPT, TEAMRIG_NODE: NODE }]),
      );
    });

    it("hands on the mark of an agent's run when it shows here, so what it calls back tells that run, and an empty one is none", async () => {
      const processes = new FakeProcesses();
      await runUi(new CliHarness(), ['ui'], { processes, env: { ...CALLER_ENV, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's-1' } });
      await runUi(new CliHarness(), ['ui'], { processes, env: { ...CALLER_ENV, CLAUDECODE: '' } });
      const own = { TEAMRIG_HOME: KIT, PATH: '/bin', LANG: 'C.UTF-8', TEAMRIG_TEAM: 'app', TEAMRIG_CLI: SCRIPT, TEAMRIG_NODE: NODE };
      assert.deepEqual(processes.ran.map((ran) => ran.env), [{ ...own, CLAUDECODE: '1' }, own]);
    });

    it('is refused, starting nothing, when the fetched archive misses the pin or cannot be fetched', async () => {
      for (const [http, reason] of [
        [new FakeHttp().answers('GET', URL, 200, `${ARCHIVE} `), /^REFUSED the fetched UI 0\.77\.0 was refused: /],
        [new FakeHttp().answers('GET', URL, 404), /^REFUSED the UI 0\.77\.0 could not be fetched: the server answered 404$/],
      ] as const) {
        const processes = new FakeProcesses();
        const result = await runUi(new CliHarness(), ['ui'], { processes, http });
        assert.equal(result.code, 2);
        assert.match(result.stdout.join('\n'), reason);
        assert.deepEqual(processes.ran, []);
      }
    });
  });

  describe('--mode and ui.mode (T5105)', () => {
    const IN_TMUX = { ...TEAM, open: { terminal: 'tmux' } };
    // The window's UI carries this kit home, so it reads the same teams as the command that opened it.
    // A session named pins its team, so the window's UI is given it; with neither, the window covers every team.
    const WINDOW_ARGV = [NODE, SCRIPT, 'ui', '--mode', 'terminal', '--team', 'app', '--home', resolve(APP, KIT)];
    const WINDOW_ARGV_ALL = [NODE, SCRIPT, 'ui', '--mode', 'terminal', '--home', resolve(APP, KIT)];

    /** A kit whose opened window or split starts its UI while the command waits: the UI there writes the started mark. */
    function starting(config: ConstructorParameters<typeof CliHarness>[0]): { run: (argv: readonly string[], options?: RunOptions) => Promise<CliResult> } {
      const kit = new CliHarness(config);
      const sleep: Sleep = async (ms) => {
        await kit.clock.sleep(ms);
        await kit.files.write(uiStartedPath(KIT), `${JSON.stringify({ v: 1, at: new Date(kit.clock.now()).toISOString() })}\n`);
      };
      return { run: (argv, options = {}) => runUi(kit, argv, { ...options, sleep }) };
    }

    function opening(): { processes: FakeProcesses } {
      return { processes: new FakeProcesses().onStart('tmux', { kind: 'started', end: 'exited' }) };
    }

    it('fails, saying so, when the window opens but no UI starts in it (T5261)', async () => {
      const { processes } = opening();
      const result = await runUi(new CliHarness(IN_TMUX), ['ui', '--mode', 'window'], { processes });
      assert.deepEqual([result.code, result.stdout, result.stderr], [
        1,
        [],
        [`FAILED a tmux window opened, but no UI started in it within ${UI_START_WAIT_MS / 1000} s; run teamrig ui --mode terminal in a terminal to see why`],
      ]);
      assert.deepEqual(processes.ran, []);
    });

    it('takes no started mark older than the window it opened (T5261)', async () => {
      const kit = new CliHarness(IN_TMUX);
      await kit.files.write(uiStartedPath(KIT), '{"v":1,"at":"2030-01-08T09:00:00.000Z"}\n');
      const result = await runUi(kit, ['ui', '--mode', 'window'], opening());
      assert.deepEqual([result.code, result.stdout], [1, []]);
    });

    it('the UI command a window or split runs parses and reads the kit home its --home names (T5353)', async () => {
      const kit = new CliHarness();
      const openerHome = resolve('/', 'opener-kit');
      await kit.files.write(join(openerHome, 'teams', 'app', 'config.json'), (await kit.files.read(CONFIG_PATH)) ?? '');
      const processes = new FakeProcesses();
      // The new window's own environment names another kit home (KIT): only --home carries the one that opened it.
      const argv = [...WINDOW_ARGV.slice(2, WINDOW_ARGV.indexOf('--home')), '--home', openerHome];
      const result = await runUi(kit, argv, { processes });
      assert.deepEqual(result, { code: 0, stdout: [], stderr: [] });
      assert.deepEqual(argsRun(processes), [[releasedEntry(openerHome), '--team', 'app']]);
      assert.deepEqual(processes.ran.map((ran) => [ran.env['TEAMRIG_HOME'], ran.env['TEAMRIG_TEAM']]), [[openerHome, 'app']]);
      assert.notEqual(await kit.files.read(uiStartedPath(openerHome)), undefined);
      assert.equal(await kit.files.read(uiStartedPath(KIT)), undefined);
    });

    it('a UI run here marks itself started, for the run that opened its window (T5261)', async () => {
      const kit = new CliHarness();
      assert.equal((await runUi(kit, ['ui'], { processes: new FakeProcesses() })).code, 0);
      assert.deepEqual(JSON.parse((await kit.files.read(uiStartedPath(KIT))) ?? ''), { v: 1, at: new Date(kit.clock.now()).toISOString() });
    });

    it('opens Windows Terminal in a window of the UI’s own, never the team’s session window (T5249)', async () => {
      const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      const config = { ...TEAM, open: { terminal: 'windows-terminal', teamWindow: true } };
      const result = await starting(config).run(['ui', '--mode', 'window'], { processes });
      assert.deepEqual(result.stdout, ['OPENED the UI in a windows-terminal window']);
      assert.deepEqual(processes.started.map((started) => [started.command, started.args]), [
        ['wt.exe', ['-w', 'teamrig-ui', 'new-tab', '--title', 'teamrig ui', '-d', APP, '--', ...WINDOW_ARGV_ALL]],
      ]);
    });

    it('from a folder of no team, starts on the team the person last typed in (T5249)', async () => {
      const kit = new CliHarness(TEAM, null);
      kit.files.write(join(KIT, 'last-typed.json'), '{"v":1,"team":"app","session":"alpha","tab":"t","at":"2026-11-23T16:00:00.000Z"}\n');
      const processes = new FakeProcesses();
      const result = await runUi(kit, ['ui'], { processes, cwd: resolve('/', 'elsewhere') });
      assert.equal(result.code, 0);
      assert.deepEqual([argsRun(processes), processes.ran[0]?.env['TEAMRIG_TEAM']], [[[ENTRY]], 'app']);
    });

    it('from a folder of no team and no usable last-typed record, refuses naming each fix, and starts nothing (T6011)', async () => {
      const fixes = /^REFUSED no team here: create one with teamrig team create <team> .*set \$TEAMRIG_TEAM.*\.teamrig\.json/;
      for (const record of [undefined, '{"v":1,"team":"../app","session":"alpha","tab":"t","at":"2026-11-23T16:00:00.000Z"}\n']) {
        const kit = new CliHarness(TEAM, null);
        if (record !== undefined) {
          kit.files.write(join(KIT, 'last-typed.json'), record);
        }
        const processes = new FakeProcesses();
        const result = await runUi(kit, ['ui'], { processes, cwd: resolve('/', 'elsewhere') });
        assert.equal(result.code, EXIT.refused);
        assert.match(result.stdout.join('\n'), fixes);
        assert.deepEqual([processes.ran, processes.started], [[], []]);
      }
    });

    it('window opens a terminal window running the UI in terminal mode, on the session named, and runs nothing here', async () => {
      const { processes } = opening();
      const result = await starting(IN_TMUX).run(['ui', '--mode', 'window', '--session', 'alpha'], { processes });
      assert.deepEqual(result, { code: 0, stdout: ['OPENED the UI in a tmux window'], stderr: [] });
      assert.deepEqual(processes.started.map((started) => [started.command, started.args]), [
        ['tmux', ['new-window', '-c', APP, '-n', 'teamrig ui app', ...WINDOW_ARGV, '--session', 'alpha']],
      ]);
      assert.deepEqual(processes.ran, []);
    });

    it('takes the mode from ui.mode when --mode is absent, and --mode wins over it', async () => {
      const windowed = { ...IN_TMUX, ui: { mode: 'window' } };
      const fromConfig = opening();
      assert.equal((await starting(windowed).run(['ui'], fromConfig)).code, 0);
      assert.deepEqual([fromConfig.processes.started.length, fromConfig.processes.ran.length], [1, 0]);
      const overridden = opening();
      assert.equal((await runUi(new CliHarness(windowed), ['ui', '--mode', 'terminal'], overridden)).code, 0);
      assert.deepEqual([overridden.processes.started.length, overridden.processes.ran.length], [0, 1]);
    });

    it('both opens the window and then shows the UI here too', async () => {
      const { processes } = opening();
      const result = await starting(IN_TMUX).run(['ui', '--mode', 'both'], { processes });
      assert.deepEqual([result.code, result.stdout], [0, ['OPENED the UI in a tmux window']]);
      assert.deepEqual(processes.started[0]?.args.slice(5), WINDOW_ARGV_ALL);
      assert.deepEqual(argsRun(processes), [[ENTRY]]);
    });

    it('falls back to this terminal, saying why, when no window can open', async () => {
      const processes = new FakeProcesses();
      const result = await runUi(new CliHarness(IN_TMUX), ['ui', '--mode', 'window'], { processes });
      assert.deepEqual([result.code, result.stdout], [0, ['NOTE no terminal window opened (tmux: tmux is not installed); the UI shows in this terminal']]);
      assert.deepEqual(argsRun(processes), [[ENTRY]]);
    });

    it('opens no window on a UI that cannot start', async () => {
      const processes = new FakeProcesses().onStart('tmux', { kind: 'started', end: 'exited' });
      const result = await runUi(new CliHarness(IN_TMUX), ['ui', '--mode', 'window'], { processes, http: new FakeHttp().answers('GET', URL, 404) });
      assert.equal(result.code, 2);
      assert.deepEqual([processes.started, processes.ran], [[], []]);
    });

    describe('run with no terminal of its own, as from an AI CLI’s shell tool', () => {
      const TMUX_ENV = { TMUX: '/tmp/tmux-1/default,1,0' };

      it('terminal splits the session’s tmux pane, the focus kept on it, and runs nothing here', async () => {
        const { processes } = opening();
        const result = await starting(TEAM).run(['ui', '--session', 'alpha'], { processes, env: TMUX_ENV, interactive: false });
        assert.deepEqual(result, { code: 0, stdout: ['OPENED the UI in a split of this tmux window'], stderr: [] });
        assert.deepEqual(processes.started.map((started) => [started.command, started.args]), [
          ['tmux', ['split-window', '-h', '-d', '-c', APP, ...WINDOW_ARGV, '--session', 'alpha']],
        ]);
        assert.deepEqual(processes.ran, []);
      });

      it('terminal opens a window, saying why, when the terminal cannot split', async () => {
        const { processes } = opening();
        const result = await starting(IN_TMUX).run(['ui'], { processes, interactive: false });
        assert.deepEqual(result.stdout, [
          'NOTE no split of this terminal opened (this run works in no terminal that splits its own pane)',
          'OPENED the UI in a tmux window',
        ]);
        assert.deepEqual(processes.started.map((started) => started.args[0]), ['new-window']);
        assert.deepEqual(processes.ran, []);
      });

      it("is refused to an agent while the host's CPU is full, opens with a warning for a person, and asks nothing in a person's terminal (T8427)", async () => {
        const FULL = 'host CPU 100% busy; nothing new starts over 95% (host.cpuMaxPct)';
        const on = async (env: Readonly<Record<string, string>>, interactive: boolean): Promise<{ readonly result: CliResult; readonly processes: FakeProcesses; readonly reads: number }> => {
          const { processes } = opening();
          const kit = new CliHarness(TEAM);
          const cpu = new FakeCpuCounters(kit.clock, 100);
          const result = await runUi(kit, ['ui', '--mode', 'terminal'], { processes, env, interactive, cpu });
          return { result, processes, reads: cpu.reads };
        };
        const agent = await on({ ...TMUX_ENV, CLAUDECODE: '1' }, false);
        assert.deepEqual(agent.result, { code: EXIT.refused, stdout: [], stderr: [`REFUSED no room on the host to open the UI: ${FULL}. Try again once it has room: teamrig pipeline shows what runs`] });
        assert.deepEqual([agent.processes.started, agent.processes.ran], [[], []]);
        const person = await on(TMUX_ENV, false);
        assert.equal(person.result.stderr[0], `WARN the UI opens on a full host: ${FULL}`);
        assert.equal((await on({}, true)).reads, 0);
      });

      it('is refused, running no UI here, when nothing opens beside the session or in a window (T5760)', async () => {
        const processes = new FakeProcesses();
        const result = await runUi(new CliHarness(IN_TMUX), ['ui'], { processes, interactive: false });
        assert.deepEqual(result, {
          code: EXIT.refused,
          stdout: [
            'NOTE no split of this terminal opened (this run works in no terminal that splits its own pane)',
            'NOTE no terminal window opened (tmux: tmux is not installed); nothing else can show the UI from here',
          ],
          stderr: [UI_NOWHERE],
        });
        assert.deepEqual(processes.ran, []);
      });

      it('window is refused, running no UI here, when neither its window nor a split opens (T5760)', async () => {
        const processes = new FakeProcesses();
        const result = await runUi(new CliHarness(IN_TMUX), ['ui', '--mode', 'window'], { processes, interactive: false });
        assert.equal(result.code, EXIT.refused);
        assert.deepEqual(result.stderr, [UI_NOWHERE]);
        assert.deepEqual(processes.ran, []);
      });

      it('both is done with its window when no split opens, running no UI here (T5760)', async () => {
        const { processes } = opening();
        const result = await starting(IN_TMUX).run(['ui', '--mode', 'both'], { processes, interactive: false });
        assert.deepEqual(result, {
          code: 0,
          stdout: ['OPENED the UI in a tmux window', 'NOTE no split of this terminal opened (this run works in no terminal that splits its own pane)'],
          stderr: [],
        });
        assert.deepEqual(processes.ran, []);
      });

      it('both opens the window and the split, and runs nothing here', async () => {
        const { processes } = opening();
        const result = await starting(IN_TMUX).run(['ui', '--mode', 'both'], { processes, env: TMUX_ENV, interactive: false });
        assert.deepEqual(result.stdout, ['OPENED the UI in a tmux window', 'OPENED the UI in a split of this tmux window']);
        assert.deepEqual(processes.started.map((started) => started.args[0]), ['new-window', 'split-window']);
        assert.deepEqual(processes.ran, []);
      });

      it("hands neither the window nor the split the mark of an agent's run, as the person works there", async () => {
        const { processes } = opening();
        const result = await starting(IN_TMUX).run(['ui', '--mode', 'both'], { processes, env: { ...TMUX_ENV, CLAUDECODE: '1' }, interactive: false });
        assert.equal(result.code, 0);
        const own = { TEAMRIG_HOME: KIT, ...TMUX_ENV };
        assert.deepEqual(processes.started.map((started) => started.env), [own, own]);
      });

      it('window falls back to a tab beside the session when no window opens', async () => {
        const processes = new FakeProcesses();
        const config = { ...TEAM, open: { terminal: 'gnome-terminal' } };
        const result = await starting(config).run(['ui', '--mode', 'window'], { processes, env: { WT_SESSION: 'guid' }, interactive: false });
        assert.deepEqual(result.stdout, ['NOTE no terminal window opened (gnome-terminal: gnome-terminal is not installed); the UI shows beside the session', 'OPENED the UI in a new tab of this windows-terminal window']);
        assert.deepEqual([processes.ran.length, processes.ranHidden.length], [0, 1], 'only the script that opens the tab runs; no UI runs here');
      });

      describe("in Windows Terminal, whose split-pane splits the focused tab, not the session's (T5831)", () => {
        const WT_ENV = { WT_SESSION: 'guid' };

        it('terminal opens a new tab of the most recent window through the keep-focus script, never split-pane, and runs no UI here', async () => {
          const processes = new FakeProcesses();
          const result = await starting(TEAM).run(['ui', '--session', 'alpha'], { processes, env: WT_ENV, interactive: false });
          assert.deepEqual(result, { code: 0, stdout: ['OPENED the UI in a new tab of this windows-terminal window'], stderr: [] });
          assert.deepEqual(processes.started, [], 'wt.exe starts only through the keep-focus script');
          const launches = processes.ranHidden.map((ran) => ran.env?.[KEEP_FOCUS_ARGS_VAR] ?? '');
          assert.equal(launches.length, 1);
          assert.match(launches[0] ?? '', /^-w 0 new-tab --title /);
          assert.doesNotMatch(launches[0] ?? '', /split-pane/);
        });

        it('still splits tmux run inside Windows Terminal: its split names the session’s own pane', async () => {
          const processes = new FakeProcesses().onStart('tmux', { kind: 'started', end: 'exited' });
          const result = await starting(TEAM).run(['ui'], { processes, env: { ...WT_ENV, TMUX: '/tmp/tmux-1/default,1,0' }, interactive: false });
          assert.deepEqual(result.stdout, ['OPENED the UI in a split of this tmux window']);
          assert.deepEqual(processes.started.map((started) => started.args[0]), ['split-window']);
        });

        it('says why no tab opened, then tries a window, and is refused when none opens', async () => {
          const processes = new FakeProcesses().onRun('powershell.exe', NO_POWERSHELL);
          const config = { ...TEAM, open: { terminal: 'gnome-terminal' } };
          const result = await runUi(new CliHarness(config), ['ui'], { processes, env: WT_ENV, interactive: false });
          assert.deepEqual(result, {
            code: EXIT.refused,
            stdout: [
              'NOTE no tab of this terminal opened (windows-terminal: Windows Terminal is not installed)',
              'NOTE no terminal window opened (gnome-terminal: gnome-terminal is not installed); nothing else can show the UI from here',
            ],
            stderr: [UI_NOWHERE],
          });
        });
      });
    });

    it('refuses a --mode that is no mode, starting nothing', async () => {
      const { processes } = opening();
      const result = await runUi(new CliHarness(IN_TMUX), ['ui', '--mode', 'tab'], { processes });
      assert.equal(result.code, 64);
      assert.match(result.stderr.join('\n'), /--mode tab is no UI mode: expected one of terminal, window, both/);
      assert.deepEqual([processes.started, processes.ran], [[], []]);
    });
  });

  it('takes no positional word', async () => {
    const processes = new FakeProcesses();
    const result = await runUi(new CliHarness(), ['ui', 'alpha'], { processes });
    assert.equal(result.code, 64);
    assert.deepEqual(processes.ran, []);
  });
});
