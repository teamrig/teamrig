import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadShippedHosts, type ShippedHosts } from '../../composition/host-ports.ts';
import { VERSION_FIELD } from '../../core/jsonl.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { KIT_CURRENT_FORMAT, kitCurrentPath, kitCurrentRecordPath } from '../../kit/kit-versions.ts';
import type { RequirementProblem } from '../../requirements/requirements.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { CliHarness, TEAM, type RunOptions } from '../../testing/cli-harness.ts';
import { FakeHooks } from '../../testing/fake-hooks.ts';
import { writeKitRelease } from '../../testing/kit-release.ts';
import { SHIPPED_HOST } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { EXIT } from '../runtime.ts';

const ADD = '/bin/claude plugin marketplace add teamrig/teamrig';
const INSTALL = '/bin/claude plugin install teamrig@teamrig';
/** An absolute kit home on every OS. */
const KIT_HOME = resolve('/', 'kit-home');
const NO_VARIABLES = { marks: [], identity: [] };
const SHIPPED: ShippedHosts = { 'claude-code': { name: 'Claude Code', ports: SHIPPED_HOST, sessionVariables: NO_VARIABLES, repoGlobs: [] } };
const PREVIEW_HOST = [
  'STEP hosts',
  '  PREVIEW nothing run (add --yes to run) Claude Code: installs teamrig from the teamrig marketplace (teamrig/teamrig)',
  '    RUN claude plugin marketplace add teamrig/teamrig',
  '    RUN claude plugin install teamrig@teamrig',
];
const READY = ['STEP prerequisites', '  UNCHANGED every prerequisite is met', 'STEP kit', `  UNCHANGED teamrig ${KIT_VERSION} is current in ${KIT_HOME}`];

/** A machine with the claude program on PATH, its kit home running this version unless `kit` is false. */
async function machine(kit = true): Promise<CliHarness> {
  const harness = new CliHarness(TEAM);
  await harness.files.write('/bin/claude', '');
  if (kit) {
    const record = { [VERSION_FIELD]: KIT_CURRENT_FORMAT, version: KIT_VERSION, listHash: 'a'.repeat(64), source: { kind: 'claude-code-plugin' }, pinned: false };
    await harness.files.write(kitCurrentRecordPath(KIT_HOME), `${JSON.stringify(record)}\n`);
    await harness.files.write(kitCurrentPath(KIT_HOME), `${KIT_VERSION}\n`);
  }
  return harness;
}

interface InstallRun {
  readonly hooks?: FakeHooks;
  /** The run's own terminal: false as under an AI CLI's shell tool; default true. */
  readonly interactive?: boolean;
  /** An agent's mark in the run's environment. */
  readonly agent?: boolean;
  /** An environment variable a shipped AI CLI sets in its agent's runs, set in the run's environment. */
  readonly mark?: string;
  readonly shippedHosts?: ShippedHosts;
  readonly stdin?: string;
  readonly problems?: readonly RequirementProblem[];
  /** The script of the running teamrig, whose folder a release install copies. */
  readonly self?: string;
}

function run(kit: CliHarness, argv: readonly string[], given: InstallRun = {}): ReturnType<CliHarness['run']> {
  const problems = given.problems ?? [];
  const options: RunOptions = {
    hooks: given.hooks ?? new FakeHooks(),
    platform: 'linux',
    env: { PATH: '/bin', TEAMRIG_HOME: KIT_HOME, ...(given.agent === true ? { CLAUDECODE: '1' } : {}), ...(given.mark === undefined ? {} : { [given.mark]: '1' }) },
    probe: new MemoryPathProbe(kit.files),
    shippedHosts: given.shippedHosts ?? SHIPPED,
    interactive: given.interactive ?? true,
    requirements: { problems: async () => problems },
    ...(given.stdin === undefined ? {} : { stdin: given.stdin }),
    ...(given.self === undefined ? {} : { self: { node: '/usr/bin/node', script: given.self, execArgv: [] } }),
  };
  return kit.run(['install', ...argv], options);
}

describe('teamrig install', () => {
  it('shows each step without --yes off a terminal, runs nothing, and names the run that installs', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, [], { hooks, interactive: false });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [...READY, ...PREVIEW_HOST, 'NOTE nothing written: run teamrig install --yes in your own terminal to install']);
    assert.deepEqual(hooks.ran, []);
  });

  it('with --yes takes the current kit as it is and sets up each AI CLI', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { hooks });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      ...READY,
      'STEP hosts',
      '  INSTALLED Claude Code: teamrig from the teamrig marketplace (teamrig/teamrig); a new session runs it',
    ]);
    assert.deepEqual(hooks.commands, [ADD, INSTALL]);
  });

  it('fails the kit step where this version is not installed and the run names no release, and skips the AI CLIs', async () => {
    const kit = await machine(false);
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { hooks });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout.slice(2), [
      'STEP kit',
      `  FAILED teamrig ${KIT_VERSION} is not installed in ${KIT_HOME}, and this run names no release to install: run npx teamrig install, which names it`,
      'STEP hosts',
      '  SKIPPED every AI CLI: their hooks run the kit, whose step failed',
    ]);
    assert.deepEqual(hooks.ran, []);
  });

  it('names a missing prerequisite and exits failed, and still runs the other steps', async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, ['--yes'], { hooks, problems: [{ kind: 'git-missing' }] });
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout[0], 'STEP prerequisites');
    assert.match(result.stdout[1] ?? '', /^ {2}FAILED .*git/);
    assert.deepEqual(hooks.commands, [ADD, INSTALL]);
  });

  describe('with the release --tag and --commit name', () => {
    const CLONE = join('/', 'srv', 'install', 'teamrig', 'plugins', 'teamrig');
    const RELEASE = ['--tag', `v${KIT_VERSION}`, '--commit', 'c'.repeat(40)];

    it("previews the kit step as kit install does, its lines under the step, and writes nothing", async () => {
      const kit = await machine(false);
      await writeKitRelease(kit.files, CLONE, KIT_VERSION);
      const result = await run(kit, RELEASE, { interactive: false, self: join(CLONE, 'dist', 'cli', 'main.js') });
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.equal(result.stdout[2], 'STEP kit');
      assert.match(result.stdout[3] ?? '', new RegExp(`^ {2}PREVIEW nothing written .*github-release v${KIT_VERSION}`, 'u'));
      assert.equal(kit.files.get(kitCurrentPath(KIT_HOME)), undefined);
    });

    it('fails the kit step on a refused release, naming why, and skips the AI CLIs', async () => {
      const kit = await machine(false);
      const hooks = new FakeHooks();
      const source = join('/', 'srv', 'src', 'teamrig', 'plugins', 'teamrig', 'dist', 'cli', 'main.js');
      const result = await run(kit, [...RELEASE, '--yes'], { hooks, self: source });
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stdout[3] ?? '', /^ {2}FAILED teamrig install: .* holds no integrity list/u);
      assert.deepEqual(result.stdout.slice(4), ['STEP hosts', '  SKIPPED every AI CLI: their hooks run the kit, whose step failed']);
      assert.deepEqual([hooks.ran, kit.files.get(kitCurrentPath(KIT_HOME))], [[], undefined]);
    });
  });

  it('refuses a --host that names no AI CLI teamrig ships', async () => {
    const kit = await machine();
    const result = await run(kit, ['--host', 'claude-code', '--yes']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const unknown = await run(kit, ['--host', 'nope', '--yes']);
    assert.notEqual(unknown.code, EXIT.ok);
  });

  it("asks the person a yes in their own terminal after the preview, and writes on a typed y", async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const result = await run(kit, [], { hooks, stdin: 'y\n' });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(result.stdout.includes(`Install teamrig ${KIT_VERSION} as shown? [y/N]`), result.stdout.join('\n'));
    assert.deepEqual(hooks.commands, [ADD, INSTALL]);
  });

  it('writes nothing when the person types no yes', async () => {
    for (const stdin of ['\n', 'no\n', '']) {
      const kit = await machine();
      const hooks = new FakeHooks();
      const result = await run(kit, [], { hooks, stdin });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(result.stdout.at(-1), 'NOTE nothing written: no yes was typed', JSON.stringify(stdin));
      assert.deepEqual(hooks.ran, [], JSON.stringify(stdin));
    }
  });

  it("never asks in an agent's run, even in a terminal, and refuses its --yes", async () => {
    const kit = await machine();
    const hooks = new FakeHooks();
    const preview = await run(kit, [], { hooks, agent: true, stdin: 'y\n' });
    assert.equal(preview.code, EXIT.ok, preview.stderr.join('\n'));
    assert.ok(!preview.stdout.some((line) => line.includes('[y/N]')), preview.stdout.join('\n'));
    assert.deepEqual(hooks.ran, []);
    const written = await run(kit, ['--yes'], { hooks, agent: true });
    assert.notEqual(written.code, EXIT.ok);
    assert.deepEqual(hooks.ran, []);
  });

  it("never asks under the agent's mark of any AI CLI teamrig ships, though a y is typed in a terminal (T7051 G1)", async () => {
    // Each shipped AI CLI's own marks, over the spec's ports: the marks decide who runs it, not the machine's files.
    const loaded = Object.entries(await loadShippedHosts(hostDeps().run));
    const shippedHosts: ShippedHosts = Object.fromEntries(loaded.map(([id, host]) => [id, { ...host, ports: SHIPPED_HOST }]));
    const hosts = Object.entries(shippedHosts);
    assert.ok(hosts.length >= 3, 'every shipped AI CLI is loaded');
    for (const [id, host] of hosts) {
      assert.ok(host.sessionVariables.marks.length > 0, `${id} names a mark of its agent's runs`);
      for (const mark of host.sessionVariables.marks) {
        const kit = await machine();
        const hooks = new FakeHooks();
        const before = new Map(kit.files.paths().map((path) => [path, kit.files.get(path)]));
        const result = await run(kit, [], { hooks, mark, shippedHosts, stdin: 'y\n' });
        assert.equal(result.code, EXIT.ok, `${id} ${mark}: ${result.stderr.join('\n')}`);
        assert.ok(!result.stdout.some((line) => line.includes('[y/N]')), `${id} ${mark}: ${result.stdout.join('\n')}`);
        assert.deepEqual(hooks.ran, [], `${id} ${mark}`);
        assert.deepEqual(new Map(kit.files.paths().map((path) => [path, kit.files.get(path)])), before, `${id} ${mark} wrote nothing`);
      }
    }
  });
});
