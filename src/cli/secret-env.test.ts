import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { sha256Of } from '../adapters/terminals/protocol/spawn.ts';
import { loadShippedHosts } from '../composition/host-ports.ts';
import { terminalHostOps, type TerminalHostOps } from '../composition/terminal-host-repin.ts';
import { PARKED_VARIABLES } from '../core/child-env.ts';
import { isRecord } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { OWN_VARIABLES, SYSTEM_VARIABLES } from '../core/secret-env.ts';
import { parkedDirOf, PARKED_SUFFIX } from '../delivery/parked.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { CliHarness, CONFIG_PATH, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { FakeShell } from '../testing/fake-shell.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { ok } from '../testing/hired-team.ts';

/*
 * What teamrig does with the variables a terminal host says hold its secrets, from the program's own answer to the
 * environment of the team's commands it starts. These cases stand here and not in the conformance kit: the kit runs an
 * outside host and judges its answers, and cannot see what teamrig then does with them.
 */

const HOST = '/opt/term/host';
const SECRET = 'TERM_CHANNEL_KEY';
const VALUE = 'not-a-real-secret';
/** What the shipped terminals tell their panes by, and the pane id one sets beside it. */
const PANE_VARIABLES = ['TMUX', 'TMUX_PANE', 'WT_SESSION'];

/** An outside host of one file: the real operations of `owner pin` over a program in memory that lists `secretEnv`. */
class ListingHost {
  secretEnv: unknown;
  private text = 'one';
  readonly ops: TerminalHostOps;

  constructor(secretEnv: unknown) {
    this.secretEnv = secretEnv;
    this.ops = terminalHostOps({
      env: {},
      platform: 'linux',
      read: async () => ({ kind: 'missing' }),
      readFile: async () => this.bytes(),
      stageFile: () => async () => '/copies/host',
      stageBundle: () => async () => '/copies',
      run: async (request) => ({ end: { kind: 'exited', code: 0 }, stdout: this.answer(request.input ?? ''), stderr: '' }),
    });
  }

  /** The hash an owner's first entry names: the host's file as it is now. */
  get sha256(): string {
    return sha256Of(this.bytes());
  }

  /** Puts another version of the program in its file, which lists `secretEnv`. */
  update(secretEnv: unknown): void {
    this.text = `${this.text} more`;
    this.secretEnv = secretEnv;
  }

  private bytes(): Uint8Array {
    return new TextEncoder().encode(this.text);
  }

  private answer(line: string): string {
    const request: unknown = JSON.parse(line);
    assert.ok(isRecord(request));
    const result = { interface: '1.0', requests: ['open'], interfaces: ['1.0'], seesDraft: false, secretEnv: this.secretEnv };
    return `${JSON.stringify({ jsonrpc: '2.0', id: request['id'], result })}\n`;
  }
}

interface World {
  readonly kit: CliHarness;
  readonly host: ListingHost;
  /** What the owner's `owner pin term` printed. */
  pin(): Promise<readonly string[]>;
  /** The environment a queued step of a session with `env` gets. */
  stepEnv(env: Env): Promise<Env>;
}

/**
 * A team whose owner's first entry names the host's file, not pinned by `owner pin` yet, so with no list. The harness
 * ships one AI CLI; `options` gives a case the others.
 */
function world(secretEnv: unknown, options: Pick<RunOptions, 'shippedHosts'> = {}): World {
  const host = new ListingHost(secretEnv);
  const kit = new CliHarness({ ...TEAM, terminalHosts: { term: { path: HOST, sha256: host.sha256 } } });
  return {
    kit,
    host,
    pin: async () => ok(await kit.run(['owner', 'pin', 'term'], { ...options, terminalHosts: host.ops })).stdout,
    stepEnv: async (env) => {
      const steps = new FakeSteps(kit.clock);
      ok(await kit.run(['queue', '--session', 'alpha', '--what', 'build', '--', 'npm', 'run', 'build'], { ...options, steps, env }));
      const [step] = steps.ran;
      assert.ok(step !== undefined);
      return step.env;
    },
  };
}

function has(env: Env, name: string): boolean {
  return Object.hasOwn(env, name);
}

describe('the variables a terminal host says hold its secrets: the contract', () => {
  it("a declared secret is absent from a child's environment and from a parked step file", async () => {
    const { kit, pin, stepEnv } = world([SECRET]);
    const env = { TEAMRIG_SESSION: 'alpha', PATH: '/usr/bin', PROBE: 'yes', [SECRET]: VALUE };
    assert.equal((await stepEnv(env))[SECRET], VALUE, 'nothing is left out before the owner pinned the list');
    await pin();
    const step = await stepEnv(env);
    assert.deepEqual([has(step, SECRET), step['PROBE'], step['PATH']], [false, 'yes', '/usr/bin']);

    ok(await kit.run(['queue', '--what', 'build api', '--detach', '--', 'npm', 'run', 'build'], { env, processes: new FakeProcesses() }));
    const folder = parkedDirOf(join(TEAM_HOME, 'state', 'deploys', 'detached'));
    const parked = (await kit.files.list(folder)).filter((name) => name.endsWith(PARKED_SUFFIX));
    assert.equal(parked.length, 1);
    const file = kit.files.get(join(folder, parked[0] ?? '')) ?? '';
    assert.deepEqual([file.includes(SECRET), file.includes(VALUE), file.includes('/usr/bin')], [false, false, true]);
    // The dispatcher holds the variable in memory, as the session that started it did.
    const steps = new FakeSteps(kit.clock);
    ok(await kit.run(['queue', '--dispatch'], { steps, env }));
    assert.deepEqual(steps.ran.map((ran) => [has(ran.env, SECRET), ran.env['PROBE']]), [[false, 'yes']]);
  });

  it('a bad name is dropped and the rest apply', async () => {
    const { pin, stepEnv } = world(['TERM KEY', 7, '', SECRET, '9TH', 'A'.repeat(65)]);
    const printed = await pin();
    assert.ok(printed.includes(`  hides   ${SECRET} (pinned: nothing)`), printed.join('\n'));
    assert.ok(printed.some((line) => line.startsWith('  drops   "TERM KEY", "", "9TH", "AAAA')), printed.join('\n'));
    assert.ok(printed.includes('  drops   1 item of secretEnv that is no text'), printed.join('\n'));
    const step = await stepEnv({ [SECRET]: VALUE, '9TH': 'kept' });
    assert.deepEqual([has(step, SECRET), step['9TH']], [false, 'kept']);
  });

  it('a name the system or teamrig relies on is dropped, and the child still gets that variable', async () => {
    const needed = ['Path', 'HOME', 'SystemRoot', 'TERM', 'NODE_OPTIONS', 'LC_CTYPE', 'TEAMRIG_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CODEX_HOME', ...PANE_VARIABLES];
    const { pin, stepEnv } = world([...needed, SECRET], { shippedHosts: await loadShippedHosts(hostDeps().run) });
    const printed = await pin();
    assert.ok(printed.includes(`  hides   ${SECRET} (pinned: nothing)`), printed.join('\n'));
    assert.ok(printed.some((line) => line.startsWith('  drops   "Path", "HOME", "SystemRoot", "TERM", "NODE_OPTIONS" and 7 more: ')), printed.join('\n'));
    const env = { ...Object.fromEntries(needed.map((name) => [name, 'needed'])), TEAMRIG_SESSION: 'alpha', [SECRET]: VALUE };
    const step = await stepEnv(env);
    assert.deepEqual(needed.filter((name) => !has(step, name)), []);
    assert.equal(has(step, SECRET), false);
  });

  it('a changed answer has no effect before a new pin', async () => {
    const { kit, host, pin, stepEnv } = world([SECRET]);
    await pin();
    const pinned = kit.files.get(CONFIG_PATH);
    const env = { [SECRET]: VALUE, NEW_KEY: VALUE };
    const seen = async (): Promise<readonly boolean[]> => {
      const step = await stepEnv(env);
      return [has(step, SECRET), has(step, 'NEW_KEY')];
    };
    for (const change of [() => { host.secretEnv = ['NEW_KEY']; }, () => { host.update(['NEW_KEY']); }]) {
      change();
      assert.deepEqual(await seen(), [false, true]);
      assert.equal(kit.files.get(CONFIG_PATH), pinned);
    }
    await pin();
    assert.deepEqual(await seen(), [true, false]);
  });
});

describe('the variables in force', () => {
  const PIN = { path: HOST, sha256: 'a'.repeat(64) };

  /** The step environment of a team that holds `config`, as a file written by an earlier version may. */
  async function stepOf(config: Readonly<Record<string, unknown>>, env: Env): Promise<Env> {
    const kit = new CliHarness({ ...TEAM, ...config });
    const steps = new FakeSteps(kit.clock);
    ok(await kit.run(['queue', '--session', 'alpha', '--what', 'build', '--', 'npm', 'run', 'build'], { steps, env }));
    return steps.ran[0]?.env ?? {};
  }

  it('are those of every pinned host, whichever one the session runs in, and not those of a pin before', async () => {
    const terminalHosts = { one: { ...PIN, secretEnv: ['ONE_KEY'], previous: { ...PIN, secretEnv: ['OLD_KEY'] } }, two: { ...PIN, secretEnv: ['TWO_KEY'] } };
    const step = await stepOf({ terminalHosts }, { one_key: VALUE, TWO_KEY: VALUE, OLD_KEY: VALUE });
    assert.deepEqual(['one_key', 'TWO_KEY', 'OLD_KEY'].map((name) => has(step, name)), [false, false, true]);
  });

  it('are fewer by those delivery.passEnv names', async () => {
    const step = await stepOf({ delivery: { passEnv: ['one_key'] }, terminalHosts: { one: { ...PIN, secretEnv: ['ONE_KEY', 'TWO_KEY'] } } }, { ONE_KEY: VALUE, TWO_KEY: VALUE });
    assert.deepEqual(['ONE_KEY', 'TWO_KEY'].map((name) => has(step, name)), [true, false]);
  });

  it('only add to the credentials held back, one of which a host may name too', async () => {
    const env = { GH_TOKEN: VALUE, SOME_PASSWORD: VALUE, ONE_KEY: VALUE };
    const step = await stepOf({ terminalHosts: { one: { ...PIN, secretEnv: ['GH_TOKEN', 'ONE_KEY'] } } }, env);
    assert.deepEqual(Object.keys(env).filter((name) => has(step, name)), []);
  });

  it('never hold a name something needs, though the config lists it', async () => {
    const names = [...PARKED_VARIABLES, ...SYSTEM_VARIABLES, ...OWN_VARIABLES, ...PANE_VARIABLES];
    for (let from = 0; from < names.length; from += 16) {
      const listed = names.slice(from, from + 16);
      const step = await stepOf({ terminalHosts: { one: { ...PIN, secretEnv: listed } } }, Object.fromEntries(listed.map((name) => [name, 'needed'])));
      assert.deepEqual(listed.filter((name) => !has(step, name)), []);
    }
  });
});

describe('where the variables in force are left out', () => {
  const HOSTS = { term: { path: HOST, sha256: 'a'.repeat(64), secretEnv: [SECRET] } };
  const ENV = { PROBE: 'yes', [SECRET]: VALUE };

  it('a queued step, whose log names them and not their values', async () => {
    const kit = new CliHarness({ ...TEAM, terminalHosts: HOSTS });
    const result = ok(await kit.run(['queue', '--session', 'alpha', '--what', 'build', '--', 'npm', 'run', 'build'], { steps: new FakeSteps(kit.clock), env: ENV }));
    const printed = result.stdout.join('\n');
    assert.ok(printed.includes(`(delivery.passEnv passes one): ${SECRET}`), printed);
    assert.ok(!printed.includes(VALUE));
  });

  it('a tested command, and none outside a team', async () => {
    const seen = async (kit: CliHarness): Promise<readonly unknown[]> => {
      const shell = new FakeShell(kit.clock);
      await kit.run(['test', '--', 'npm', 'test'], { shell, env: ENV });
      return [shell.ran.length, shell.ran[0]?.env['PROBE'], shell.ran[0]?.env[SECRET]];
    };
    assert.deepEqual(await seen(new CliHarness({ ...TEAM, terminalHosts: HOSTS })), [1, 'yes', undefined]);
    assert.deepEqual(await seen(new CliHarness(null, null)), [1, 'yes', VALUE]);
  });
});
