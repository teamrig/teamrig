import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { RunRequest, RunResult } from './dist-smoke.ts';
import { spawnRun } from './spawn-run.ts';
import { RecordingMark } from '../../src/testing/recording-mark.ts';
import type { EndOutcome, ProcessInfo } from '../../src/open/session-processes.ts';
import {
  awaitScratchProcesses,
  cmdArg,
  freshInstall,
  inheritedValue,
  installEnv,
  installSteps,
  kitHomeUnder,
  layoutOf,
  processesUnder,
  removeScratchHome,
  teamrigRequest,
  type InstallInput,
  type ScratchProcessPorts,
} from './fresh-install.ts';

const HOME = join('scratch', 'home');
const { clone, plugin, project } = layoutOf(HOME);
const DIST = join('work', 'teamrig', 'plugins', 'teamrig', 'dist');

function inputOf(platform: NodeJS.Platform): InstallInput {
  return { platform, source: 'file:///work/teamrig', dist: DIST, home: HOME, path: join('usr', 'bin'), nodePath: 'node', comspec: 'cmd.exe' };
}

/** hooks.json with one exec-form hook per event, as the plugin ships it. */
const MANIFEST = {
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/hooks/main.js', 'hook', 'session-start'] }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/hooks/main.js', 'hook', 'push-guard'] }] }],
  },
};

interface Call {
  readonly request: RunRequest;
  readonly cwd: string;
}

/**
 * A runner that answers each install step with the text it expects and each hook with nothing, recording every
 * call; `override` changes the answer to the step or hook one of whose args is it exactly (`sessions` is no match for
 * team create's `--sessions`).
 */
function fakeRunner(input: InstallInput, override?: { readonly arg: string; readonly result: RunResult }): { readonly calls: Call[]; readonly run: (request: RunRequest, cwd: string) => RunResult } {
  const expected = new Map(installSteps(input).map((step) => [JSON.stringify(step.request), step.expect ?? '']));
  const calls: Call[] = [];
  return {
    calls,
    run: (request, cwd) => {
      calls.push({ request, cwd });
      if (override !== undefined && request.args.includes(override.arg)) {
        return override.result;
      }
      return { status: 0, stdout: expected.get(JSON.stringify(request)) ?? '', stderr: '' };
    },
  };
}

/** The clone's guards took the smokes' longer limit. */
const STRETCHED = (): undefined => undefined;

describe('installSteps', () => {
  it('clones the source into the home, then runs a bare teamrig from the PATH in the new project', () => {
    const steps = installSteps(inputOf('linux'));
    assert.deepEqual(steps[0], {
      label: 'git clone, no login',
      request: { file: 'git', args: ['clone', '-q', '--depth', '1', 'file:///work/teamrig', clone], input: '' },
      cwd: HOME,
    });
    // main tracks no dist (T4355): the release branch adds the built one, which this step copies into the clone.
    const copy = steps[1];
    assert.ok(copy !== undefined);
    assert.equal(copy.label, 'copy in the built dist, as the release branch carries it');
    assert.equal(copy.request.file, 'node');
    assert.deepEqual(copy.request.args.slice(2), [DIST, join(plugin, 'dist')]);
    assert.equal(copy.cwd, HOME);
    // The new project holds no file, so its first commit is an empty one: a plain commit there exits 1.
    assert.deepEqual(steps.find((step) => step.label === 'git commit the project'), {
      label: 'git commit the project',
      request: { file: 'git', args: ['commit', '-q', '--allow-empty', '-m', 'init'], input: '' },
      cwd: project,
    });
    const create = steps.find((step) => step.label === 'team create');
    assert.deepEqual(create, {
      label: 'team create',
      request: { file: 'teamrig', args: ['team', 'create', 'demo', '--sessions', 'lead,web', '--project', project], input: '' },
      cwd: project,
      expect: 'ADDED T1 Set up the team',
    });
    assert.deepEqual(
      steps.map((step) => step.label),
      [
        'git clone, no login',
        'copy in the built dist, as the release branch carries it',
        'teamrig --version, bare on the PATH',
        'git init the project',
        'git commit the project',
        'team create',
        "turn the queue's CPU wait off",
        'start',
        'add',
        'list',
        'set',
        'inbox read',
        'sessions, the host memory the queue reads',
        'queue a first step',
      ],
    );
    // The first queued step runs as a small one, so a new host holds only the small reserve for it.
    assert.deepEqual(steps.at(-1)?.request.args, ['queue', '--session', 'web', '--what', 'first step', '--small', '--', 'git', '--version']);
  });

  it("turns the CPU wait off in the scratch team's own config, and keeps its other keys (#3839)", () => {
    const home = mkdtempSync(join(tmpdir(), 'teamrig-install-spec-'));
    try {
      const steps = installSteps({ ...inputOf(process.platform), home, nodePath: process.execPath });
      const step = steps.find((each) => each.label === "turn the queue's CPU wait off");
      assert.ok(step !== undefined);
      const path = join(home, '.teamrig', 'teams', 'demo', 'config.json');
      mkdirSync(dirname(path), { recursive: true });
      const written = (config: object): unknown => {
        writeFileSync(path, JSON.stringify(config));
        const result = spawnRun(step.request, { env: process.env, cwd: home, timeout: 60_000 });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(readFileSync(path, 'utf8'));
      };
      assert.deepEqual(written({ name: 'demo' }), { name: 'demo', host: { cpuMaxPct: 100 } });
      assert.deepEqual(written({ delivery: { branch: 'main', queue: { waitMinutes: 9 } } }), {
        delivery: { branch: 'main', queue: { waitMinutes: 9 } },
        host: { cpuMaxPct: 100 },
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('runs the .cmd launcher through cmd.exe on Windows, each argument as cmd takes it', () => {
    const create = installSteps(inputOf('win32')).find((step) => step.label === 'team create');
    assert.deepEqual(create?.request, {
      file: 'cmd.exe',
      args: ['/d', '/s', '/c', `"teamrig team create demo --sessions "lead,web" --project ${project}"`],
      input: '',
      verbatim: true,
    });
  });
});

describe('teamrigRequest', () => {
  it('quotes an argument with a space on Windows, and leaves it whole elsewhere', () => {
    assert.deepEqual(teamrigRequest(inputOf('darwin'), ['--title', 'a b']), { file: 'teamrig', args: ['--title', 'a b'], input: '' });
    assert.deepEqual(teamrigRequest(inputOf('win32'), ['--title', 'a b']).args, ['/d', '/s', '/c', '"teamrig --title "a b""']);
  });
});

describe('cmdArg', () => {
  it('quotes an empty argument and one with a space or a comma, and leaves a plain one or a short path as is', () => {
    assert.equal(cmdArg(''), '""');
    assert.equal(cmdArg('a b'), '"a b"');
    assert.equal(cmdArg('lead,web'), '"lead,web"');
    assert.equal(cmdArg('D:\\a\\RUNNER~1\\x-y.z'), 'D:\\a\\RUNNER~1\\x-y.z');
  });

  it('refuses an argument holding a character cmd.exe reads', () => {
    for (const arg of ['a&b', 'a|b', '"a"', '%PATH%', 'a^b', 'a<b', 'a>b', 'a\nb']) {
      assert.throws(() => cmdArg(arg), /holds a character cmd\.exe would read/, arg);
    }
  });
});

describe('installEnv', () => {
  it('points every tool at the scratch home, puts the plugin bin first on PATH, and keeps no kit variable of the runner', () => {
    const env = installEnv(inputOf('linux'), { TEAMRIG_HOME: 'mine', TEAMRIG_TEAM: 'mine', SystemRoot: 'C:\\Windows', TMPDIR: 'tmp', UNRELATED: 'x' });
    assert.deepEqual(env, {
      SystemRoot: 'C:\\Windows',
      TMPDIR: 'tmp',
      HOME: HOME,
      USERPROFILE: HOME,
      PATH: [join(plugin, 'bin'), join('usr', 'bin')].join(delimiter),
      TEAMRIG_HOME: join(HOME, '.teamrig'),
      TEAMRIG_TEAM: 'demo',
      TEAMRIG_SESSION: 'lead',
      CLAUDE_CONFIG_DIR: join(HOME, '.claude'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'dev',
      GIT_AUTHOR_EMAIL: 'dev@example.com',
      GIT_COMMITTER_NAME: 'dev',
      GIT_COMMITTER_EMAIL: 'dev@example.com',
    });
  });
});

describe('inheritedValue', () => {
  it('finds a variable under any case, and answers the fallback for one not set or set to nothing', () => {
    assert.equal(inheritedValue({ Path: 'a' }, 'PATH', ''), 'a');
    assert.equal(inheritedValue({ COMSPEC: 'cmd' }, 'ComSpec', 'cmd.exe'), 'cmd');
    assert.equal(inheritedValue({ OTHER: 'x' }, 'PATH', 'none'), 'none');
    assert.equal(inheritedValue({ PATH: undefined }, 'PATH', 'none'), 'none');
  });
});

describe('freshInstall', () => {
  it('runs every step, then each hook of the cloned plugin in the new project with a fresh tab payload', () => {
    const input = inputOf('linux');
    const { calls, run } = fakeRunner(input);
    const read: string[] = [];
    const report = freshInstall(input, run, (root) => {
      read.push(root);
      return MANIFEST;
    }, STRETCHED);
    assert.deepEqual(report.findings, []);
    assert.deepEqual(read, [plugin]);
    assert.equal(report.log.length, 16);
    assert.equal(report.log[0], 'exit 0 git clone, no login');
    assert.equal(report.log[15], 'exit 0 PreToolUse hook (hook push-guard)');
    const hook = calls[15];
    assert.deepEqual(hook?.request.args, [`${plugin}/dist/hooks/main.js`, 'hook', 'push-guard']);
    assert.equal(hook?.request.file, 'node');
    assert.equal(hook?.cwd, project);
    const payload: unknown = JSON.parse(hook?.request.input ?? '');
    assert.deepEqual(payload, {
      session_id: '00000000-0000-4000-8000-0000000000f1',
      transcript_path: join(project, 'transcript.jsonl'),
      cwd: project,
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git status' },
      tool_response: { stdout: '', stderr: '', exitCode: 0 },
      prompt: 'hello',
      source: 'startup',
      stop_hook_active: false,
    });
  });

  it('stops at the first failed step, naming its exit and output, since each step needs the one before', () => {
    const input = inputOf('linux');
    const { calls, run } = fakeRunner(input, { arg: 'create', result: { status: 1, stdout: '', stderr: 'no such project\n' } });
    const report = freshInstall(input, run, () => assert.fail('no hook runs after a failed step'), STRETCHED);
    assert.deepEqual(report.findings, ['team create: exit 1: no such project']);
    assert.equal(report.log.at(-1), 'exit 1 team create');
    assert.equal(calls.length, 6);
  });

  it('carries the reading a step shows on its log line, and leaves the line plain when the step prints none', () => {
    const input = inputOf('linux');
    const shown = freshInstall(input, fakeRunner(input, { arg: 'sessions', result: { status: 0, stdout: 'web idle\nhost: 5120 MB free; commit 40%\n', stderr: '' } }).run, () => MANIFEST, STRETCHED);
    assert.deepEqual(shown.findings, []);
    assert.equal(shown.log[12], 'exit 0 sessions, the host memory the queue reads: host: 5120 MB free');
    const plain = freshInstall(input, fakeRunner(input, { arg: 'sessions', result: { status: 0, stdout: 'MB free, no host line\n', stderr: '' } }).run, () => MANIFEST, STRETCHED);
    assert.equal(plain.log[12], 'exit 0 sessions, the host memory the queue reads');
  });

  it('fails a step that exits 0 without the text it must print, and one that could not start', () => {
    const input = inputOf('linux');
    const quiet = freshInstall(input, fakeRunner(input, { arg: 'inbox', result: { status: 0, stdout: 'READ web: nothing new\n', stderr: '' } }).run, () => MANIFEST, STRETCHED);
    assert.deepEqual(quiet.findings, ['inbox read: expected "T2 is yours (p1): Build the signup form" in its output, got "READ web: nothing new"']);
    const missing = freshInstall(input, fakeRunner(input, { arg: 'clone', result: { status: null, stdout: '', stderr: '' } }).run, () => MANIFEST, STRETCHED);
    assert.deepEqual(missing.findings, ['git clone, no login: exit none']);
  });

  it('gives the clone\'s guards the longer limit after every step and before any hook, and lists why it could not', () => {
    const input = inputOf('linux');
    const { calls, run } = fakeRunner(input);
    const stretched: string[] = [];
    let callsBefore = 0;
    const report = freshInstall(input, run, () => MANIFEST, (root) => {
      stretched.push(root);
      callsBefore = calls.length;
      return 'no limit line';
    });
    assert.deepEqual(stretched, [layoutOf(input.home).plugin]);
    assert.equal(callsBefore, installSteps(input).length);
    assert.ok(calls.length > callsBefore, 'the hooks still run');
    assert.deepEqual(report.findings, ['no limit line']);
  });

  it('lists every failed hook and a hook not in exec form, and runs the rest', () => {
    const input = inputOf('linux');
    const manifest = { hooks: { ...MANIFEST.hooks, Stop: [{ hooks: [{ type: 'command', command: 'node hook stop' }] }] } };
    const report = freshInstall(input, fakeRunner(input, { arg: 'session-start', result: { status: 2, stdout: '', stderr: 'boom' } }).run, () => manifest, STRETCHED);
    assert.equal(report.findings.length, 2);
    assert.match(report.findings[0] ?? '', /^Stop: a hook is not exec form/);
    assert.equal(report.findings[1], 'SessionStart hook (hook session-start): exit 2: boom');
    assert.equal(report.log.at(-1), 'exit 0 PreToolUse hook (hook push-guard)');
  });
});

/** A process as a listing gives it. */
function proc(pid: number, commandLine: string): ProcessInfo {
  return { pid, parentPid: 1, name: 'node', commandLine };
}

/**
 * A machine whose listing gives `listings` in turn (the last one again once they run out) on a clock each sleep moves
 * on, and that records each end.
 */
class FakeMachine implements ScratchProcessPorts {
  clock = 0;
  readonly ended: number[] = [];
  readonly sleeps: number[] = [];
  endOutcome: EndOutcome = { kind: 'ended' };
  private calls = 0;
  private readonly listings: readonly (readonly ProcessInfo[] | undefined)[];

  constructor(listings: readonly (readonly ProcessInfo[] | undefined)[]) {
    this.listings = listings;
  }

  readonly list = (): Promise<readonly ProcessInfo[] | undefined> => {
    const listing = this.listings[Math.min(this.calls, this.listings.length - 1)];
    this.calls += 1;
    return Promise.resolve(listing);
  };

  readonly end = (pid: number): Promise<EndOutcome> => {
    this.ended.push(pid);
    return Promise.resolve(this.endOutcome);
  };

  readonly sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.clock += ms;
    return Promise.resolve();
  };

  readonly now = (): number => this.clock;

  /** Each count the wait said it is for. */
  readonly counts: number[] = [];
  readonly found = (count: number): void => {
    this.counts.push(count);
  };
}

describe('processesUnder', () => {
  const winHome = 'D:\\a\\_temp\\teamrig-install-Ab12';

  it('matches a Windows command line naming a path inside the home, in any case and with either slash', () => {
    const copy = proc(7, `"C:\\Program Files\\nodejs\\node.exe" d:\\A\\_TEMP\\TEAMRIG-INSTALL-ab12\\teamrig\\plugins\\teamrig\\dist\\cli\\main.js kit self-install`);
    const slashed = proc(8, 'node D:/a/_temp/teamrig-install-Ab12/teamrig/plugins/teamrig/dist/cli/main.js kit sweep --write');
    assert.deepEqual(processesUnder([copy, slashed], winHome, 'win32'), [copy, slashed]);
  });

  it('leaves out a process naming another folder, a sibling sharing its name as a prefix, or no path', () => {
    const listed = [
      proc(1, 'C:\\Windows\\System32\\svchost.exe -k netsvcs'),
      proc(2, 'node D:\\a\\_temp\\teamrig-install-Ab12x\\main.js'),
      proc(3, ''),
      proc(4, `node D:\\a\\_temp\\teamrig-install-Ab12`),
    ];
    assert.deepEqual(processesUnder(listed, winHome, 'win32'), []);
  });

  it('matches case exactly off Windows', () => {
    const home = '/tmp/teamrig-install-Ab12';
    const exact = proc(5, '/usr/bin/node /tmp/teamrig-install-Ab12/teamrig/plugins/teamrig/dist/cli/main.js kit self-install');
    const otherCase = proc(6, '/usr/bin/node /tmp/TEAMRIG-INSTALL-ab12/teamrig/main.js');
    assert.deepEqual(processesUnder([exact, otherCase], home, 'linux'), [exact]);
  });
});

describe('awaitScratchProcesses', () => {
  const home = '/tmp/teamrig-install-Ab12';
  const copy = proc(41, `/usr/bin/node ${home}/teamrig/plugins/teamrig/dist/cli/main.js kit self-install`);
  const other = proc(42, '/usr/bin/node /srv/app/server.js');

  it('returns at once with no log line when nothing runs under the scratch home', async () => {
    const machine = new FakeMachine([[other]]);
    assert.deepEqual(await awaitScratchProcesses(home, 'linux', machine), { log: [], findings: [] });
    assert.deepEqual([machine.sleeps, machine.counts], [[], []]);
  });

  it('waits while the hidden copy runs, saying so once as it finds it, then logs how long and for how many', async () => {
    const machine = new FakeMachine([[copy, other], [copy, other], [other]]);
    const waited = await awaitScratchProcesses(home, 'linux', machine, 120_000, 1_000);
    assert.deepEqual(waited, { log: ['waited 2 s for 1 hidden process(es) under the scratch home'], findings: [] });
    assert.deepEqual(machine.sleeps, [1_000, 1_000]);
    assert.deepEqual([machine.counts, machine.ended], [[1], []]);
  });

  it('past the limit ends each process left and names it as a finding', async () => {
    const machine = new FakeMachine([[copy, other]]);
    const waited = await awaitScratchProcesses(home, 'linux', machine, 3_000, 1_000);
    assert.deepEqual(machine.ended, [41]);
    assert.deepEqual(waited, { log: [], findings: [`a hidden process still ran under the scratch home after 3 s and was ended: pid 41 ${copy.commandLine}`] });
  });

  it('says so when a process past the limit could not be ended', async () => {
    const machine = new FakeMachine([[copy]]);
    machine.endOutcome = { kind: 'failed', error: 'access denied' };
    const waited = await awaitScratchProcesses(home, 'linux', machine, 0, 1_000);
    assert.deepEqual(waited.findings, [`a hidden process still ran under the scratch home after 0 s and could not be ended (access denied): pid 41 ${copy.commandLine}`]);
  });

  it('logs, with no finding, a listing the system refuses', async () => {
    const machine = new FakeMachine([undefined]);
    const waited = await awaitScratchProcesses(home, 'linux', machine);
    assert.deepEqual(waited, { log: ['the processes could not be listed, so none under the scratch home was waited for'], findings: [] });
  });
});

describe('removeScratchHome', () => {
  const kitHome = kitHomeUnder(HOME);
  const marked = `lift ${join(kitHome, 'versions')} ${join(kitHome, 'current')} ${join(kitHome, 'current.json')} ${join(kitHome, 'bin', 'teamrig.mjs')} ${join(kitHome, 'auto-update.json')}`;

  it("lifts the kit home's install mark before it removes the scratch home, which the mark would refuse", async () => {
    const log: string[] = [];
    await removeScratchHome(HOME, new RecordingMark(log), (path) => log.push(`remove ${path}`));
    assert.deepEqual(log, [marked, `remove ${HOME}`]);
  });

  it('still removes the scratch home when the lift fails, then throws the lift error', async () => {
    const log: string[] = [];
    const mark = new RecordingMark(log);
    mark.failLift = true;
    await assert.rejects(removeScratchHome(HOME, mark, (path) => log.push(`remove ${path}`)), /lift refused/);
    assert.deepEqual(log, [marked, `remove ${HOME}`]);
  });
});
