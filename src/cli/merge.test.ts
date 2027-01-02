import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatSnapshot } from '../budget/snapshot.ts';
import { isRecord } from '../core/guards.ts';
import { KIT_VERSION } from '../core/version.ts';
import { PIPELINE_FREEZES_FILE } from '../delivery/pipeline-freezes.ts';
import { parseRunRecord } from '../delivery/detached-runs.ts';
import type { CommitStat } from '../push-guard/commit-size.ts';
import { passRecordPath } from '../push-guard/pass-record.ts';
import { parkedDirOf, parseParked, PARKED_SUFFIX, type ParkedStep } from '../delivery/parked.ts';
import { APP, CliHarness, HIDING_HOSTS, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeHooks } from '../testing/fake-hooks.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { FakeMergeGit, MAIN_CHECKOUT, WORKTREE } from '../testing/fake-merge-git.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { FakeStarterWatch } from '../testing/fake-starter-watch.ts';
import { FakeSteps } from '../testing/fake-steps.ts';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { bothRun, heldBy, otherRuns, waiterAhead } from '../testing/held-lock.ts';
import { lineRequests } from '../testing/line-tickets.ts';
import { ROOMY_FREE_MB } from '../testing/quiet-delivery.ts';
import { WakeAsks } from '../wake/asks.ts';
import { EXIT } from './runtime.ts';

const LEDGER = join(TEAM_HOME, 'state', 'deploys', 'ledger.jsonl');
const LOCK = join(KIT, 'host.lock');
/** The pipeline freezes beside the host lock in the kit home. */
const FREEZES = join(KIT, PIPELINE_FREEZES_FILE);
const MINUTE = 60_000;
const SESSION_ID = '0f8e2c4a-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
const DEPLOYING = { ...TEAM, delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT, deploysOnPush: ['cloud-api'] } } } };
const MERGE_RUN = ['merge', '--session', 'alpha'];
/** A run in the worktree, outside the project folder: its team comes from $TEAMRIG_TEAM. */
const IN_WORKTREE = { cwd: WORKTREE, env: { TEAMRIG_TEAM: 'app' } };

interface World {
  readonly kit: CliHarness;
  readonly git: FakeMergeGit;
  readonly steps: FakeSteps;
}

/** A team whose push takes 2 minutes and lands, as git push does when origin takes it. */
function world(config: Readonly<Record<string, unknown>> = DEPLOYING): World {
  const kit = new CliHarness(config);
  const git = new FakeMergeGit();
  const steps = new FakeSteps(kit.clock).ends(0, 2 * MINUTE).whileRunning(async (request) => {
    git.pushed('main', git.heads.get(request.cwd) ?? '');
  });
  return { kit, git, steps };
}

function ledgerOf(kit: CliHarness): unknown[] {
  return (kit.files.get(LEDGER) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));
}

describe("teamrig merge pushes with the key saved for the origin's owner (T3139)", () => {
  const ORIGIN = 'https://github.com/acme/app.git';
  const HELPER = 'credential.https://github.com.helper';
  const RECEIVE = 'https://github.com/acme/app.git/info/refs?service=git-receive-pack';

  /** A merge in a repository `worktree add` never wired; `wiredAtPush` is whether git had the helper as the push began. */
  async function merged(answers: FakeGitAnswers): Promise<{ readonly code: number; readonly stdout: string; readonly wiredAtPush: boolean; readonly configs: readonly string[] }> {
    const { kit, git, steps } = world();
    const worktreeGit = new FakeWorktreeGit({ origin: ORIGIN, worktrees: [{ path: MAIN_CHECKOUT, branch: 'main', locked: undefined, head: undefined }], ...answers });
    const configs = (): readonly string[] => worktreeGit.steps.filter((step) => step.startsWith('config'));
    let wiredAtPush = false;
    steps.whileRunning(async (request) => {
      wiredAtPush = configs().some((step) => step.startsWith(`config --local ${HELPER}`) && step.includes('git-credential'));
      git.pushed('main', git.heads.get(request.cwd) ?? '');
    });
    const result = await kit.run(MERGE_RUN, {
      ...IN_WORKTREE,
      mergeGit: git,
      steps,
      worktrees: { git: worktreeGit, files: new FakeWorktreeFiles() },
      credentials: new FakeCredentials().saves('teamrig-gh-acme', 'acme-key'),
      http: new FakeHttp().answers('GET', RECEIVE, 200, '', { 'content-type': 'application/x-git-receive-pack-advertisement' }),
    });
    return { code: result.code, stdout: result.stdout.join('\n'), wiredAtPush, configs: configs() };
  }

  it("makes teamrig git's credential helper before the push, never printing the key", async () => {
    const end = await merged({});
    assert.equal(end.code, EXIT.ok, end.stdout);
    assert.ok(end.wiredAtPush, end.configs.join('\n'));
    assert.match(end.stdout, /now takes the key saved for acme for https:\/\/github\.com/u);
    assert.doesNotMatch([end.stdout, ...end.configs].join('\n'), /acme-key/u);
  });

  it("says so and merges with git's login settings as they were when no key is saved for the owner", async () => {
    const end = await merged({ origin: 'https://github.com/other/app.git' });
    assert.equal(end.code, EXIT.ok, end.stdout);
    assert.match(end.stdout, /NOTE git's login settings left as they were: /u);
    assert.deepEqual(end.configs, []);
  });

  it('merges from an origin whose URL holds a login, never printing that login', async () => {
    const origin = new URL(ORIGIN);
    origin.username = 'some-user';
    origin.password = 'some-secret';
    const end = await merged({ origin: origin.href });
    assert.equal(end.code, EXIT.ok, end.stdout);
    assert.match(end.stdout, /NOTE git's login settings left as they were: origin https:\/\/github\.com\/acme\/app\.git is no /u);
    assert.doesNotMatch(end.stdout, /some-user|some-secret/u);
  });

  it('says so and still merges when git refuses the config write', async () => {
    const end = await merged({ configFailsOn: HELPER });
    assert.equal(end.code, EXIT.ok, end.stdout);
    assert.match(end.stdout, /WARN the push may not use the saved key: /u);
  });
});

describe('teamrig merge', () => {
  it('merges the branch of the current folder, records the push and the deploy it starts, and prints DONE', async () => {
    const { kit, git, steps } = world();
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.deepEqual(result, {
      code: 0,
      stdout: [
        `2030-01-08 10:00:04 UTC NOTE git's login settings left as they were: ${MAIN_CHECKOUT} has no origin remote git could read`,
        '2030-01-08 10:00:04 UTC pushing feat (rebased) to main; the pre-push hook runs now',
        '2030-01-08 10:02:04 UTC deleted feat on origin',
        '2030-01-08 10:02:04 UTC deleted the local feat',
        `2030-01-08 10:02:04 UTC next: teamrig worktree remove "${WORKTREE}"`,
        'DONE pushed rebased to main; cloud-api deploy on push',
      ],
      stderr: [],
    });
    assert.equal(steps.ran[0]?.cwd, WORKTREE);
    assert.equal(kit.files.get(LOCK), undefined, 'the lock is released');
    const start = { type: 'heavy', id: 'id-2', session: 'alpha', what: 'merge app: push feat to main', kind: 'merge', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [
      start,
      { ...start, endedAt: '2030-01-08T10:02:04.000Z', exitCode: 0 },
      {
        type: 'deploy',
        kind: 'deploy',
        session: 'alpha',
        repo: 'app',
        range: 'rebased',
        what: 'merge feat',
        note: 'pushed to main; cloud-api deploy on push, not watched by teamrig',
        startedAt: '2030-01-08T10:00:04.000Z',
        rolledAt: '2030-01-08T10:02:04.000Z',
      },
    ]);
  });

  it("fits its push to the host's idle cores: the worker count in its environment, a longer limit, both recorded (T7734)", async () => {
    const { kit, git, steps } = world();
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps, cpu: new FakeHostCpu(20, 10) });
    assert.equal(result.code, 0, result.stdout.join('\n'));
    assert.deepEqual([steps.ran[0]?.env['TEAMRIG_CPU_WORKERS'], steps.ran[0]?.timeoutMs], ['2', 135 * MINUTE]);
    const start = { type: 'heavy', id: 'id-2', session: 'alpha', what: 'merge app: push feat to main', kind: 'merge', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 20, cpuWorkers: 2, maxRunMinutes: 135, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit)[0], start);
  });

  it('keeps the branch on origin and here with --keep-remote and --no-delete-local', async () => {
    const { kit, git, steps } = world();
    const result = await kit.run([...MERGE_RUN, '--keep-remote', '--no-delete-local'], { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(result.code, 0);
    assert.ok(!git.log.some((line) => line.startsWith('deleteRemoteBranch') || line.startsWith('detach')));
    assert.equal(result.stdout.at(-2), `2030-01-08 10:02:04 UTC next: teamrig worktree remove "${WORKTREE}" --delete-branch`);
  });

  it('prints FAILED and exits 1 when the push does not merge the branch', async () => {
    const { kit, git, steps } = world();
    steps.ends(1).whileRunning(async () => undefined);
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(result.code, 1);
    assert.equal(result.stdout.at(-1), "FAILED the push exited 1; origin's main is at base, not at rebased");
    assert.equal(kit.files.get(LOCK), undefined, 'the lock is released');
  });

  it('kills the push once the shell that started it ended, records exit 129, frees the lock and pushes no more', async () => {
    const { kit, git, steps } = world();
    const starters = new FakeStarterWatch();
    steps.whileRunning(async () => {
      git.pushed('main', 'moved');
      starters.end();
    });
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps, starters });
    assert.deepEqual([result.code, result.stdout.at(-1)], [1, "FAILED the push was killed when its launching shell ended (exit 129); origin's main is at moved, not at rebased"]);
    const start = { type: 'heavy', id: 'id-2', session: 'alpha', what: 'merge app: push feat to main', kind: 'merge', kit: KIT_VERSION, queuedAt: '2030-01-08T10:00:00.000Z', queueFreeMb: ROOMY_FREE_MB, startIdleCpuPct: 100, startedAt: '2030-01-08T10:00:04.000Z', endedAt: null, exitCode: null };
    assert.deepEqual(ledgerOf(kit), [start, { ...start, endedAt: '2030-01-08T10:00:04.000Z', exitCode: 129, endFreeMb: ROOMY_FREE_MB }]);
    assert.deepEqual([steps.ran.length, kit.files.get(LOCK), starters.openWatches], [1, undefined, 0]);
  });

  it('stops waiting for the host lock once the shell that started it ended, pushing nothing and leaving the lock to its holder', async () => {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const starters = new FakeStarterWatch();
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      starters.end();
    };
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps, starters, sleep, sessionProcesses: otherRuns() });
    assert.equal(result.code, 1);
    assert.equal(result.stdout.at(-1), "STOPPED before the host lock was free: nothing ran; re-run the same command in the background with no human's OK, unless you or the human stopped it on purpose");
    assert.equal(result.stdout.at(-2), '2030-01-08 10:00:02 UTC its launching shell ended (bash.exe 4100) while it waited: no one waits for it any more');
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER), starters.openWatches], [[], heldBy(), undefined, 0]);
  });

  it('refuses at once under a live queued step, which it would wait on while the step waits for it, pushing nothing', async () => {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const starters = new FakeStarterWatch();
    const env = { ...IN_WORKTREE.env, TEAMRIG_HOST_LOCK: 'other' };
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, env, mergeGit: git, steps, starters, sessionProcesses: otherRuns() });
    const refusal = result.stdout.at(-1) ?? '';
    assert.equal(result.code, 2);
    assert.ok(refusal.startsWith('REFUSED teamrig merge takes the whole host lock itself, so under the queued step of '), refusal);
    assert.ok(refusal.endsWith('run teamrig merge without teamrig queue, as it waits in the host lock\'s line on its own'), refusal);
    assert.deepEqual([steps.ran, kit.files.get(LOCK), kit.files.get(LEDGER), starters.openWatches], [[], heldBy(), undefined, 0]);
  });

  it('merges as usual when $TEAMRIG_HOST_LOCK names no live lock, a leftover in the shell, and says so', async () => {
    const { kit, git, steps } = world();
    const env = { ...IN_WORKTREE.env, TEAMRIG_HOST_LOCK: 'gone' };
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, env, mergeGit: git, steps });
    assert.equal(result.code, EXIT.ok);
    assert.ok(result.stdout.some((line) => line.endsWith('$TEAMRIG_HOST_LOCK names no live host lock: taking the lock as usual')), result.stdout.join('\n'));
    assert.deepEqual([steps.ran.length, kit.files.get(LOCK)], [1, undefined]);
  });

  it('prints WAITING with the merge command’s last line and exits 75 when the command waits, pushing nothing', async () => {
    const MERGE = ['node', 'merge.ts'];
    const { kit, git, steps } = world({ ...TEAM, delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT, merge: { command: MERGE } } } } });
    const hooks = new FakeHooks(kit.clock).answer(MERGE, { end: 75, lines: ['https://forge/pr/7'] });
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps, hooks });
    assert.equal(result.code, 75);
    assert.equal(result.stdout.at(-2), `2030-01-08 10:00:04 UTC next: run teamrig merge again in ${WORKTREE} once feat is merged`);
    assert.equal(result.stdout.at(-1), 'WAITING https://forge/pr/7');
    assert.deepEqual([steps.ran, kit.files.get(LOCK)], [[], undefined]);
    assert.ok(kit.files.get(join(TEAM_HOME, 'state', 'deploys', 'pending-merges', 'app%2Ffeat.json'))?.includes('"note": "https://forge/pr/7"'));
  });

  it('starts the merge command without the credential variables delivery.passEnv does not name', async () => {
    const MERGE = ['node', 'merge.ts'];
    const { kit, git, steps } = world({ ...TEAM, delivery: { passEnv: ['NPM_TOKEN'], repos: { app: { mainCheckout: MAIN_CHECKOUT, merge: { command: MERGE } } } } });
    const hooks = new FakeHooks(kit.clock).answer(MERGE, { end: 75 });
    const env = { ...IN_WORKTREE.env, GITHUB_TOKEN: 'not-a-real-credential', NPM_TOKEN: 'not-a-real-credential' };
    await kit.run(MERGE_RUN, { ...IN_WORKTREE, env, mergeGit: git, steps, hooks });
    assert.deepEqual(hooks.commands, ['node merge.ts']);
    assert.deepEqual([hooks.ran[0]?.env['GITHUB_TOKEN'], hooks.ran[0]?.env['NPM_TOKEN']], [undefined, 'not-a-real-credential']);
  });

  it('starts the merge command without the variables a pinned terminal host says hold its secret', async () => {
    const MERGE = ['node', 'merge.ts'];
    const { kit, git, steps } = world({ ...TEAM, ...HIDING_HOSTS, delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT, merge: { command: MERGE } } } } });
    const hooks = new FakeHooks(kit.clock).answer(MERGE, { end: 75 });
    const env = { ...IN_WORKTREE.env, TERM_CHANNEL: 'not-a-real-secret', TERM: 'xterm' };
    await kit.run(MERGE_RUN, { ...IN_WORKTREE, env, mergeGit: git, steps, hooks });
    assert.deepEqual(hooks.ran.map((ran) => [ran.env['TERM_CHANNEL'], ran.env['TERM']]), [[undefined, 'xterm']]);
  });

  it('refuses a folder outside git', async () => {
    const { kit, git, steps } = world();
    assert.deepEqual(await kit.run(MERGE_RUN, { cwd: APP, mergeGit: git, steps }), { code: 2, stdout: [`REFUSED ${APP} is not in a git checkout`], stderr: [] });
  });

  it('refuses in the blackout before the reset the status line last reported', async () => {
    const { kit, git, steps } = world({ ...DEPLOYING, budget: { statusSnapshotDir: 'live' }, delivery: { ...DEPLOYING.delivery, schedule: { resetBlackoutHours: 4 } } });
    const snapshot = formatSnapshot({
      ts: '2030-01-08T09:55:00.000Z',
      sessionId: SESSION_ID,
      cwd: APP,
      agentName: null,
      model: null,
      effort: null,
      hostVersion: null,
      rateLimits: { fiveHour: null, sevenDay: { usedPct: 90, resetsAt: Date.parse('2030-01-08T12:00:00Z') } },
      rateLimitsSince: null,
      rateLimitsAfter: null,
      costUsd: null,
      contextUsedPct: null,
      contextInputTokens: null,
    });
    await kit.files.write(join(TEAM_HOME, 'live', `${SESSION_ID}.json`), snapshot);
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.deepEqual(result.stdout, ['REFUSED deploy blackout before the weekly token reset: no deploy from Tue 01-08 08:00 UTC until Tue 01-08 12:00 UTC (reset from the status line)']);
    assert.deepEqual(steps.ran, []);
  });

  it('merges in a blackout window when neither the status line nor budget.reset names the reset', async () => {
    const { kit, git, steps } = world({ ...DEPLOYING, delivery: { ...DEPLOYING.delivery, schedule: { resetBlackoutHours: 24 } } });
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(result.code, 0);
  });

  it('takes the reset from budget.reset when no status line reported one', async () => {
    const { kit, git, steps } = world({ ...DEPLOYING, budget: { reset: { weekday: 'tue', timeUtc: '11:00' } }, delivery: { ...DEPLOYING.delivery, schedule: { resetBlackoutHours: 2 } } });
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.deepEqual(result.stdout, ['REFUSED deploy blackout before the weekly token reset: no deploy from Tue 01-08 09:00 UTC until Tue 01-08 11:00 UTC (reset from the budget.reset config)']);
  });

  it('holds the merge under a pipeline freeze only while the process holding it runs', async () => {
    const held = JSON.stringify([{ id: 'F2', session: 'po', from: '2030-01-08T09:00:00.000Z', to: '2030-01-08T12:00:00.000Z', reason: 'backup', pid: 99, at: '2030-01-08T08:00:00.000Z' }]);
    const running = world();
    running.kit.sessionProcesses.add({ pid: 99, parentPid: 1, name: 'node.exe', commandLine: 'node teamrig pipeline freeze --while' });
    await running.kit.files.write(FREEZES, held);
    const refused = await running.kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: running.git, steps: running.steps });
    assert.equal(refused.code, EXIT.refused, refused.stdout.join('\n'));
    assert.match(refused.stdout.at(-1) ?? '', /^REFUSED the pipeline is frozen while process 99 runs \(at most until 2030-01-08 12:00 UTC\) by po \(backup; F2\)/);
    assert.deepEqual(running.steps.ran, []);
    const ended = world();
    await ended.kit.files.write(FREEZES, held);
    const merged = await ended.kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: ended.git, steps: ended.steps });
    assert.equal(merged.code, EXIT.ok, merged.stdout.join('\n'));
  });

  it('refuses teamrig integrate, its old name, with the new one and exit 64, merging nothing', async () => {
    const { kit, git, steps } = world();
    const result = await kit.run(['integrate', '--session', 'alpha'], { ...IN_WORKTREE, mergeGit: git, steps });
    assert.deepEqual([result.code, result.stdout, result.stderr[0]?.split('\n')[0]], [EXIT.usage, [], 'integrate was renamed: use merge']);
    assert.deepEqual([steps.ran, git.log, kit.files.get(LEDGER)], [[], [], undefined]);
  });
});

describe('teamrig merge with the review gate', () => {
  const GATED = {
    ...TEAM,
    roles: { lead: 'lead', securityReviewer: 'bravo' },
    delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT, reviewGate: true } } },
  };

  it("holds a lockfile change of alpha's task for the security reviewer, then merges it once the reviewer approved", async () => {
    const { kit, git, steps } = world(GATED);
    git.checkouts.set(WORKTREE, { top: WORKTREE, branch: 't1-feat', mainCheckout: MAIN_CHECKOUT, linked: true });
    git.paths = ['package-lock.json'];
    const added = await kit.run(['add', '--title', 'Pin the lockfile', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));

    const held = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(held.code, EXIT.refused, held.stderr.join('\n'));
    assert.match(held.stdout.at(-1) ?? '', /^REFUSED review hold H\w+ keeps t1-feat \(base\.\.rebased\) off the default branch: it changes package-lock\.json\. .*--waits approval:bravo /);
    assert.deepEqual(steps.ran, []);

    kit.clock.advance(MINUTE);
    const asked = await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:bravo', '--note', 'review hold of t1-feat', '--session', 'alpha']);
    assert.equal(asked.code, EXIT.ok, asked.stderr.join('\n'));
    const approved = await kit.run(['approve', 'T1', '--note', 'the pin resolves as audited', '--session', 'bravo']);
    assert.equal(approved.code, EXIT.ok, approved.stderr.join('\n'));
    kit.clock.advance(MINUTE);

    const merged = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(merged.code, EXIT.ok, merged.stdout.join('\n'));
    assert.equal(steps.ran.length, 1);
  });
});

describe('teamrig merge with the decision record gate (T1869)', () => {
  const RECORDED = { ...TEAM, delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT, deploysOnPush: [], decisionRecordGate: true } } } };
  const RECORD = 'docs/decisions/2030-01-08-feature.md';

  it("refuses alpha's task branch while its task folder holds a design note and the branch adds no record, then merges it once one is committed", async () => {
    const { kit, git, steps } = world(RECORDED);
    git.checkouts.set(WORKTREE, { top: WORKTREE, branch: 't1-feat', mainCheckout: MAIN_CHECKOUT, linked: true });
    await kit.files.write(join(TEAM_HOME, 'tasks', 'T1', 'design.md'), '# T1 design\n');

    const held = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(held.code, EXIT.refused, held.stderr.join('\n'));
    assert.match(held.stdout.at(-1) ?? '', /^REFUSED T1 has a design note \(design\.md\) and t1-feat adds or changes no decision record in docs\/decisions\//);
    assert.deepEqual(steps.ran, []);

    git.paths = ['src/app.ts', RECORD];
    git.files.set(`mine:${RECORD}`, '# Feature\n');
    const merged = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps });
    assert.equal(merged.code, EXIT.ok, merged.stdout.join('\n'));
    assert.equal(steps.ran.length, 1);
  });
});

describe('teamrig merge under pushToProtected gated (T858)', () => {
  const GATED = { ...TEAM, pushGuard: { pushToProtected: 'gated' }, delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT, deploysOnPush: [], reviewGate: true } } } };
  const DEPLOYS = join(TEAM_HOME, 'state', 'deploys');
  const COMMITS: readonly CommitStat[] = [{ sha: 'rebased', subject: 'Add the feature', body: '', files: [{ path: 'src/app.ts', added: 4, deleted: 1 }, { path: 'src/app.test.ts', added: 9, deleted: 0 }] }];

  /** alpha's task T1, whose branch t1-feat is checked out in the worktree. */
  async function gatedWorld(): Promise<World> {
    const made = world(GATED);
    made.git.checkouts.set(WORKTREE, { top: WORKTREE, branch: 't1-feat', mainCheckout: MAIN_CHECKOUT, linked: true });
    await made.kit.run(['add', '--title', 'Ship the feature', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    return made;
  }

  it('merges a change that holds every gate with no approval and logs it in merges.jsonl', async () => {
    const { kit, git, steps } = await gatedWorld();
    const pass = { tree: 'tree-rebased', commit: 'rebased', checks: ['unit'], passedAt: '2030-01-08T09:30:00.000Z', node: 'v24.0.0' };
    await kit.files.write(passRecordPath(WORKTREE, `${MAIN_CHECKOUT}/.git`, pass.tree), JSON.stringify(pass));
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps, commitLog: { between: () => ({ kind: 'listed', commits: COMMITS }) } });
    assert.equal(result.code, 0, result.stdout.join('\n'));
    assert.ok(result.stdout.includes('2030-01-08 10:00:04 UTC self-merge gates of t1-feat: every gate holds, so it merges with no approval'), result.stdout.join('\n'));
    const [row, ...more] = (kit.files.get(join(DEPLOYS, 'merges.jsonl')) ?? '').split('\n').filter((line) => line !== '');
    assert.deepEqual(more, []);
    assert.match(row ?? '', /"session":"alpha","repo":"app","branch":"t1-feat","task":"T1","base":"base","head":"rebased","tree":"tree-rebased","files":2,"lines":14,"checks":\["unit"\],"review":"untouched","route":"self"\}$/);
  });

  it('holds a change with no pass record for the lead and pushes nothing', async () => {
    const { kit, git, steps } = await gatedWorld();
    const result = await kit.run(MERGE_RUN, { ...IN_WORKTREE, mergeGit: git, steps, commitLog: { between: () => ({ kind: 'listed', commits: COMMITS }) } });
    assert.equal(result.code, 2);
    assert.match(result.stdout.at(-1) ?? '', /^REFUSED gate hold G\w+ keeps t1-feat \(base\.\.rebased\) off the default branch: pass: .* --waits approval:lead /);
    assert.match(kit.files.get(join(DEPLOYS, 'gate-holds', 'app~t1-feat.json')) ?? '', /"task":\s*"T1",\s*"session":\s*"alpha",\s*"reviewer":\s*"lead"/);
    assert.deepEqual([steps.ran, kit.files.get(join(DEPLOYS, 'merges.jsonl'))], [[], undefined]);
  });
});

describe('teamrig merge --detach (T5419)', () => {
  /** The id `--detach` gives a run started at the harness clock's 10:00:00 UTC by the CLI's pid. */
  const DETACHED_ID = '20300108-100000-4242';
  const DETACHED_DIR = join(TEAM_HOME, 'state', 'deploys', 'detached');
  const DETACHED_LOG = join(DETACHED_DIR, `${DETACHED_ID}.log`);
  const DETACHED_RECORD = join(DETACHED_DIR, `${DETACHED_ID}.run.json`);
  const DETACHED_MERGE = ['merge', '--detached-run', DETACHED_ID, '--session', 'alpha'];
  const ALPHA_INBOX = join(TEAM_HOME, 'state', 'inbox', 'alpha.md');
  const ASKS = join(TEAM_HOME, 'state', 'wake-asks');

  /** The merge `id` parks for the dispatcher, read back as the dispatcher would. */
  function parkedOf(kit: CliHarness, id: string): ParkedStep | undefined {
    const text = kit.files.get(join(parkedDirOf(DETACHED_DIR), `${id}${PARKED_SUFFIX}`));
    return text === undefined ? undefined : parseParked(text);
  }

  /** The texts of the lines in alpha's inbox, without their stamps and senders. */
  async function alphaLines(kit: CliHarness): Promise<string[]> {
    return ((await kit.files.read(ALPHA_INBOX)) ?? '').split('\n').flatMap((line) => {
      const text = /^- .+? alpha: (.*)$/.exec(line)?.[1];
      return text === undefined ? [] : [text];
    });
  }

  /** The texts of the wake asks waiting for alpha, each with its sender. */
  async function alphaWakes(kit: CliHarness): Promise<string[]> {
    return (await new WakeAsks(kit.files, ASKS).read('alpha')).flatMap(({ ask }) => (ask === undefined ? [] : [`${ask.from}: ${ask.text}`]));
  }

  it('parks the merge of the branch checked out here as a merge --detached-run with its switches, starts the dispatcher and prints QUEUED at once', async () => {
    const { kit, git, steps } = world();
    const processes = new FakeProcesses();
    const result = await kit.run([...MERGE_RUN, '--keep-remote', '--detach'], { ...IN_WORKTREE, mergeGit: git, steps, processes });
    assert.deepEqual(result, {
      code: 0,
      stdout: [`QUEUED ${DETACHED_ID}: merge feat runs detached; log ${DETACHED_LOG}; alpha's inbox gets a line when it starts and when it ends`],
      stderr: [],
    });
    const parked = parkedOf(kit, DETACHED_ID);
    assert.deepEqual([parked?.argv, parked?.cwd, parked?.session, parked?.team], [[...DETACHED_MERGE, '--keep-remote'], WORKTREE, 'alpha', 'app']);
    assert.equal(processes.hidden.length, 1, 'one dispatcher runs it');
    assert.deepEqual([steps.ran, git.log, kit.files.get(LOCK), kit.files.get(LEDGER), await alphaLines(kit)], [[], [], undefined, undefined, []], 'the caller waits for nothing and merges nothing');
  });

  it('prints the usage for --detached-run beside --detach, parking nothing', async () => {
    const { kit, git, steps } = world();
    const processes = new FakeProcesses();
    const result = await kit.run([...MERGE_RUN, '--detach', '--detached-run', DETACHED_ID], { ...IN_WORKTREE, mergeGit: git, steps, processes });
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--detached-run is set by --detach: give only --detach/);
    assert.deepEqual([processes.hidden, parkedOf(kit, DETACHED_ID)], [[], undefined]);
  });

  it('prints the usage for --claimed by hand, merging nothing (T7748)', async () => {
    const { kit, git, steps } = world();
    const processes = new FakeProcesses();
    const byHand = await kit.run([...MERGE_RUN, '--claimed'], { ...IN_WORKTREE, mergeGit: git, steps, processes });
    assert.equal(byHand.code, EXIT.usage);
    assert.match(byHand.stderr.join('\n'), /--claimed is set by the dispatcher on a detached run/);
    assert.deepEqual([processes.hidden, git.log], [[], []]);
  });

  it('prints the usage for --arrived-at by hand, merging nothing (T7748)', async () => {
    const { kit, git, steps } = world();
    const processes = new FakeProcesses();
    const byHand = await kit.run([...MERGE_RUN, '--arrived-at', String(Date.parse('2030-01-08T09:55:00.000Z'))], { ...IN_WORKTREE, mergeGit: git, steps, processes });
    assert.equal(byHand.code, EXIT.usage);
    assert.match(byHand.stderr.join('\n'), /--arrived-at is set by teamrig on a detached run/);
    assert.deepEqual([processes.hidden, git.log, steps.ran], [[], [], []]);
  });

  it("waits in the host lock's line at the first arrival a detached run of an adopted merge carries, then merges (T7748)", async () => {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const firstArrival = String(Date.parse('2030-01-08T09:55:00.000Z'));
    const seen: string[] = [];
    const recorded: unknown[] = [];
    const look = async (ms: number): Promise<void> => {
      seen.push(...(await kit.files.list(`${LOCK}.queue`)));
      recorded.push(parseRunRecord(kit.files.get(DETACHED_RECORD) ?? '')?.startedAt);
      await kit.clock.sleep(ms);
      await kit.files.remove(LOCK);
    };
    steps.whileRunning(async (request) => git.pushed('main', git.heads.get(request.cwd) ?? ''));
    const result = await kit.run([...DETACHED_MERGE, '--arrived-at', firstArrival], { ...IN_WORKTREE, mergeGit: git, steps, sleep: look, sessionProcesses: otherRuns() });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual([...new Set(seen.map((name) => name.split('-')[0]))], [firstArrival.padStart(15, '0')], 'one ticket, named by the first arrival');
    assert.equal(recorded[0], '2030-01-08T09:55:00.000Z', 'its run record keeps that arrival for the next adopter (T7971)');
  });

  /** Runs `argv` behind another step's lock and returns the run its ticket named at each poll, and the run of each ledger record. */
  async function runsNamedBy(argv: readonly string[]): Promise<{ readonly tickets: unknown[]; readonly records: unknown[] }> {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const requests: unknown[] = [];
    const look = async (ms: number): Promise<void> => {
      requests.push(...(await lineRequests(kit.files, LOCK)));
      await kit.clock.sleep(ms);
      await kit.files.remove(LOCK);
    };
    const result = await kit.run([...argv], { ...IN_WORKTREE, mergeGit: git, steps, sleep: look, sessionProcesses: otherRuns() });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    const runOf = (value: unknown): unknown => (isRecord(value) ? value['run'] : undefined);
    const records = ledgerOf(kit).filter((record) => isRecord(record) && record['type'] === 'heavy');
    assert.ok(requests.length > 0 && records.length > 0, 'it waited in line and recorded its step');
    return { tickets: [...new Set(requests.map(runOf))], records: [...new Set(records.map(runOf))] };
  }

  it('names its detached run on its ticket and its ledger records, and none for a merge run in a tab (T7764)', async () => {
    assert.deepEqual(await runsNamedBy(DETACHED_MERGE), { tickets: [DETACHED_ID], records: [DETACHED_ID] });
    assert.deepEqual(await runsNamedBy(MERGE_RUN), { tickets: [undefined], records: [undefined] });
  });

  it('merges nothing and wakes no one when its session withdrew it from the line, its end line posted (T7861)', async () => {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const withdraw = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      await kit.run(['withdraw', '--all'], { env: { TEAMRIG_SESSION: 'alpha' }, sessionProcesses: bothRun() });
    };
    const result = await kit.run(DETACHED_MERGE, { ...IN_WORKTREE, mergeGit: git, steps, sleep: withdraw, sessionProcesses: bothRun() });
    const last = "REFUSED withdrawn from the host lock's line (teamrig withdraw)";
    assert.deepEqual([result.code, result.stdout.at(-1), steps.ran], [EXIT.refused, last, []]);
    assert.deepEqual([await alphaLines(kit), await alphaWakes(kit)], [[`merge ${DETACHED_ID} ended: merge feat: ${last}; log ${DETACHED_LOG}`], []]);
  });

  it('is dropped while it waits by the withdraw its log names, though its purpose names no branch (T7088)', async () => {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const withdrew: string[] = [];
    const sleep = async (ms: number): Promise<void> => {
      await kit.clock.sleep(ms);
      if (withdrew.length === 0) {
        withdrew.push(...(await kit.run(['withdraw', '--session', 'alpha', '--what', DETACHED_ID], { sessionProcesses: bothRun() })).stdout);
      }
    };
    const result = await kit.run(DETACHED_MERGE, { ...IN_WORKTREE, mergeGit: git, steps, sleep, sessionProcesses: bothRun() });
    assert.ok(result.stdout.some((line) => line.endsWith(`teamrig withdraw --session alpha --what ${DETACHED_ID}`)), result.stdout.join('\n'));
    assert.match(withdrew.join('\n'), /^WITHDRAWN merge app, waiting since .*: it stops at its next look$/);
    assert.deepEqual([result.code, steps.ran, kit.files.get(LOCK)], [EXIT.refused, [], heldBy()]);
  });

  it('prints the usage for --detach in a folder with no branch checked out, parking nothing', async () => {
    const { kit, git, steps } = world();
    git.checkouts.set(WORKTREE, { top: WORKTREE, branch: undefined, mainCheckout: MAIN_CHECKOUT, linked: true });
    const processes = new FakeProcesses();
    const result = await kit.run([...MERGE_RUN, '--detach'], { ...IN_WORKTREE, mergeGit: git, steps, processes });
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--detach merges the branch checked out here, and this folder has none/);
    assert.deepEqual([processes.hidden, parkedOf(kit, DETACHED_ID)], [[], undefined]);
  });

  it('refuses --detach under a live queued step as a plain merge is refused, parking nothing', async () => {
    const { kit, git, steps } = world();
    await kit.files.write(LOCK, heldBy());
    const processes = new FakeProcesses();
    const env = { ...IN_WORKTREE.env, TEAMRIG_HOST_LOCK: 'other' };
    const result = await kit.run([...MERGE_RUN, '--detach'], { ...IN_WORKTREE, env, mergeGit: git, steps, processes, sessionProcesses: otherRuns() });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.at(-1) ?? '', /^REFUSED teamrig merge takes the whole host lock itself/);
    assert.deepEqual([processes.hidden, parkedOf(kit, DETACHED_ID)], [[], undefined]);
  });

  it('runs the parked merge with no shell to watch, keeping its record, telling its session when it gets its turn and, waking it, how it ended', async () => {
    const { kit, git, steps } = world();
    assert.equal((await kit.run([...MERGE_RUN, '--detach'], { ...IN_WORKTREE, mergeGit: git, steps, processes: new FakeProcesses() })).code, 0);
    const parked = parkedOf(kit, DETACHED_ID);
    const seen: unknown[] = [];
    steps.whileRunning(async (request) => {
      seen.push(JSON.parse(kit.files.get(DETACHED_RECORD) ?? 'null'));
      git.pushed('main', git.heads.get(request.cwd) ?? '');
    });
    const result = await kit.run(parked?.argv ?? [], { cwd: parked?.cwd ?? '', env: IN_WORKTREE.env, mergeGit: git, steps });
    const done = 'DONE pushed rebased to main; cloud-api deploy on push';
    assert.deepEqual([result.code, result.stdout.at(-1)], [EXIT.ok, done], result.stdout.join('\n'));
    assert.deepEqual(seen, [{ v: 3, command: 'merge', id: DETACHED_ID, team: 'app', session: 'alpha', what: 'merge feat', log: DETACHED_LOG, pid: 4242, startedAt: '2030-01-08T10:00:00.000Z', runningAt: '2030-01-08T10:00:04.000Z' }]);
    const ended = `merge ${DETACHED_ID} ended: merge feat: ${done}; log ${DETACHED_LOG}`;
    assert.deepEqual(await alphaLines(kit), [`merge ${DETACHED_ID} started: merge feat; log ${DETACHED_LOG}`, ended]);
    assert.deepEqual(await alphaWakes(kit), [`alpha: ${ended}`], 'only the end wakes it');
    assert.equal(kit.files.get(DETACHED_RECORD), undefined, 'its record ends with it');
  });

  it('tells its session, waking it, when the merge is refused after its wait, with no start line', async () => {
    const { kit, git, steps } = world({ ...DEPLOYING, delivery: { ...DEPLOYING.delivery, queue: { waitMinutes: 1 }, wait: { pollSeconds: 30 } } });
    await kit.files.write(...waiterAhead(LOCK));
    const result = await kit.run(DETACHED_MERGE, { ...IN_WORKTREE, mergeGit: git, steps, sessionProcesses: otherRuns() });
    const last = result.stdout.at(-1) ?? '';
    assert.equal(result.code, EXIT.refused, result.stdout.join('\n'));
    assert.match(last, /^REFUSED /);
    const ended = `merge ${DETACHED_ID} ended: merge feat: ${last}; log ${DETACHED_LOG}`;
    assert.deepEqual([await alphaLines(kit), await alphaWakes(kit), steps.ran], [[ended], [`alpha: ${ended}`], []]);
    assert.equal(kit.files.get(DETACHED_RECORD), undefined, 'a refused run ends its record too');
  });
});
