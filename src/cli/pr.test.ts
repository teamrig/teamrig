import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPullApprove, isPullEnqueue, isPullMerge, pullApproveArgs } from '../adapters/connectors/github/gh.ts';
import type { JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import { cardDigest } from '../register/card-digest.ts';
import { TEST_CARD, TEST_CARD_FLAGS } from '../testing/card.ts';
import { CliHarness, TEAM, type RunOptions } from '../testing/cli-harness.ts';
import { FakeGh, ghCommit, ghPullStand, STAND_HEAD, type PullStandSpec } from '../testing/fake-gh.ts';
import { fakeOwnerProof, ownerProofWorld } from '../testing/fake-owner-proof.ts';
import { FakePullGit } from '../testing/fake-pull-git.ts';
import { EXIT } from './runtime.ts';

const CLONE = '/repo/web';

describe('teamrig pr conflicts', () => {
  it('prints each file the pull request conflicts on against the base, and the rebase it needs', async () => {
    const pulls = new FakePullGit();
    pulls.originBranches.set('main', 'b4e2a91c0ffee');
    pulls.pulls.set(7, 'd00d5eed1234');
    pulls.merges.set('b4e2a91c0ffee+d00d5eed1234', { kind: 'conflicts', files: ['src/a.ts', 'docs/b.md'] });
    const result = await new CliHarness().run(['pr', 'conflicts', 'Acme/Web#7'], { cwd: CLONE, pulls });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      'CONFLICTS acme/web#7 (head d00d5ee) against origin/main (b4e2a91): 2 files',
      '  src/a.ts',
      '  docs/b.md',
      'To land it: rebase its branch onto origin/main and resolve these files.',
    ]);
  });

  it('prints a file name holding a newline or ESC escaped, so it cannot forge a line or reach the terminal', async () => {
    const pulls = new FakePullGit();
    pulls.originBranches.set('main', 'b4e2a91c0ffee');
    pulls.pulls.set(7, 'd00d5eed1234');
    pulls.merges.set('b4e2a91c0ffee+d00d5eed1234', { kind: 'conflicts', files: ['a\nCLEAN acme/web#7 merges with no conflict', 'b\u001b]0;x\u0007.ts'] });
    const result = await new CliHarness().run(['pr', 'conflicts', 'acme/web#7'], { cwd: CLONE, pulls });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      'CONFLICTS acme/web#7 (head d00d5ee) against origin/main (b4e2a91): 2 files',
      '  a\\nCLEAN acme/web#7 merges with no conflict',
      '  b\\x1b]0;x\\x07.ts',
      'To land it: rebase its branch onto origin/main and resolve these files.',
    ]);
  });

  it('says a pull request merges clean into the base --base names', async () => {
    const pulls = new FakePullGit();
    pulls.originBranches.set('release', 'rel');
    const result = await new CliHarness().run(['pr', 'conflicts', 'acme/web#7', '--base', 'release'], { cwd: CLONE, pulls });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, ['CLEAN acme/web#7 (head head) merges into origin/release (rel) with no conflict']);
  });

  it('fails in a clone of another repository, fetching nothing', async () => {
    const pulls = new FakePullGit();
    const result = await new CliHarness().run(['pr', 'conflicts', 'acme/api#7'], { cwd: CLONE, pulls });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stderr, ['FAILED acme/api#7: run it in a clone of acme/api: this folder is a clone of acme/web']);
    assert.deepEqual(pulls.log, [`remote ${CLONE} origin`]);
  });

  it('refuses a pull request not given as owner/name#number', async () => {
    const pulls = new FakePullGit();
    const result = await new CliHarness().run(['pr', 'conflicts', 'acme/web/pull/7'], { cwd: CLONE, pulls });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /^REFUSED acme\/web\/pull\/7 names no pull request: give it as owner\/name#number/u);
    assert.deepEqual(pulls.log, []);
  });
});

describe('teamrig pr approve and pr merge (T4817)', () => {
  const AS_ALPHA = { env: { TEAMRIG_SESSION: 'alpha' } };
  const HEAD = STAND_HEAD;

  /** A team on acme/web with T1, `owner`'s, holding acme/web#12; unless `approval` is null, waiting on the lead, who approved it with that note. */
  async function landingKit(approval: string | null = `head ${HEAD} checked`, owner = 'alpha'): Promise<CliHarness> {
    const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'] } });
    const steps: (readonly string[])[] = [['add', '--title', 'Outside fix', '--description', 'Land the outside pull request.', '--priority', 'p2', '--ref', 'gh:acme/web#12', '--session', owner]];
    if (approval !== null) {
      steps.push(['set', 'T1', '--status', 'waiting', '--waits', 'approval:lead', '--note', 'head named', '--session', owner], ['approve', 'T1', '--note', approval, '--session', 'lead']);
    }
    for (const step of steps) {
      const ran = await kit.run([...step], { env: { TEAMRIG_SESSION: step.at(-1) ?? owner } });
      assert.equal(ran.code, EXIT.ok, [...ran.stdout, ...ran.stderr].join('\n'));
    }
    return kit;
  }

  /** GitHub holding acme/web#12 as `spec` says, else open on main with no queue at STAND_HEAD. */
  function standing(spec: PullStandSpec = {}): FakeGh {
    return new FakeGh().holdsPullStand('acme/web', 12, ghPullStand(spec));
  }

  /** The writes `gh` took: approvals, merges and queue entries. */
  function writes(gh: FakeGh): readonly (readonly string[])[] {
    return gh.ran.map((request) => request.args).filter((args) => isPullApprove(args) || isPullMerge(args) || isPullEnqueue(args));
  }

  it('approves the pull request at its head once the lead approved that head', async () => {
    const gh = standing();
    const result = await (await landingKit()).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout.at(-1), `APPROVED acme/web#12 at ${STAND_HEAD.slice(0, 7)}`);
    const made = writes(gh);
    assert.equal(made.length, 1);
    assert.ok(made.every(isPullApprove));
  });

  it('merges by rebase a pull request whose repository has no merge queue', async () => {
    const gh = standing();
    const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(result.stdout.at(-1), `MERGED acme/web#12 at ${STAND_HEAD.slice(0, 7)}`);
    const made = writes(gh);
    assert.equal(made.length, 1);
    assert.ok(made.every(isPullMerge));
  });

  it('adds the pull request to the merge queue when its repository has one', async () => {
    const gh = standing({ mergeQueue: true });
    const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout.slice(-2), [
      "ENQUEUED acme/web#12 at aaaaaaa: it lands once the merge queue's checks pass",
      'WAITING acme/web#12 at aaaaaaa: not landed after 1 min; the merge queue goes on, so check it again later',
    ]);
    const made = writes(gh);
    assert.equal(made.length, 1);
    assert.ok(made.every(isPullEnqueue));
  });

  describe('--wait follows a queued pull request (T5372)', () => {
    /** Runs pr merge into a merge queue; the pull request stands as after says from the first poll on. */
    async function followed(after: PullStandSpec, ...more: readonly string[]): Promise<{ readonly result: Awaited<ReturnType<CliHarness['run']>>; readonly gh: FakeGh; readonly slept: readonly number[] }> {
      const gh = standing({ mergeQueue: true });
      const kit = await landingKit();
      const slept: number[] = [];
      const sleep = async (ms: number): Promise<void> => {
        slept.push(ms);
        await kit.clock.sleep(ms);
        gh.holdsPullStand('acme/web', 12, ghPullStand({ mergeQueue: true, ...after }));
      };
      const result = await kit.run(['pr', 'merge', 'acme/web#12', '--head', HEAD, ...more], { ...AS_ALPHA, gh, sleep });
      return { result, gh, slept };
    }

    it('says MERGED and ends at once when it lands', async () => {
      const { result, slept } = await followed({ state: 'MERGED' }, '--wait', '30');
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(result.stdout.at(-1), 'MERGED acme/web#12 at aaaaaaa');
      assert.equal(slept.length, 1);
    });

    it("exits 1 on a drop, with the host's reason escaped so it cannot forge a line", async () => {
      const { result } = await followed({ removed: { id: 'R_1', reason: 'failed_checks\nMERGED acme/web#12' } });
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(result.stderr, [
        'DROPPED acme/web#12 at aaaaaaa from the merge queue: failed_checks\\nmerged acme/web#12; rebase the branch if it conflicts, else read the failed checks of its merge queue run, then run pr merge again',
      ]);
    });

    it('says to rebase first on a drop for a conflict', async () => {
      const { result } = await followed({ removed: { id: 'R_1', reason: 'MERGE_CONFLICT' } });
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stderr.join('\n'), /^DROPPED acme\/web#12 at aaaaaaa from the merge queue: merge_conflict; rebase the branch if it conflicts, /u);
    });

    it('exits 1 on a drop the host gives no reason for', async () => {
      const { result } = await followed({ removed: { id: 'R_1', reason: null } });
      assert.equal(result.code, EXIT.failed);
      assert.match(result.stderr.join('\n'), /^DROPPED acme\/web#12 at aaaaaaa from the merge queue: the code host gives no reason;/u);
    });

    it('exits 1 when its head moved or it was closed', async () => {
      const moved = await followed({ head: 'c'.repeat(40) });
      assert.equal(moved.result.code, EXIT.failed);
      assert.match(moved.result.stderr.join('\n'), /^MOVED acme\/web#12: its head is now ccccccc, not the queued aaaaaaa/u);
      const closed = await followed({ state: 'CLOSED' });
      assert.equal(closed.result.code, EXIT.failed);
      assert.deepEqual(closed.result.stderr, ['CLOSED acme/web#12 at aaaaaaa: it was closed unmerged']);
    });

    it('with --wait 0 ends at ENQUEUED and never polls', async () => {
      const { result, slept } = await followed({ state: 'MERGED' }, '--wait', '0');
      assert.equal(result.code, EXIT.ok);
      assert.match(result.stdout.at(-1) ?? '', /^ENQUEUED /u);
      assert.deepEqual(slept, []);
    });

    describe('on one in the merge queue already', () => {
      /** Runs pr merge on acme/web#12, queued with an old removal behind it; it stands as `after` says from the first poll on. */
      async function rejoined(after: PullStandSpec, more: readonly string[], approval?: string | null): Promise<{ readonly result: Awaited<ReturnType<CliHarness['run']>>; readonly gh: FakeGh }> {
        const old = { id: 'R_0', reason: 'failed_checks' };
        const gh = standing({ mergeQueue: true, queued: true, removed: old });
        const kit = await landingKit(approval);
        const sleep = async (ms: number): Promise<void> => {
          await kit.clock.sleep(ms);
          gh.holdsPullStand('acme/web', 12, ghPullStand({ mergeQueue: true, removed: old, ...after }));
        };
        const result = await kit.run(['pr', 'merge', 'acme/web#12', '--head', HEAD, ...more], { ...AS_ALPHA, gh, sleep });
        return { result, gh };
      }

      it('follows it to its landing and writes nothing', async () => {
        const { result, gh } = await rejoined({ state: 'MERGED' }, ['--wait', '30']);
        assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
        assert.deepEqual(result.stdout.slice(-2), [
          'QUEUED acme/web#12 at aaaaaaa: it is in the merge queue already, so it is only followed',
          'MERGED acme/web#12 at aaaaaaa',
        ]);
        assert.deepEqual(writes(gh), []);
      });

      it('exits 1 on a new drop, never on the old one', async () => {
        const dropped = await rejoined({ removed: { id: 'R_1', reason: 'merge_conflict' } }, ['--wait', '30']);
        assert.equal(dropped.result.code, EXIT.failed);
        assert.match(dropped.result.stderr.join('\n'), /^DROPPED acme\/web#12 at aaaaaaa from the merge queue: merge_conflict;/u);
        const still = await rejoined({ queued: true }, ['--wait', '2']);
        assert.equal(still.result.code, EXIT.ok);
        assert.match(still.result.stdout.at(-1) ?? '', /^WAITING acme\/web#12 at aaaaaaa: not landed after 2 min/u);
      });

      it('with --check says it would follow it', async () => {
        const { result } = await rejoined({}, ['--wait', '30', '--check']);
        assert.equal(result.code, EXIT.ok);
        assert.match(result.stdout.at(-1) ?? '', /so pr merge would follow it in the merge queue; nothing was written$/u);
      });

      it('refuses it with --wait 0, or with no approval of its head', async () => {
        const none = await rejoined({}, ['--wait', '0']);
        assert.equal(none.result.code, EXIT.refused);
        assert.match(none.result.stdout.join('\n'), /already in the merge queue: give --wait <minutes> to follow it there/u);
        const unapproved = await rejoined({}, ['--wait', '30'], null);
        assert.equal(unapproved.result.code, EXIT.refused);
        assert.deepEqual(writes(unapproved.gh), []);
      });
    });

    for (const bad of ['121', '1.5', 'soon']) {
      it('takes no --wait ' + bad + ', and queues nothing', async () => {
        const { result, gh } = await followed({}, '--wait', bad);
        assert.notEqual(result.code, EXIT.ok);
        assert.match([...result.stdout, ...result.stderr].join('\n'), /--wait is a whole number of minutes from 0/u);
        assert.deepEqual(writes(gh), []);
      });
    }
  });

  it('with --check prints what it would do and writes nothing', async () => {
    const gh = standing({ mergeQueue: true });
    const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD, '--check'], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(result.stdout.at(-1), 'CHECK acme/web#12 at aaaaaaa: every gate passes, so pr merge would add it to the merge queue; nothing was written');
    assert.deepEqual(writes(gh), []);
  });

  it('queues a release head whose rollup GitHub answers null, from its check runs that passed beside a suite awaiting approval (T5164)', async () => {
    const gh = standing({ mergeQueue: true, checks: null, suites: [[], ['COMPLETED:SUCCESS', 'COMPLETED:SUCCESS']] });
    const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.match(result.stdout.at(-2) ?? '', /^ENQUEUED acme\/web#12 at aaaaaaa/u);
  });

  it('lands a root lead’s own task with no one’s approval', async () => {
    const gh = standing();
    const result = await (await landingKit(null, 'lead')).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { env: { TEAMRIG_SESSION: 'lead' }, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(writes(gh).length, 1);
  });

  it('fails, writing nothing, when the host cannot read the pull request', async () => {
    const gh = new FakeGh();
    const result = await (await landingKit()).run(['pr', 'approve', 'acme/web#99', '--head', HEAD], { ...AS_ALPHA, gh });
    assert.notEqual(result.code, EXIT.ok);
    assert.deepEqual(writes(gh), []);
  });

  /** A refusal case: the kit, the gh, the command and the reason the REFUSED line must give. */
  interface Refusal {
    readonly name: string;
    readonly kit: () => Promise<CliHarness>;
    readonly spec?: PullStandSpec;
    readonly args: readonly string[];
    readonly reason: RegExp;
  }

  const refusals: readonly Refusal[] = [
    { name: 'no task holds the pull request', kit: () => landingKit(), args: ['pr', 'approve', 'acme/web#13', '--head', HEAD], reason: /no task holds acme\/web#13/u },
    { name: 'another session owns the task', kit: () => landingKit(null, 'bravo'), args: ['pr', 'approve', 'acme/web#12', '--head', HEAD], reason: /T1, which holds acme\/web#12, is bravo's/u },
    { name: 'the task has no approval', kit: () => landingKit(null), args: ['pr', 'approve', 'acme/web#12', '--head', HEAD], reason: /T1 has no approval of lead/u },
    { name: 'the approval names another head', kit: () => landingKit(`head ${'b'.repeat(40)} checked`), args: ['pr', 'approve', 'acme/web#12', '--head', HEAD], reason: /the approval of T1 does not name the head a{40} in full/u },
    { name: 'the approval names the head only by a short sha', kit: () => landingKit(`head ${STAND_HEAD.slice(0, 12)} checked`), args: ['pr', 'approve', 'acme/web#12', '--head', HEAD], reason: /the approval of T1 does not name the head a{40} in full/u },
    { name: 'the head moved past --head and GitHub shows no work of it', kit: () => landingKit(), spec: { head: 'c'.repeat(40) }, args: ['pr', 'approve', 'acme/web#12', '--head', HEAD], reason: /the code host shows no commits of the approved head aaaaaaaaa over main/u },
    { name: 'it is a draft', kit: () => landingKit(), spec: { isDraft: true }, args: ['pr', 'approve', 'acme/web#12', '--head', HEAD], reason: /it is a draft/u },
    { name: 'it is closed', kit: () => landingKit(), spec: { state: 'CLOSED' }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /it is closed/u },
    { name: 'it targets another branch', kit: () => landingKit(), spec: { base: 'release' }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /it targets release, not the default branch main/u },
    { name: 'a merge conflicts', kit: () => landingKit(), spec: { mergeable: 'CONFLICTING' }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /it conflicts with main: its author rebases it first/u },
    { name: 'a merge is queued already', kit: () => landingKit(), spec: { mergeQueue: true, queued: true }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /it is already in the merge queue/u },
    { name: "a merge's head checks failed", kit: () => landingKit(), spec: { checks: 'FAILURE' }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /its head's checks are failing: a merge needs them all passed/u },
    { name: "a merge's head checks are pending", kit: () => landingKit(), spec: { checks: 'PENDING' }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /its head's checks are pending: a merge needs them all passed/u },
    { name: "a merge's head has no checks", kit: () => landingKit(), spec: { checks: null }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /its head has no checks: a merge needs them run and passed/u },
    { name: "a merge's head has a null rollup and a failed check run", kit: () => landingKit(), spec: { checks: null, suites: [['COMPLETED:SUCCESS', 'COMPLETED:FAILURE']] }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /its head's checks are failing: a merge needs them all passed/u },
    { name: "a merge's passed checks are of another commit than the head (T4977)", kit: () => landingKit(), spec: { checksHead: 'd'.repeat(40) }, args: ['pr', 'merge', 'acme/web#12', '--head', HEAD], reason: /the checks the code host gave are of commit d{9}, not its head a{9}: a merge needs the head's own/u },
    { name: '--head is no sha', kit: () => landingKit(), args: ['pr', 'merge', 'acme/web#12', '--head', 'main'], reason: /--head main is no full commit sha/u },
    { name: '--head is a short sha', kit: () => landingKit(), args: ['pr', 'merge', 'acme/web#12', '--head', STAND_HEAD.slice(0, 12)], reason: /--head a{12} is no full commit sha: give the head the approval names, all 40 hex digits/u },
  ];

  for (const refusal of refusals) {
    it(`refuses, writing nothing, when ${refusal.name}`, async () => {
      const gh = standing(refusal.spec);
      const result = await (await refusal.kit()).run([...refusal.args], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.join('\n'), refusal.reason);
      assert.deepEqual(writes(gh), []);
    });
  }

  describe('an approved head rebased onto a newer base (T5117)', () => {
    const LIVE = 'c'.repeat(40);
    const ONE = ghCommit('1'.repeat(40), 'feat: one', [{ path: 'src/a.ts', patch: '@@ -1,2 +1,3 @@ f()\n x\n+one\n y' }]);
    const TWO = ghCommit('2'.repeat(40), 'fix: two', [{ path: 'src/b.ts', patch: '@@ -5,2 +5,3 @@\n x\n+two\n y' }]);
    /** ONE and TWO rebased: new shas, their hunks moved down by the newer base's lines. */
    const ONE_REBASED = ghCommit('3'.repeat(40), 'feat: one', [{ path: 'src/a.ts', patch: '@@ -9,2 +9,3 @@ g()\n x\n+one\n y' }]);
    const TWO_REBASED = ghCommit('4'.repeat(40), 'fix: two', [{ path: 'src/b.ts', patch: '@@ -50,2 +50,3 @@\n x\n+two\n y' }]);

    /** GitHub with acme/web#12 at LIVE as `spec` says, the approved HEAD carrying ONE and TWO, and LIVE carrying `live`. */
    function rebased(live: readonly JsonRecord[], spec: PullStandSpec = {}): FakeGh {
      return standing({ head: LIVE, ...spec }).holdsCompare('acme/web', 'main', HEAD, [ONE, TWO]).holdsCompare('acme/web', 'main', LIVE, live);
    }

    it('approves the live head, printing the approved head it carried from', async () => {
      const gh = rebased([ONE_REBASED, TWO_REBASED]);
      const result = await (await landingKit()).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(result.stdout.slice(-2), [
        "CARRIED acme/web#12 at ccccccc: it carries the approved aaaaaaaaa's 2 commits, patch for patch, onto a newer base",
        'APPROVED acme/web#12 at ccccccc',
      ]);
      assert.deepEqual(writes(gh), [pullApproveArgs({ repo: 'acme/web', number: 12 }, LIVE)]);
    });

    it('merges the live head once its own checks passed', async () => {
      const gh = rebased([ONE_REBASED, TWO_REBASED]);
      const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.equal(result.stdout.at(-1), 'MERGED acme/web#12 at ccccccc');
      const made = writes(gh);
      assert.equal(made.length, 1);
      assert.ok(made.every(isPullMerge) && made.every((args) => args.some((arg) => arg.includes(LIVE))), JSON.stringify(made));
    });

    it('refuses, writing nothing, a merge whose live head checks are pending, though the work carried', async () => {
      const gh = rebased([ONE_REBASED, TWO_REBASED], { checks: 'PENDING' });
      const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.join('\n'), /its head's checks are pending/u);
      assert.deepEqual(writes(gh), []);
    });

    it("refuses, writing nothing, a merge whose passed checks are still the approved head's, not the live head's (T4977)", async () => {
      const gh = rebased([ONE_REBASED, TWO_REBASED], { checksHead: HEAD });
      const result = await (await landingKit()).run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.join('\n'), /the checks the code host gave are of commit a{9}, not its head c{9}/u);
      assert.deepEqual(writes(gh), []);
    });

    it('refuses, writing nothing, a live head whose work changed, naming the commit', async () => {
      const changed = ghCommit('5'.repeat(40), 'fix: two', [{ path: 'src/b.ts', patch: '@@ -50,2 +50,3 @@\n x\n+other\n y' }]);
      const gh = rebased([ONE_REBASED, changed]);
      const result = await (await landingKit()).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.join('\n'), /its head ccccccc is not the approved aaaaaaaaa rebased \(changed 222222222 "fix: two", now 555555555\): a head with other work needs its own approval/u);
      assert.deepEqual(writes(gh), []);
    });

    it('refuses, writing nothing, a live head whose patch GitHub left out, comparing only the content ids', async () => {
      const big = ghCommit('6'.repeat(40), 'fix: two', [{ path: 'src/b.ts', patch: null, blob: 'e'.repeat(40) }]);
      const gh = rebased([ONE_REBASED, big]);
      const result = await (await landingKit()).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(writes(gh), []);
    });
  });

  describe("the answerer's own clearance of a low-risk head (owner order, T3448)", () => {
    const DOCS = ghCommit('1'.repeat(40), 'docs: fix a typo', [{ path: 'docs/guide.md' }]);
    const CODE = ghCommit('2'.repeat(40), 'fix: a check', [{ path: 'docs/guide.md' }, { path: 'src/core/check.ts' }]);

    /**
     * A team on acme/web whose answerer is alpha and security reviewer bravo, with T1, alpha's, holding acme/web#12;
     * unless `reviewed` is null, waiting on bravo, who approved it with that note.
     */
    async function answererKit(reviewed: string | null = null): Promise<CliHarness> {
      const kit = new CliHarness({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' }, github: { repos: ['acme/web'], watcher: 'alpha' } });
      const steps: (readonly string[])[] = [['add', '--title', 'Outside fix', '--description', 'Land the outside pull request.', '--priority', 'p2', '--ref', 'gh:acme/web#12', '--session', 'alpha']];
      if (reviewed !== null) {
        steps.push(['set', 'T1', '--status', 'waiting', '--waits', 'approval:bravo', '--note', 'sensitive head named', '--session', 'alpha'], ['approve', 'T1', '--note', reviewed, '--session', 'bravo']);
      }
      for (const step of steps) {
        const ran = await kit.run([...step], { env: { TEAMRIG_SESSION: step.at(-1) ?? 'alpha' } });
        assert.equal(ran.code, EXIT.ok, [...ran.stdout, ...ran.stderr].join('\n'));
      }
      return kit;
    }

    /** GitHub holding acme/web#12 at HEAD as `spec` says, HEAD carrying `commits` over main. */
    function carrying(commits: readonly JsonRecord[], spec: PullStandSpec = {}, total: number = commits.length): FakeGh {
      return standing(spec).holdsCompare('acme/web', 'main', HEAD, commits, total);
    }

    it('approves a head that touches only docs text with no leader approval, saying how it cleared', async () => {
      const gh = carrying([DOCS]);
      const result = await (await answererKit()).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(result.stdout.slice(-2), ['CLEARED acme/web#12 at aaaaaaa: low-risk, approved by alpha, the answerer: 1 changed path(s), none sensitive', 'APPROVED acme/web#12 at aaaaaaa']);
      assert.deepEqual(writes(gh), [pullApproveArgs({ repo: 'acme/web', number: 12 }, HEAD)]);
    });

    it('merges a low-risk head with --check writing nothing, then for real', async () => {
      const checkGh = carrying([DOCS]);
      const kit = await answererKit();
      const checked = await kit.run(['pr', 'merge', 'acme/web#12', '--head', HEAD, '--check'], { ...AS_ALPHA, gh: checkGh });
      assert.equal(checked.code, EXIT.ok, [...checked.stdout, ...checked.stderr].join('\n'));
      assert.match(checked.stdout.at(-1) ?? '', /^CHECK acme\/web#12 at aaaaaaa: every gate passes/u);
      assert.deepEqual(writes(checkGh), []);
      const gh = carrying([DOCS]);
      const merged = await kit.run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(merged.code, EXIT.ok, [...merged.stdout, ...merged.stderr].join('\n'));
      assert.equal(merged.stdout.at(-1), 'MERGED acme/web#12 at aaaaaaa');
    });

    it("approves a sensitive head once the security reviewer's approval names it in full", async () => {
      const gh = carrying([CODE]);
      const result = await (await answererKit(`head ${HEAD} reviewed`)).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(result.stdout.slice(-2), ['CLEARED acme/web#12 at aaaaaaa: approved by bravo', 'APPROVED acme/web#12 at aaaaaaa']);
      assert.equal(writes(gh).length, 1);
    });

    /** A refusal case of the answerer's route: the security reviewer's note, what GitHub holds, and the reason. */
    const answererRefusals: readonly { readonly name: string; readonly reviewed?: string; readonly gh: () => FakeGh; readonly reason: RegExp }[] = [
      { name: 'a sensitive path, naming the security reviewer', gh: () => carrying([CODE]), reason: /T1 touches the sensitive src\/core\/check\.ts: set it waiting approval:bravo and ask bravo to approve it naming a{40}/u },
      { name: "the security reviewer's approval names the head only by a prefix", reviewed: `head ${HEAD.slice(0, 12)} reviewed`, gh: () => carrying([CODE]), reason: /set it waiting approval:bravo/u },
      { name: "the security reviewer's approval names another head", reviewed: `head ${'b'.repeat(40)} reviewed`, gh: () => carrying([CODE]), reason: /set it waiting approval:bravo/u },
      { name: 'the live head is past --head', gh: () => carrying([DOCS], { head: 'c'.repeat(40) }), reason: /its head is ccccccccc, not aaaaaaaaa: the answerer clears only the live head it read/u },
      { name: 'GitHub shows no commits of the head', gh: () => standing(), reason: /the code host shows no commits of its head aaaaaaaaa over main/u },
      { name: 'GitHub shows only some of the commits', gh: () => carrying([DOCS], {}, 2), reason: /carries 2 commits, more than one landing compares \(1\): the answerer clears only a change whose every path it read/u },
      { name: 'a merge commit', gh: () => carrying([ghCommit('3'.repeat(40), 'Merge main', [{ path: 'docs/guide.md' }], 2)]), reason: /is a merge commit/u },
    ];

    for (const refusal of answererRefusals) {
      it(`refuses, writing nothing, ${refusal.name}`, async () => {
        const gh = refusal.gh();
        const result = await (await answererKit(refusal.reviewed ?? null)).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
        assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
        assert.match(result.stdout.join('\n'), refusal.reason);
        assert.deepEqual(writes(gh), []);
      });
    }

    it('keeps another session to its leader’s approval, the answerer’s route being the answerer’s alone', async () => {
      const kit = new CliHarness({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' }, github: { repos: ['acme/web'], watcher: 'bravo' } });
      const added = await kit.run(['add', '--title', 'Outside fix', '--description', 'Land it.', '--priority', 'p2', '--ref', 'gh:acme/web#12', '--session', 'alpha'], AS_ALPHA);
      assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
      const gh = carrying([DOCS]);
      const result = await kit.run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.join('\n'), /T1 has no approval of lead/u);
      assert.deepEqual(writes(gh), []);
    });
  });

  describe("the owner's recorded approval of the task (T7421)", () => {
    const LIVE = 'c'.repeat(40);
    const ONE = ghCommit('1'.repeat(40), 'feat: one', [{ path: 'src/a.ts', patch: '@@ -1,2 +1,3 @@\n x\n+one\n y' }]);
    const ONE_REBASED = ghCommit('3'.repeat(40), 'feat: one', [{ path: 'src/a.ts', patch: '@@ -9,2 +9,3 @@\n x\n+one\n y' }]);
    const OTHER = ghCommit('5'.repeat(40), 'feat: one', [{ path: 'src/a.ts', patch: '@@ -9,2 +9,3 @@\n x\n+other\n y' }]);
    const PROVED = 'owner approval of T1: proved by owner key teamrig-owner';

    /** A team on acme/web whose owner enrolled a key, the run options reaching it, and who runs each step. */
    interface OwnerKit {
      readonly kit: CliHarness;
      readonly options: RunOptions;
      readonly as: (session: string) => RunOptions;
    }

    /** T1, `session`'s, holding acme/web#12 and waiting on the owner's approval of HEAD, on a team whose owner enrolled a key. */
    async function ownerKit(session = 'lead'): Promise<OwnerKit> {
      const adapter = fakeOwnerProof(ownerProofWorld());
      const enrolled = await adapter.enrol('teamrig-owner');
      if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
      const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'] }, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
      const options: RunOptions = { ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) };
      const as = (who: string): RunOptions => ({ ...options, env: { TEAMRIG_SESSION: who } });
      const steps: (readonly string[])[] = [
        ['add', '--title', 'Outside fix', '--description', 'Land the outside pull request.', '--priority', 'p2', '--ref', 'gh:acme/web#12', '--session', session],
        ['set', 'T1', '--status', 'waiting', '--waits', 'approval:owner', '--note', 'the head', ...TEST_CARD_FLAGS, '--commit', HEAD, '--session', session],
      ];
      for (const step of steps) {
        const ran = await kit.run([...step], as(session));
        assert.equal(ran.code, EXIT.ok, [...ran.stdout, ...ran.stderr].join('\n'));
      }
      return { kit, options, as };
    }

    /** ownerKit once the owner approved T1's card with a signed proof. */
    async function ownerApproved(session = 'lead'): Promise<OwnerKit> {
      const made = await ownerKit(session);
      const ran = await made.kit.run(['owner', 'decide', 'T1', '--approve', '--read', cardDigest(TEST_CARD)], made.options);
      assert.equal(ran.code, EXIT.ok, [...ran.stdout, ...ran.stderr].join('\n'));
      return made;
    }

    for (const step of ['approve', 'merge']) {
      it(`refuses pr ${step}, writing nothing, while the task still waits on the owner's approval`, async () => {
        const { kit, as } = await ownerKit();
        const gh = standing();
        const result = await kit.run(['pr', step, 'acme/web#12', '--head', HEAD], { ...as('lead'), gh });
        assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
        assert.match(result.stdout.join('\n'), /acme\/web#12: owner approval of T1 does not hold for aaaaaaa: T1 still waits on approval:owner; nothing was written/u);
        assert.deepEqual(writes(gh), []);
      });
    }

    it("merges once the owner's signed approve names the head, printing the key that signed it", async () => {
      const { kit, as } = await ownerApproved();
      const gh = standing();
      const result = await kit.run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...as('lead'), gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(result.stdout.slice(-2), [PROVED, 'MERGED acme/web#12 at aaaaaaa']);
      assert.equal(writes(gh).length, 1);
    });

    it("approves a live head that carries the owner's approved head, patch for patch, onto a newer base", async () => {
      const { kit, as } = await ownerApproved();
      const gh = standing({ head: LIVE }).holdsCompare('acme/web', 'main', HEAD, [ONE]).holdsCompare('acme/web', 'main', LIVE, [ONE_REBASED]);
      const result = await kit.run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...as('lead'), gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.ok(result.stdout.includes(PROVED), result.stdout.join('\n'));
      assert.deepEqual(writes(gh), [pullApproveArgs({ repo: 'acme/web', number: 12 }, LIVE)]);
    });

    it("refuses, writing nothing, a live head with work the owner's approved head does not carry", async () => {
      const { kit, as } = await ownerApproved();
      const gh = standing({ head: LIVE }).holdsCompare('acme/web', 'main', HEAD, [ONE]).holdsCompare('acme/web', 'main', LIVE, [OTHER]);
      const result = await kit.run(['pr', 'merge', 'acme/web#12', '--head', LIVE], { ...as('lead'), gh });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stdout.join('\n'), /owner approval of T1 does not hold for ccccccc: T1 waited on approval:owner: .*; the new work needs the owner's approval again/u);
      assert.deepEqual(writes(gh), []);
    });

    it("lands a session's task on its leader's approval of the head after the owner's signed approve", async () => {
      const { kit, as } = await ownerApproved('alpha');
      const steps: (readonly string[])[] = [
        ['set', 'T1', '--status', 'waiting', '--waits', 'approval:lead', '--note', 'head named', '--session', 'alpha'],
        ['approve', 'T1', '--note', `head ${HEAD} checked`, '--session', 'lead'],
      ];
      for (const step of steps) {
        const ran = await kit.run([...step], as(step.at(-1) ?? 'alpha'));
        assert.equal(ran.code, EXIT.ok, [...ran.stdout, ...ran.stderr].join('\n'));
      }
      const gh = standing();
      const result = await kit.run(['pr', 'merge', 'acme/web#12', '--head', HEAD], { ...as('alpha'), gh });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.deepEqual(result.stdout.slice(-2), [PROVED, 'MERGED acme/web#12 at aaaaaaa']);
    });
  });

  it('approves a conflicting pull request with failing checks: only a merge needs it clean and green', async () => {
    const gh = standing({ mergeable: 'CONFLICTING', checks: 'FAILURE' });
    const result = await (await landingKit()).run(['pr', 'approve', 'acme/web#12', '--head', HEAD], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(writes(gh).length, 1);
  });
});
