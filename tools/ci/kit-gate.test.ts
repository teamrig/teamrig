import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { teamConfigFile } from '../../src/core/home.ts';
import type { RunRequest, RunResult } from './dist-smoke.ts';
import {
  brokenSteps,
  callSteps,
  freshRun,
  gateEnv,
  gatePlan,
  gateRuns,
  homeLayout,
  hostedRunner,
  installedProblem,
  installPlan,
  installRuns,
  keepUserPath,
  passLine,
  pinnedReleases,
  powerShell,
  restoreUserPath,
  runGate,
  schemaHosts,
  sharedHosts,
  standInCodex,
  stoppedProblem,
  taskTitle,
  upgradeRun,
  windowsUserPath,
  type GateInput,
  type GatePlan,
  type GateRelease,
  type GateStep,
  type GateWatch,
  type PinnedRelease,
  type PowerShell,
  type UserPath,
} from './kit-gate.ts';

const ROOT = '/scratch/kit-gate-1';
const NODE = '/usr/bin/node';
const BUILT: GateRelease = { version: '0.564.0', commit: 'b'.repeat(40), plugin: '/checkout/plugins/teamrig', hosts: ['claude-code', 'codex-cli', 'opencode'] };
const OLD: GateRelease = { version: '0.561.0', commit: 'a'.repeat(40), plugin: `${ROOT}/release-0.561.0/plugins/teamrig`, hosts: ['claude-code', 'codex-cli'] };
const INPUT: GateInput = { root: ROOT, nodePath: NODE, built: BUILT, fresh: true, installs: false, from: [OLD], replyHosts: ['codex-cli'], path: '/usr/bin', platform: 'linux' };
const ALL_HOSTS = '["claude-code","codex-cli","opencode"]';
const SHARED_HOSTS = '["claude-code","codex-cli"]';

const ok = (stdout: string = ''): RunResult => ({ status: 0, stdout, stderr: '' });

/** A guard's block on a changed install record: as the printed reply, and as exit 2. */
const REPLIED: RunResult = { status: 0, stdout: '{"deny":"teamrig: install record changed"}\n', stderr: 'teamrig: install record changed\n' };
const REFUSED: RunResult = { status: 2, stdout: '', stderr: 'teamrig: install record changed\n' };

/** A watch that keeps what it is told and a clock that moves only when `tick` moves it. */
function fakeWatch(): GateWatch & { readonly said: string[]; tick: (ms: number) => void } {
  const said: string[] = [];
  let clock = 0;
  return {
    said,
    say: (line) => said.push(line),
    now: () => clock,
    tick: (ms) => {
      clock += ms;
    },
  };
}

/**
 * A kit home in memory: `kit install` of a release moves current to it unless a newer one is current, `kit use` moves
 * it to the version named (or the newest installed with --latest), `--version` says current, and `list` lists every
 * title added. Once a step changes the install record, every hook call is blocked, by a reply for the hosts INPUT says
 * read one. `broken` answers a request in the kit's place.
 */
function fakeKit(broken?: (request: RunRequest) => RunResult | undefined): { readonly run: (request: RunRequest, cwd: string, home: string) => RunResult; readonly ran: string[] } {
  const ran: string[] = [];
  const homes = new Map<string, { installed: string[]; titles: string[]; current: string; changed: boolean }>();
  const newer = (a: string, b: string): boolean => a.localeCompare(b, undefined, { numeric: true }) > 0;
  const run = (request: RunRequest, _cwd: string, home: string): RunResult => {
    const kit = homes.get(home) ?? { installed: [], titles: [], current: '', changed: false };
    homes.set(home, kit);
    const { installed, titles } = kit;
    const failed = broken?.(request);
    const args = request.args.slice(1);
    ran.push(`${request.file === NODE ? '' : `${request.file} `}${args.join(' ')}`);
    if (failed !== undefined) return failed;
    if (request.file !== NODE) return ok();
    if (request.args.some((arg) => arg.includes('listHash'))) kit.changed = true;
    const [first, second, third] = args;
    if (first === '--launcher-entry' && kit.changed) return INPUT.replyHosts.includes(args.at(-1) ?? '') ? REPLIED : REFUSED;
    if (first === 'kit' && second === 'install') {
      const version = (args[3] ?? '').slice(1);
      installed.push(version);
      if (kit.current === '' || newer(version, kit.current)) kit.current = version;
      return ok();
    }
    if (first === 'kit' && second === 'use') {
      kit.current = third === '--latest' ? installed.reduce((a, b) => (newer(b, a) ? b : a)) : (third ?? '');
      return ok();
    }
    if (first === '--version') return ok(`teamrig ${kit.current}\n`);
    if (first === 'add') {
      titles.push(args[args.indexOf('--title') + 1] ?? '');
      return ok('ADDED');
    }
    if (first === 'list') return ok(titles.join('\n'));
    if (first === 'doctor') return { status: 1, stdout: 'teamrig doctor: 2 findings', stderr: '' };
    return ok();
  };
  return { run, ran };
}

describe('kit gate', () => {
  it('runs fresh first, then one upgrade and rollback per older release', () => {
    const runs = gateRuns(INPUT);
    assert.deepEqual(
      runs.map((run) => run.name),
      ['fresh 0.564.0', '0.561.0 -> 0.564.0 -> back'],
    );
    assert.deepEqual(
      runs.map((run) => run.home),
      [join(ROOT, 'fresh'), join(ROOT, 'from-0.561.0')],
    );
  });

  it('leaves the fresh run out when its input asks for the upgrades alone', () => {
    assert.deepEqual(
      gateRuns({ ...INPUT, fresh: false }).map((run) => run.name),
      ['0.561.0 -> 0.564.0 -> back'],
    );
  });

  describe('gatePlan', () => {
    const pin = (version: string): PinnedRelease => ({ version, commit: 'a'.repeat(40) });
    const PINS = [pin('0.1.0'), pin('0.2.0'), pin('0.3.0')];
    const BUILT_VERSION = '0.4.0';
    const planned = (plan: GatePlan | string): GatePlan => {
      assert.ok(typeof plan !== 'string', String(plan));
      return plan;
    };

    it('holds every run when no shard is named', () => {
      assert.deepEqual(gatePlan(PINS, BUILT_VERSION), { fresh: true, installs: false, pins: PINS });
    });

    it('deals every run to exactly one shard, however many shards and pins there are (T8001)', () => {
      for (let pins = 1; pins <= PINS.length; pins += 1) {
        const listed = PINS.slice(0, pins);
        for (let count = 1; count <= pins + 1; count += 1) {
          const plans = Array.from({ length: count }, (_, at) => planned(gatePlan(listed, BUILT_VERSION, { index: at + 1, count })));
          const label = `${String(pins)} pins in ${String(count)} shards`;
          assert.equal(plans.filter((plan) => plan.fresh).length, 1, label);
          assert.deepEqual(plans.flatMap((plan) => plan.pins.map((each) => each.version)).sort(), listed.map((each) => each.version), label);
          for (const plan of plans) assert.ok(plan.fresh || plan.pins.length > 0, `${label}: a shard runs nothing`);
        }
      }
    });

    it('refuses a shard that would run nothing, which would pass having proved nothing', () => {
      assert.equal(gatePlan([pin('0.1.0')], BUILT_VERSION, { index: 3, count: 3 }), 'shard 3/3 holds none of the 2 runs');
    });

    it('counts no run for a pin equal to the built version, so a shard left with that pin alone is refused (T7980)', () => {
      const pins = [pin('0.1.0'), pin(BUILT_VERSION)];
      assert.deepEqual(gatePlan(pins, BUILT_VERSION), { fresh: true, installs: false, pins: [pin('0.1.0')] });
      assert.equal(gatePlan(pins, BUILT_VERSION, { index: 3, count: 3 }), 'shard 3/3 holds none of the 2 runs');
    });
  });

  it('says it proved only what the plan ran', () => {
    const pins = [
      { version: '0.1.0', commit: 'a'.repeat(40) },
      { version: '0.2.0', commit: 'b'.repeat(40) },
    ];
    assert.equal(passLine('0.3.0', { fresh: true, installs: false, pins }, 'linux'), 'kit-gate: 0.3.0 installs, upgrades from 0.1.0, 0.2.0 and rolls back, through the kit launcher on linux');
    assert.equal(passLine('0.3.0', { fresh: true, installs: false, pins: [] }, 'win32'), 'kit-gate: 0.3.0 installs, through the kit launcher on win32');
    assert.equal(passLine('0.3.0', { fresh: false, installs: false, pins: pins.slice(0, 1) }, 'win32'), 'kit-gate: 0.3.0 upgrades from 0.1.0 and rolls back, through the kit launcher on win32');
    assert.equal(passLine('0.3.0', { fresh: false, installs: true, pins: [] }, 'darwin'), 'kit-gate: 0.3.0 installs whole by teamrig install and stops at a broken hooks file, through the kit launcher on darwin');
  });

  it('plans the two installs alone, on a hosted runner and with no shard (T7980)', () => {
    const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
    assert.deepEqual(installPlan(hosted, undefined), { fresh: false, installs: true, pins: [] });
    assert.equal(installPlan(hosted, '1/2'), '--installs takes no --shard');
    assert.match(String(installPlan({ ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' }, undefined)), /only a GitHub-hosted runner/u);
    assert.match(String(installPlan({}, undefined)), /only a GitHub-hosted runner/u);
    assert.deepEqual(
      gateRuns({ ...INPUT, fresh: false, installs: true, from: [] }).map((run) => run.name),
      ['install 0.564.0', 'install 0.564.0 with a broken hooks file'],
    );
  });

  it("installs the built release by its own CLI, then makes every call through the kit home's launcher", () => {
    const run = freshRun(INPUT);
    const install = run.steps.find((step) => step.label === "0.564.0's kit install");
    assert.deepEqual(install?.request.args, [join(BUILT.plugin, 'dist', 'cli', 'main.js'), 'kit', 'install', '--tag', 'v0.564.0', '--commit', BUILT.commit, '--yes']);
    const { launcher } = homeLayout(run.home);
    const calls = run.steps.slice(run.steps.findIndex((step) => step.label === "0.564.0's kit install") + 1);
    assert.deepEqual(calls[1]?.request.args.slice(2), [teamConfigFile(homeLayout(run.home).kit, 'gate'), ALL_HOSTS]);
    const changes = calls.filter((step) => step.label === 'the install record is changed');
    assert.deepEqual(changes.map((step) => step.request.args.at(-1)), [homeLayout(run.home).kit]);
    const rest = calls.slice(2).filter((step) => !changes.includes(step));
    for (const step of rest) assert.equal(step.request.args[0], launcher, step.label);
    assert.equal(calls[0]?.request.args[0], launcher);
    assert.ok(rest.length > 0);
  });

  it("runs each shipped AI CLI's guard hook entry through the launcher with a harmless tool call", () => {
    const steps = callSteps(INPUT, '/h', BUILT.version, ['t'], ['claude-code', 'codex-cli']);
    const hooks = steps.filter((step) => step.label.includes('guard hook'));
    assert.deepEqual(
      hooks.map((step) => step.request.args.at(-1)),
      ['claude-code', 'codex-cli'],
    );
    assert.deepEqual(hooks[0]?.request.args.slice(1, 5), ['--launcher-entry', 'guard-main', '--launcher-event', 'PreToolUse']);
    assert.match(hooks[0]?.request.input ?? '', /"tool_name":"Bash"/u);
  });

  it("ends a fresh run on a changed install record, where each AI CLI's guard must block as that CLI reads it", () => {
    const steps = freshRun(INPUT).steps.slice(-1 - BUILT.hosts.length);
    assert.deepEqual(steps.map((step) => step.label), ['the install record is changed', ...BUILT.hosts.map((host) => `${host}'s guard on the changed install`)]);
    const [, claude, codex] = steps;
    assert.deepEqual([claude?.check(REFUSED), codex?.check(REPLIED)], [undefined, undefined]);
    assert.match(claude?.check(REPLIED) ?? '', /^claude-code's guard on the changed install: no block by exit 2: exit 0/u);
    assert.match(codex?.check(REFUSED) ?? '', /^codex-cli's guard on the changed install: no block by a printed reply: exit 2/u);
    for (const stdout of ['', 'install record changed', '["install record changed"]', '{"deny":"something else"}']) {
      assert.notEqual(codex?.check(ok(stdout)), undefined, stdout);
    }
    assert.notEqual(claude?.check({ status: 2, stdout: '', stderr: 'something else' }), undefined);
  });

  it('changes the install record without removing it, which Node 22 on Windows refuses for a marked file', () => {
    const kit = mkdtempSync(join(tmpdir(), 'kit-gate-'));
    try {
      const noRemoval = join(kit, 'no-removal.cjs');
      writeFileSync(noRemoval, "const fs = require('node:fs'); fs.rmSync = fs.unlinkSync = () => { throw new Error('EPERM: operation not permitted'); };");
      writeFileSync(join(kit, 'current'), '0.564.0\n');
      writeFileSync(join(kit, 'current.json'), '{}');
      const [change] = brokenSteps({ ...INPUT, nodePath: process.execPath }, join(kit, 'home'), []);
      assert.ok(change !== undefined);
      const { status, stdout, stderr } = spawnSync(change.request.file, ['--require', noRemoval, ...change.request.args.slice(0, -1), kit], { encoding: 'utf8' });
      assert.equal(change.check({ status, stdout, stderr }), undefined);
      assert.deepEqual(JSON.parse(readFileSync(join(kit, 'current.json'), 'utf8')), { format: 1, version: '0.564.0', listHash: '0'.repeat(64) });
      assert.deepEqual(readdirSync(kit).sort(), ['current', 'current.json', 'no-removal.cjs']);
    } finally {
      rmSync(kit, { recursive: true, force: true });
    }
  });

  it("names a failed step's error, not only the end of its stack", () => {
    const [change] = brokenSteps(INPUT, '/h', []);
    const stack = ['node:fs:1', '    throw error;', '', "Error: EPERM: operation not permitted, unlink 'x'", '    at unlinkSync (node:fs:1)', "  code: 'EPERM'", '}', '', 'Node.js v22.24.0'];
    const finding = change?.check({ status: 1, stdout: '', stderr: stack.join('\n') });
    assert.equal(finding, "the install record is changed: exit 1: Error: EPERM: operation not permitted, unlink 'x' | } |  | Node.js v22.24.0");
    assert.equal(change?.check({ status: 1, stdout: '', stderr: 'Error: short' }), 'the install record is changed: exit 1: Error: short');
  });

  it('fails a release whose guard lets the call through on a changed install record', () => {
    const [, first] = brokenSteps(INPUT, '/h', ['codex-cli']);
    const words = first?.request.args.join(' ');
    let changed = false;
    const kit = fakeKit((request) => {
      if (request.args.some((arg) => arg.includes('listHash'))) changed = true;
      return changed && request.args.slice(1).join(' ') === words?.split(' ').slice(1).join(' ') ? ok() : undefined;
    });
    const report = runGate([freshRun(INPUT)], kit.run, fakeWatch());
    assert.deepEqual(report.findings, ["fresh 0.564.0: codex-cli's guard on the changed install: no block by a printed reply: exit 0: "]);
  });

  it('sets an upgrade run\'s team to the hosts both releases ship, so the older release reads its config', () => {
    const hostsOf = (steps: readonly GateStep[]): string | undefined => steps.find((step) => step.label.startsWith('the team runs on'))?.request.args.at(-1);
    const guarded = (steps: readonly GateStep[]): readonly string[] => steps.filter((step) => step.label.includes('guard hook')).map((step) => step.label);
    assert.equal(hostsOf(freshRun(INPUT).steps), ALL_HOSTS);
    const upgrade = upgradeRun(INPUT, OLD).steps;
    assert.equal(hostsOf(upgrade), SHARED_HOSTS);
    assert.ok(!guarded(upgrade).some((label) => label.startsWith('opencode')), guarded(upgrade).join(', '));
    assert.ok(guarded(freshRun(INPUT).steps).includes("opencode's guard hook on 0.564.0"));
  });

  it('passes an upgrade only while every call stays on hosts the older release knows', () => {
    // Stands in for 0.567.0, whose add exits 2 on a team config naming opencode: the hosts step fails when it names it.
    const kit = fakeKit();
    const report = runGate([upgradeRun(INPUT, OLD)], (request, cwd, home) => {
      const named = request.args.at(-1);
      const unknownHost = request.args.includes('-e') && named !== undefined && named.includes('opencode');
      return unknownHost ? { status: 2, stdout: '', stderr: 'hosts[2] opencode unknown' } : kit.run(request, cwd, home);
    }, fakeWatch());
    assert.deepEqual(report.findings, []);
  });

  it('reads the hosts a release ships from its config schema, or says why it names none', () => {
    assert.deepEqual(schemaHosts(JSON.stringify({ properties: { hosts: { items: { enum: ['claude-code', 'opencode'] } } } })), ['claude-code', 'opencode']);
    assert.equal(schemaHosts('{'), 'config.schema.json is no JSON');
    assert.equal(schemaHosts(JSON.stringify({ properties: {} })), 'config.schema.json names no hosts (properties.hosts.items.enum)');
    assert.equal(schemaHosts(JSON.stringify({ properties: { hosts: { items: { enum: [] } } } })), 'config.schema.json names no hosts (properties.hosts.items.enum)');
    assert.equal(schemaHosts(JSON.stringify({ properties: { hosts: { items: { enum: ['claude-code', 3] } } } })), 'config.schema.json names a host that is no string');
  });

  it('reads the hosts the repository\'s own config schema ships', async () => {
    const { readFile } = await import('node:fs/promises');
    const hosts = schemaHosts(await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8'));
    assert.ok(Array.isArray(hosts) && hosts.includes('claude-code'), String(hosts));
  });

  it('keeps the hosts every release ships, in the first release\'s order', () => {
    assert.deepEqual(sharedHosts([BUILT, OLD]), ['claude-code', 'codex-cli']);
    assert.deepEqual(sharedHosts([OLD, BUILT]), ['claude-code', 'codex-cli']);
    assert.deepEqual(sharedHosts([BUILT]), BUILT.hosts);
    assert.deepEqual(sharedHosts([]), []);
  });

  it('passes a kit that installs, upgrades, rolls back and keeps the register through every move', () => {
    const kit = fakeKit();
    const report = runGate(gateRuns(INPUT), kit.run, fakeWatch());
    assert.deepEqual(report.findings, []);
    const moves = kit.ran.filter((line) => line.startsWith('kit '));
    assert.deepEqual(moves, [
      `kit install --tag v0.564.0 --commit ${BUILT.commit} --yes`,
      `kit install --tag v0.561.0 --commit ${OLD.commit} --yes`,
      `kit install --tag v0.564.0 --commit ${BUILT.commit} --yes`,
      'kit use 0.561.0 --yes',
      'kit use --latest --yes',
      `kit install --tag v0.561.0 --commit ${OLD.commit} --yes`,
    ]);
  });

  it('fails a move that leaves the old version running, naming the version that runs', () => {
    // A kit use --latest that moves nothing: the version after it is still the one rolled back to.
    const kit = fakeKit((request) => (request.args.includes('--latest') ? ok() : undefined));
    const report = runGate(gateRuns(INPUT), kit.run, fakeWatch());
    assert.deepEqual(report.findings, ['0.561.0 -> 0.564.0 -> back: --version on 0.564.0: runs teamrig 0.561.0, not 0.564.0']);
  });

  it('fails a launcher that refuses every call, and stops that run at its first failed step', () => {
    const refusing: RunResult = { status: 1, stdout: '', stderr: 'teamrig: refused: dist/node_modules/x.js is not in the list' };
    const kit = fakeKit((request) => (request.args[1] === '--version' ? refusing : undefined));
    const report = runGate([freshRun(INPUT)], kit.run, fakeWatch());
    assert.equal(report.findings.length, 1);
    assert.match(report.findings[0] ?? '', /^fresh 0\.564\.0: --version on 0\.564\.0: exit 1: teamrig: refused/u);
    assert.equal(report.log.at(-1), '  exit 1 --version on 0.564.0 (0.0 s)');
  });

  it('says each line the moment it is made, a step with the seconds it took, so a cut-off run names its step', () => {
    const watch = fakeWatch();
    const kit = fakeKit();
    const sawAtStep: number[] = [];
    const report = runGate([freshRun(INPUT)], (request, cwd, home) => {
      // What was said before this step ran: every line of the steps before it, none held back to the end.
      sawAtStep.push(watch.said.length);
      watch.tick(request.args[1] === 'kit' ? 2500 : 100);
      return kit.run(request, cwd, home);
    }, watch);
    assert.deepEqual(watch.said, report.log);
    assert.deepEqual(sawAtStep, sawAtStep.map((_, index) => index + 1));
    assert.equal(watch.said[0], 'run fresh 0.564.0');
    assert.ok(watch.said.includes("  exit 0 0.564.0's kit install (2.5 s)"), watch.said.join('\n'));
    assert.ok(watch.said.includes('  exit 0 add on 0.564.0 (0.1 s)'), watch.said.join('\n'));
  });

  it('fails a register that no longer reads after the rollback', () => {
    const kit = fakeKit();
    let rolledBack = false;
    const report = runGate([upgradeRun(INPUT, OLD)], (request, cwd, home) => {
      if (request.args.includes('0.561.0') && request.args.includes('use')) rolledBack = true;
      const result = kit.run(request, cwd, home);
      return rolledBack && request.args[1] === 'list' ? ok(taskTitle(OLD.version, 1)) : result;
    }, fakeWatch());
    assert.deepEqual(report.findings, [`0.561.0 -> 0.564.0 -> back: list on 0.561.0: the register no longer holds ${taskTitle(BUILT.version, 2)}, ${taskTitle(OLD.version, 3)}`]);
  });

  it('takes doctor exit 1 as its report, but not a refusal or a crash', () => {
    const doctor = callSteps(INPUT, '/h', BUILT.version, ['t'], BUILT.hosts).find((step) => step.label.startsWith('doctor'));
    assert.equal(doctor?.check({ status: 1, stdout: 'teamrig doctor: 2 findings', stderr: '' }), undefined);
    assert.match(doctor?.check({ status: 1, stdout: '', stderr: 'teamrig files changed since install' }) ?? '', /^doctor on 0\.564\.0: exit 1/u);
    assert.match(doctor?.check({ status: 70, stdout: '', stderr: 'TypeError' }) ?? '', /exit 70/u);
  });

  it("gives each home its own kit home and no agent's mark, team or session from the runner", () => {
    const env = gateEnv(INPUT, '/h', { PATH: '/x', CLAUDECODE: '1', TEAMRIG_SESSION: 'lead', TEAMRIG_HOME: '/real', SystemRoot: 'C:\\Windows' });
    assert.equal(env['TEAMRIG_HOME'], join('/h', '.teamrig'));
    assert.equal(env['HOME'], '/h');
    assert.equal(env['PATH'], `${join('/h', 'programs')}${delimiter}/usr/bin`);
    assert.equal(env['SystemRoot'], 'C:\\Windows');
    for (const name of ['CLAUDECODE', 'TEAMRIG_SESSION', 'TEAMRIG_TEAM']) assert.equal(env[name], undefined, name);
  });

  it('reads the pinned releases, refusing an entry with no exact version or full commit', () => {
    assert.deepEqual(pinnedReleases(JSON.stringify({ from: [{ version: '0.561.0', commit: 'a'.repeat(40) }] })), [{ version: '0.561.0', commit: 'a'.repeat(40) }]);
    assert.equal(pinnedReleases('{'), 'kit-gate.json is no JSON');
    assert.equal(pinnedReleases('{"from":[]}'), 'kit-gate.json lists no "from" releases');
    assert.match(String(pinnedReleases(JSON.stringify({ from: [{ version: '0.561', commit: 'a'.repeat(40) }] }))), /is no \{version/u);
    assert.match(String(pinnedReleases(JSON.stringify({ from: [{ version: '0.561.0', commit: 'abc' }] }))), /is no \{version/u);
  });

  it('pins releases that kit-gate.json lists, each a real release before the built one', async () => {
    const { readFile } = await import('node:fs/promises');
    const pins = pinnedReleases(await readFile(new URL('./kit-gate.json', import.meta.url), 'utf8'));
    assert.ok(Array.isArray(pins) && pins.length >= 2, String(pins));
  });

  describe('teamrig install', () => {
    const PASSED = `STEP hosts\n  SETUP Codex CLI: hooks\nSTEP self-check\n  OK teamrig is set up: the kit home runs it\nSTEP hand-off\n  BY HAND, in this order:\nPASS teamrig ${BUILT.version} is installed: take the steps\n`;
    const SKIP = 'the install stopped at the hosts step, which failed';
    const STOPPED = `STEP kit\n  WROTE it\nSTEP hosts\n  FAILED Codex CLI: hooks.json is not valid JSON\nSTEP task UI\n  SKIPPED the task UI: ${SKIP}\nSTEP self-check\n  SKIPPED the self-check: ${SKIP}\nFAILED the install stopped at the hosts step, so teamrig is not set up\n`;
    const stopped = (stdout: string, status: number = 1): RunResult => ({ status, stdout, stderr: '' });

    it('runs only on a GitHub-hosted runner', () => {
      assert.equal(hostedRunner({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }), true);
      assert.equal(hostedRunner({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }), false);
      assert.equal(hostedRunner({ RUNNER_ENVIRONMENT: 'github-hosted' }), false);
      assert.equal(hostedRunner({}), false);
    });

    it('is run by the built release, clean and with a broken hooks file, each in a home of its own', () => {
      const [clean, broken] = installRuns(INPUT);
      assert.deepEqual([clean?.home, broken?.home], [join(ROOT, 'install'), join(ROOT, 'install-stopped')]);
      for (const run of [clean, broken]) {
        assert.deepEqual(run?.steps[1]?.request.args, [join(BUILT.plugin, 'dist', 'cli', 'main.js'), 'install', '--tag', 'v0.564.0', '--commit', BUILT.commit, '--yes']);
      }
      assert.doesNotMatch(clean?.steps[0]?.request.args.at(-1) ?? '', /hooks\.json/u);
      assert.match(broken?.steps[0]?.request.args.at(-1) ?? '', /hooks\.json/u);
      assert.equal(clean?.steps[1]?.check(ok(PASSED)), undefined);
      assert.equal(broken?.steps[1]?.check(stopped(STOPPED)), undefined);
      assert.equal(clean?.steps[2]?.request.args[0], homeLayout(join(ROOT, 'install')).launcher);
    });

    it('finds a stand-in Codex CLI as a script, and on Windows as an npm launcher with its target', () => {
      assert.deepEqual(standInCodex('darwin', '/p').map((file) => file.path), [join('/p', 'codex')]);
      const windows = standInCodex('win32', '/p');
      assert.deepEqual(windows.map((file) => file.path), [join('/p', 'codex.cmd'), join('/p', 'codex.js')]);
      assert.match(windows[0]?.text ?? '', /"%dp0%\\codex\.js" %\*\r\n$/u);
    });

    it('must pass with its self-check OK and PASS as its last line', () => {
      assert.equal(installedProblem(ok(PASSED), BUILT.version), undefined);
      assert.match(installedProblem({ status: 1, stdout: `${STOPPED}`, stderr: 'boom' }, BUILT.version) ?? '', /exit 1: FAILED Codex CLI: hooks\.json is not valid JSON \| FAILED the install .+ \| boom$/u);
      assert.match(installedProblem({ status: null, stdout: '', stderr: 'ETIMEDOUT' }, BUILT.version) ?? '', /exit none: ETIMEDOUT$/u);
      assert.match(installedProblem(ok(PASSED.replace('  OK', '  MAYBE')), BUILT.version) ?? '', /self-check did not pass/u);
      assert.match(installedProblem(ok(`${PASSED}more\n`), BUILT.version) ?? '', /last line is no PASS: more$/u);
    });

    it('must stop at the failed hosts step, skip every later one and say so last', () => {
      assert.equal(stoppedProblem(stopped(STOPPED)), undefined);
      assert.match(stoppedProblem(stopped(STOPPED, 0)) ?? '', /exit 0, not 1/u);
      assert.match(stoppedProblem({ status: null, stdout: '', stderr: '' }) ?? '', /exit none, not 1/u);
      assert.match(stoppedProblem(stopped(STOPPED.replace('FAILED Codex CLI', 'SKIPPED Codex CLI'))) ?? '', /does not name Codex CLI FAILED/u);
      assert.match(stoppedProblem(stopped(STOPPED.replace('STEP self-check', 'STEP other'))) ?? '', /names no self-check step/u);
      assert.match(stoppedProblem(stopped(STOPPED.replace(`SKIPPED the task UI: ${SKIP}`, 'INSTALLED the task UI'))) ?? '', /it went on to task UI/u);
      assert.match(stoppedProblem(stopped(`${STOPPED}more\n`)) ?? '', /last line does not say it stopped/u);
    });
  });

  describe('restoreUserPath', () => {
    /** A user Path in memory that a kit install set to `now`, recording each write. */
    function userPath(now: string): UserPath & { readonly written: string[] } {
      const written: string[] = [];
      let value = now;
      return {
        written,
        read: () => value,
        write: (next) => {
          written.push(next);
          value = next;
        },
      };
    }

    it('writes back the Path read before the gate when a kit install changed it', () => {
      const path = userPath('%USERPROFILE%\\bin;C:\\scratch\\.teamrig\\bin');
      assert.equal(restoreUserPath('%USERPROFILE%\\bin', path), true);
      assert.deepEqual(path.written, ['%USERPROFILE%\\bin']);
    });

    it('writes nothing when the Path is as it was, or when there is no user Path to keep', () => {
      const path = userPath('%USERPROFILE%\\bin');
      assert.equal(restoreUserPath('%USERPROFILE%\\bin', path), false);
      assert.equal(restoreUserPath(undefined, path), false);
      assert.equal(restoreUserPath('%USERPROFILE%\\bin', undefined), false);
      assert.deepEqual(path.written, []);
    });
  });

  describe('windowsUserPath', () => {
    interface Call {
      readonly command: string;
      readonly value: string | undefined;
    }

    /** A PowerShell that answers every command with `result`, recording each command and the value handed to it. */
    function shell(result: RunResult): { readonly run: PowerShell; readonly calls: Call[] } {
      const calls: Call[] = [];
      return {
        calls,
        run: (command, env) => {
          calls.push({ command, value: env['KIT_GATE_USER_PATH'] });
          return result;
        },
      };
    }

    it('reads the unexpanded user Path, its trailing line break dropped', () => {
      const fake = shell({ status: 0, stdout: '%USERPROFILE%\\bin\r\n', stderr: '' });
      assert.equal(windowsUserPath(fake.run, {}).read(), '%USERPROFILE%\\bin');
      assert.match(fake.calls[0]?.command ?? '', /HKCU:\\Environment.*DoNotExpandEnvironmentNames/u);
    });

    it('writes the value through the environment, never inside the command', () => {
      const fake = shell({ status: 0, stdout: '', stderr: '' });
      windowsUserPath(fake.run, { KEPT: 'yes' }).write("C:\\it's\\bin");
      assert.equal(fake.calls[0]?.value, "C:\\it's\\bin");
      assert.doesNotMatch(fake.calls[0]?.command ?? '', /it's/u);
      assert.match(fake.calls[0]?.command ?? '', /-Type ExpandString/u);
    });

    it('throws with the exit status and error output when PowerShell fails', () => {
      const fake = shell({ status: 1, stdout: '', stderr: 'access denied\r\n' });
      assert.throws(() => windowsUserPath(fake.run, {}).read(), /powershell failed \(exit 1\): access denied$/u);
    });
  });

  describe('powerShell', () => {
    it('starts powershell.exe with no profile or prompt, the command as one argument, its stdin empty', () => {
      const started: { request: RunRequest; env: Readonly<Record<string, string | undefined>>; cwd: string; timeout: number }[] = [];
      const run = powerShell(
        (request, options) => {
          started.push({ request, env: options.env, cwd: options.cwd, timeout: options.timeout });
          return { status: 0, stdout: 'out', stderr: '' };
        },
        'C:\\work',
        5000,
      );
      assert.deepEqual(run("Get-Item 'HKCU:\\Environment'", { KEPT: 'yes' }), { status: 0, stdout: 'out', stderr: '' });
      assert.deepEqual(started, [
        {
          request: { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', "Get-Item 'HKCU:\\Environment'"], input: '' },
          env: { KEPT: 'yes' },
          cwd: 'C:\\work',
          timeout: 5000,
        },
      ]);
    });
  });

  describe('keepUserPath', () => {
    /** A Windows user Path in the registry, read and written through a fake PowerShell; `install` is a kit install's change. */
    function registry(now: string): { readonly run: PowerShell; readonly install: (value: string) => void; readonly commands: string[] } {
      const commands: string[] = [];
      let value = now;
      return {
        commands,
        install: (next) => {
          value = next;
        },
        run: (command, env) => {
          commands.push(command);
          const written = env['KIT_GATE_USER_PATH'];
          if (written !== undefined) value = written;
          return { status: 0, stdout: written === undefined ? `${value}\r\n` : '', stderr: '' };
        },
      };
    }

    it('on Windows reads the Path first and writes it back once a kit install changed it, saying so', () => {
      const fake = registry('%USERPROFILE%\\bin');
      const kept = keepUserPath('win32', fake.run, {});
      fake.install('%USERPROFILE%\\bin;C:\\scratch\\.teamrig\\bin');
      assert.deepEqual(kept.restore(), ['the user Path the kit installs changed is written back']);
      assert.equal(fake.commands.length, 3);
      assert.deepEqual(keepUserPath('win32', fake.run, {}).restore(), []);
    });

    it('on Windows writes nothing and says nothing when the Path is as it was', () => {
      const fake = registry('%USERPROFILE%\\bin');
      assert.deepEqual(keepUserPath('win32', fake.run, {}).restore(), []);
      assert.equal(fake.commands.length, 2);
    });

    it('elsewhere runs no PowerShell at all, as no user-wide Path is written there', () => {
      for (const platform of ['linux', 'darwin'] as const) {
        const fake = registry('unused');
        assert.deepEqual(keepUserPath(platform, fake.run, {}).restore(), []);
        assert.deepEqual(fake.commands, []);
      }
    });
  });
});
