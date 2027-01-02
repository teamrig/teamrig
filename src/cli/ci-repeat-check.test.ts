import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRecord } from '../core/guards.ts';
import { parkedDirOf, PARKED_SUFFIX, parseParked } from '../delivery/parked.ts';
import { APP, CliHarness, KIT, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';
import { FakeMergeGit, MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { FakeShell } from '../testing/fake-shell.ts';
import { CLAUDE, FakeStarterWatch, SHELL } from '../testing/fake-starter-watch.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { heldBy, otherRuns } from '../testing/held-lock.ts';
import { EXIT } from './runtime.ts';

const DEPLOYS = join(TEAM_HOME, 'state', 'deploys');
const SHIP_TOOL = 'tools/ship.mjs';
const REPO = { mainCheckout: MAIN_CHECKOUT, shipTool: SHIP_TOOL };
/** A team whose app repository's CI runs the tests and the `check` script again. */
const REPEATING = { ...TEAM, delivery: { repos: { app: { ...REPO, ciRepeats: { kinds: ['test'], scripts: ['check'] } } } } };
const UNSET = { ...TEAM, delivery: { repos: { app: REPO } } };
const GIT_STARTER = { pid: 4200, parentPid: SHELL.pid, name: 'git.exe', commandLine: 'git push' };
const TESTS = ['npm', 'test'];
const WHY = 'ci-failure: the lint job of run 12';

/** Git as it answers for APP, a worktree of the app repository or of another one, counting the repository reads. */
class CountingGit extends FakeMergeGit {
  reads = 0;

  constructor(mainCheckout: string = MAIN_CHECKOUT) {
    super();
    this.checkouts.set(APP, { top: APP, branch: 'feat/t1-cli', mainCheckout, linked: true });
  }

  override commonDir(dir: string): string | undefined {
    this.reads += 1;
    return super.commonDir(dir);
  }
}

interface Ran {
  readonly kit: CliHarness;
  readonly steps: FakeSteps;
  readonly git: CountingGit;
  readonly starters: FakeStarterWatch;
  readonly result: CliResult;
}

interface Given {
  readonly team?: Readonly<Record<string, unknown>>;
  readonly git?: CountingGit;
  readonly starters?: FakeStarterWatch;
  readonly env?: Readonly<Record<string, string>>;
  /** Whether a parent step holds the host lock. */
  readonly locked?: boolean;
}

/** alpha's step `words`, queued with `flags`. */
async function queued(flags: readonly string[], words: readonly string[], given: Given = {}): Promise<Ran> {
  const kit = new CliHarness(given.team ?? REPEATING);
  const steps = new FakeSteps(kit.clock);
  const git = given.git ?? new CountingGit();
  const starters = given.starters ?? new FakeStarterWatch();
  if (given.locked === true) {
    await kit.files.write(join(KIT, 'host.lock'), heldBy());
  }
  const result = await kit.run(['queue', '--session', 'alpha', '--what', 'specs', ...flags, '--', ...words], {
    steps,
    starters,
    mergeGit: git,
    processes: new FakeProcesses(),
    ...(given.env === undefined ? {} : { env: given.env }),
    ...(given.locked === true ? { sessionProcesses: otherRuns() } : {}),
  });
  return { kit, steps, git, starters, result };
}

/** The ledger's records, each as its type, outcome and reason to run here. */
function recordsOf(kit: CliHarness): unknown[] {
  return (kit.files.get(join(DEPLOYS, 'ledger.jsonl')) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line))
    .map((record) => (isRecord(record) ? [record['type'], record['outcome'], record['localWhy']] : record));
}

function printed(result: CliResult): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

const REFUSED = [['refusal', 'refused', undefined]];

describe('a queued step that repeats a CI check (T8429)', () => {
  for (const [name, flags, words, said] of [
    ['by its kind', [], TESTS, /specs is a test step, which CI runs on the change request of app \(delivery\.repos\.app\.ciRepeats\)/],
    ['by its words, under another --kind', ['--kind', 'other'], TESTS, /specs is a test step/],
    ['by its package script', [], ['npm', 'run', 'check'], /specs runs the package script check/],
    ['queued with --detach', ['--detach'], TESTS, /push and read its checks, or say why it must run here: --local-why/],
  ] as const) {
    it(`is refused ${name}, and recorded`, async () => {
      const { kit, steps, starters, result } = await queued(flags, words);
      assert.equal(result.code, EXIT.refused, printed(result));
      assert.match(printed(result), said);
      assert.deepEqual([steps.ran.length, recordsOf(kit), starters.openWatches], [0, REFUSED, 0]);
    });
  }

  it('reads no repository from git for a team without the key, or a step that matches none of it', async () => {
    const unset = await queued([], TESTS, { team: UNSET });
    const unmatched = await queued([], ['node', 'tools/report.mjs']);
    assert.deepEqual([unset.result.code, unset.git.reads, unmatched.result.code, unmatched.git.reads], [EXIT.ok, 0, EXIT.ok, 0]);
  });

  it('runs in the folder of another repository', async () => {
    const { steps, result } = await queued([], TESTS, { git: new CountingGit('/repo/other') });
    assert.deepEqual([result.code, steps.ran.length], [EXIT.ok, 1], printed(result));
  });

  for (const [name, flags, given] of [
    ['a push runs under its host lock', [], { locked: true, env: { TEAMRIG_HOST_LOCK: 'other' } }],
    ['a pre-push hook runs', ['--pre-push'], {}],
    ['git started', [], { starters: new FakeStarterWatch([GIT_STARTER, SHELL, CLAUDE]) }],
    ['was parked before the key was set', ['--detached-run', '20300108-100000-4242'], {}],
  ] as const) {
    it(`runs when ${name}`, async () => {
      const { steps, result } = await queued(flags, TESTS, given);
      assert.deepEqual([result.code, steps.ran.length], [EXIT.ok, 1], printed(result));
    });
  }
});

describe('--local-why (T8429)', () => {
  const why = { reason: 'ci-failure', text: 'the lint job of run 12' };

  it('lets the step run with no git read, its reason on both records', async () => {
    const { kit, git, result } = await queued(['--local-why', WHY], TESTS);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual([recordsOf(kit).map((record) => (Array.isArray(record) ? record[2] : record)), git.reads], [[why, why], 0]);
  });

  it('is read from $TEAMRIG_LOCAL_WHY too, which the step does not inherit', async () => {
    const { steps, result } = await queued([], TESTS, { env: { TEAMRIG_LOCAL_WHY: WHY } });
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal('TEAMRIG_LOCAL_WHY' in (steps.ran[0]?.env ?? {}), false);
  });

  it("is not taken from a dispatcher's environment by a detached run", async () => {
    const { kit, result } = await queued(['--detached-run', '20300108-100000-4242'], TESTS, { env: { TEAMRIG_LOCAL_WHY: WHY } });
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(JSON.stringify(recordsOf(kit)).includes('run 12'), false);
  });

  it('reaches a parked step as one argument, its step words unchanged', async () => {
    const text = `lead: "quoted" & %PATH% -- it's fine`;
    const { kit, result } = await queued(['--local-why', text, '--detach'], TESTS);
    assert.equal(result.code, EXIT.ok, printed(result));
    const id = /QUEUED ([^\s:]+):/.exec(printed(result))?.[1] ?? '';
    const parked = parseParked(kit.files.get(join(parkedDirOf(join(DEPLOYS, 'detached')), `${id}${PARKED_SUFFIX}`)) ?? '');
    const argv = parked?.argv ?? [];
    assert.deepEqual([argv[argv.indexOf('--local-why') + 1], argv.slice(-3)], [text, ['--', ...TESTS]]);
  });

  it('is refused when it looks like a secret, before any record and without printing it', async () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const { kit, steps, result } = await queued(['--local-why', `lead: ${secret}`], TESTS);
    assert.deepEqual([result.code, steps.ran.length, recordsOf(kit), printed(result).includes(secret)], [EXIT.refused, 0, [], false]);
  });

  it('is a usage error naming the reasons, never the text, for another reason', async () => {
    const { steps, result } = await queued(['--local-why', 'quick: a look around'], TESTS);
    assert.deepEqual([steps.ran.length, printed(result).includes('a look around')], [0, false]);
    assert.match(printed(result), /one of ci-failure, live-proof, old-code, lead/);
  });
});

/** alpha's `teamrig test` of npm test, with `flags`. */
async function tested(flags: readonly string[], given: Pick<Given, 'team' | 'env'> = {}): Promise<{ kit: CliHarness; shell: FakeShell; result: CliResult }> {
  const kit = new CliHarness(given.team ?? REPEATING);
  const shell = new FakeShell(kit.clock);
  const result = await kit.run(['test', '--session', 'alpha', ...flags, '--', ...TESTS], {
    shell,
    starters: new FakeStarterWatch(),
    mergeGit: new CountingGit(),
    ...(given.env === undefined ? {} : { env: given.env }),
  });
  return { kit, shell, result };
}

describe('teamrig test of a check CI repeats (T8429)', () => {
  const LOG = join(TEAM_HOME, 'state', 'logs', 'test-alpha-1.log');

  it('is refused before its log is made, and recorded', async () => {
    const { kit, shell, result } = await tested([]);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /test: npm test is a test step, which CI runs on the change request of app/);
    assert.deepEqual([shell.ran.length, kit.files.get(LOG), recordsOf(kit)], [0, undefined, REFUSED]);
  });

  it('hands its reason to the queue in the environment, never in the shell line', async () => {
    const text = `lead: "quoted" & %PATH% -- it's fine`;
    const { shell, result } = await tested(['--local-why', text]);
    assert.equal(result.code, EXIT.ok, printed(result));
    const [request] = shell.ran;
    assert.deepEqual([request?.env['TEAMRIG_LOCAL_WHY'], request?.command.includes('quoted'), request?.command.includes('local-why')], [text, false, false]);
  });

  it('is refused when its reason looks like a secret, before its log is made and without printing it', async () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const { kit, shell, result } = await tested(['--local-why', `lead: ${secret}`]);
    assert.deepEqual([result.code, shell.ran.length, kit.files.get(LOG), printed(result).includes(secret)], [EXIT.refused, 0, undefined, false]);
  });

  it('is left to the queue under a queued step', async () => {
    const { kit, shell, result } = await tested([], { env: { TEAMRIG_HOST_LOCK: 'other' } });
    assert.deepEqual([result.code, shell.ran.length, recordsOf(kit)], [EXIT.ok, 1, []], printed(result));
  });

  it('runs for a team without the key', async () => {
    const { shell, result } = await tested([], { team: UNSET });
    assert.deepEqual([result.code, shell.ran.length], [EXIT.ok, 1], printed(result));
  });
});
