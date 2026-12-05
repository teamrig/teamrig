import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_OVERLAY_KEY } from '../../overlay/key-scanner.ts';
import { PACKAGES_NOT_INSTALLED, type OverlayPorts } from '../../overlay/overlay-ports.ts';
import type { PackagesLoad } from '../../overlay/packages.ts';
import { CliHarness, TEAM, type RunOptions } from '../../testing/cli-harness.ts';
import { FakePathProbe } from '../../testing/fake-processes.ts';
import { FakeHostTerminal, FakePtyStarter } from '../../testing/fake-pty.ts';
import { FakeScreenMaker } from '../../testing/fake-screen.ts';
import { FakeTerminal } from '../../testing/fake-terminal.ts';
import { FakeFolderRunner } from '../../testing/fake-folder-runner.ts';

const AI_CLI = '/usr/local/bin/ai-cli';
const ON_PATH = new FakePathProbe({ folders: [], files: [AI_CLI] });
const ENV = { PATH: '/usr/local/bin', TEAMRIG_TEAM: 'app' };

/** Lets every pending promise run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface Rig {
  readonly ports: OverlayPorts;
  readonly pty: FakePtyStarter;
  readonly host: FakeHostTerminal;
  readonly plain: FakeTerminal;
}

/** The overlay's ports with `load` as its packages' answer: by default both packages, over fakes. */
function rig(load?: PackagesLoad): Rig {
  const pty = new FakePtyStarter();
  const host = new FakeHostTerminal();
  const plain = new FakeTerminal(true);
  const answer: PackagesLoad = load ?? { kind: 'loaded', packages: { pty, screens: new FakeScreenMaker() } };
  return { ports: { packages: async () => answer, host, plain, runner: new FakeFolderRunner().run }, pty, host, plain };
}

function optionsOf(ports: OverlayPorts, env: Record<string, string> = ENV): RunOptions {
  return { overlay: ports, probe: ON_PATH, interactive: true, env };
}

describe('teamrig run', () => {
  it('runs the program plainly with a one-line note when the packages are not installed, passing its exit code', async () => {
    const kit = new CliHarness();
    const { ports, plain, pty } = rig(PACKAGES_NOT_INSTALLED);
    plain.answers(() => ({ kind: 'exited', code: 3 }));
    const result = await kit.run(['run', '--', 'ai-cli', '--resume'], optionsOf(ports));
    assert.equal(result.code, 3);
    assert.deepEqual(result.stderr, ['teamrig run: the task view is off (its packages are not installed; run `teamrig overlay install --yes`); ai-cli runs as usual.']);
    assert.deepEqual(plain.ran.map((run) => [run.program, run.args]), [[AI_CLI, ['--resume']]]);
    assert.equal(pty.children.length, 0);
  });

  it('runs plainly, never asking for the packages, when no person types in this terminal', async () => {
    const kit = new CliHarness();
    let asked = 0;
    const { plain, host } = rig();
    const ports: OverlayPorts = { packages: async () => { asked += 1; return PACKAGES_NOT_INSTALLED; }, host, plain, runner: new FakeFolderRunner().run };
    const result = await kit.run(['run', '--', 'ai-cli'], { ...optionsOf(ports), interactive: false });
    assert.equal(result.code, 0);
    assert.deepEqual(result.stderr, ['teamrig run: the task view is off (this is no terminal a person types in); ai-cli runs as usual.']);
    assert.equal(asked, 0);
    assert.equal(plain.ran.length, 1);
  });

  it('exits 1 naming the program when it is not on PATH, starting nothing', async () => {
    const kit = new CliHarness();
    const { ports, plain, pty } = rig();
    const result = await kit.run(['run', '--', 'not-there'], optionsOf(ports));
    assert.equal(result.code, 1);
    assert.match(result.stderr.join('\n'), /^teamrig run: not-there was not found on PATH/);
    assert.equal(plain.ran.length, 0);
    assert.equal(pty.children.length, 0);
  });

  it('refuses a line with no program after --', async () => {
    const kit = new CliHarness();
    const { ports } = rig();
    const result = await kit.run(['run'], optionsOf(ports));
    assert.notEqual(result.code, 0);
    assert.match(result.stderr.join('\n'), /name the program after --/);
  });

  it("starts the program in a pseudo-terminal, shows the session's tasks on the key, and returns its exit code", async () => {
    const kit = new CliHarness();
    const added = await kit.run(['add', '--title', 'Wire the view', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']);
    assert.equal(added.code, 0, added.stderr.join('\n'));
    const { ports, pty, host } = rig();
    const running = kit.run(['run', '--session', 'alpha', '--', 'ai-cli', 'chat'], optionsOf(ports));
    await settle();
    await settle();
    const child = pty.last();
    assert.equal(child.request.program, AI_CLI);
    assert.deepEqual(child.request.args, ['chat']);
    host.type(DEFAULT_OVERLAY_KEY.bytes);
    for (let i = 0; i < 10; i += 1) await settle();
    const shown = host.drawn.join('');
    assert.match(shown, /teamrig · alpha/);
    assert.match(shown, /Wire the view/);
    assert.deepEqual(child.written, []);
    child.end({ kind: 'exited', code: 7 });
    const result = await running;
    assert.equal(result.code, 7);
    assert.deepEqual(result.stderr, []);
  });

  it("opens the view on the team's own overlay key, sending the default key on to the program", async () => {
    const kit = new CliHarness({ ...TEAM, open: { overlayKey: 'Ctrl+O' } });
    const { ports, pty, host } = rig();
    const running = kit.run(['run', '--session', 'alpha', '--', 'ai-cli'], optionsOf(ports));
    await settle();
    await settle();
    const child = pty.last();
    host.type(DEFAULT_OVERLAY_KEY.bytes);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.doesNotMatch(host.drawn.join(''), /teamrig · alpha/);
    assert.deepEqual(child.written, [DEFAULT_OVERLAY_KEY.bytes]);
    host.type(String.fromCharCode(0x0f));
    for (let i = 0; i < 10; i += 1) await settle();
    assert.match(host.drawn.join(''), /teamrig · alpha/);
    assert.deepEqual(child.written, [DEFAULT_OVERLAY_KEY.bytes]);
    child.end({ kind: 'exited', code: 0 });
    assert.equal((await running).code, 0);
  });

  it('opens a notice on the default key when the team config cannot be read', async () => {
    const kit = new CliHarness('{ not json');
    const { ports, pty, host } = rig();
    const running = kit.run(['run', '--session', 'alpha', '--', 'ai-cli'], optionsOf(ports));
    await settle();
    await settle();
    host.type(DEFAULT_OVERLAY_KEY.bytes);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.match(host.drawn.join(''), /teamrig could not read the team con/);
    pty.last().end({ kind: 'exited', code: 0 });
    assert.equal((await running).code, 0);
  });

  it('opens a notice on the default key when no team is found, naming the session missing first', async () => {
    for (const [args, shown] of [[['run', '--', 'ai-cli'], /no session to show/], [['run', '--session', 'alpha', '--', 'ai-cli'], /team/]] as const) {
      const kit = new CliHarness(TEAM, null);
      const { ports, pty, host } = rig();
      const running = kit.run([...args], optionsOf(ports, { PATH: ENV.PATH }));
      await settle();
      await settle();
      host.type(DEFAULT_OVERLAY_KEY.bytes);
      for (let i = 0; i < 10; i += 1) await settle();
      assert.match(host.drawn.join(''), shown);
      assert.doesNotMatch(host.drawn.join(''), /teamrig · alpha/);
      pty.last().end({ kind: 'exited', code: 0 });
      assert.equal((await running).code, 0);
    }
  });

  it('returns 128 + n when the program ends on signal n', async () => {
    const kit = new CliHarness();
    const { ports, pty } = rig();
    const running = kit.run(['run', '--session', 'alpha', '--', 'ai-cli'], optionsOf(ports));
    await settle();
    await settle();
    pty.last().end({ kind: 'signal', signal: 'SIGTERM' });
    assert.equal((await running).code, 143);
  });

  it('opens a notice instead of tasks when no session is named', async () => {
    const kit = new CliHarness();
    const { ports, pty, host } = rig();
    const running = kit.run(['run', '--', 'ai-cli'], optionsOf(ports));
    await settle();
    await settle();
    host.type(DEFAULT_OVERLAY_KEY.bytes);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.match(host.drawn.join(''), /no session to show/);
    pty.last().end({ kind: 'exited', code: 0 });
    assert.equal((await running).code, 0);
  });

  it('opens a notice naming the problem when the session is not on the team', async () => {
    const kit = new CliHarness();
    const { ports, pty, host } = rig();
    const running = kit.run(['run', '--session', 'nobody', '--', 'ai-cli'], optionsOf(ports));
    await settle();
    await settle();
    host.type(DEFAULT_OVERLAY_KEY.bytes);
    for (let i = 0; i < 10; i += 1) await settle();
    assert.match(host.drawn.join(''), /nobody/);
    assert.doesNotMatch(host.drawn.join(''), /teamrig · nobody/);
    pty.last().end({ kind: 'exited', code: 0 });
    assert.equal((await running).code, 0);
  });
});
