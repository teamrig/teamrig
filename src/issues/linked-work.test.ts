import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LinkedWorkConfig } from '../config/types.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import type { HostThread, IssueTarget, Tracker } from './host.ts';
import { checkBranch, linkedWorkMode, outcomeOf, verdictLines, type BranchCheck, type LinkedWorkVerdict, type RegisterRead, type TrackerBuild } from './linked-work.ts';
import { parseRef } from './ref.ts';

const EXEMPT = ['dependabot[bot]'];
const CONNECTOR: LinkedWorkConfig = { tracker: 'connector', connector: 'desk', mode: 'refuse', exemptAuthors: EXEMPT };
const REGISTER: LinkedWorkConfig = { tracker: 'register', exemptAuthors: EXEMPT };
const PLACES = ['acme/web'];
const BRANCH = 'feat/t3-x';

/** The fake host's thread read, each target it was asked for kept, so a spec can say no read was made. */
class CountingThreads implements Pick<Tracker, 'thread'> {
  readonly asked: IssueTarget[] = [];
  private readonly host: FakeIssueHost;

  constructor(host: FakeIssueHost) {
    this.host = host;
  }

  thread(target: IssueTarget): Promise<HostThread> {
    this.asked.push(target);
    return this.host.thread(target);
  }
}

function registerOf(refs: Readonly<Record<string, string | null>>): RegisterRead {
  return { kind: 'read', tasks: new Map(Object.entries(refs).map(([id, ref]) => [id, { ref }])) };
}

interface Checked {
  readonly check: BranchCheck;
  readonly threads: CountingThreads;
  /** The connectors the check asked for, in order. */
  readonly built: string[];
}

function checkOf(branch: string, config: LinkedWorkConfig, register: RegisterRead, host: FakeIssueHost = new FakeIssueHost(), read: (ref: string) => IssueTarget | undefined = parseRef): Checked {
  const threads = new CountingThreads(host);
  const built: string[] = [];
  const trackerOf = (connector: string): Promise<TrackerBuild> => {
    built.push(connector);
    return Promise.resolve({ kind: 'built', tracker: { name: 'Desk', places: PLACES, parseRef: read, issues: threads } });
  };
  return { check: { branch, config, register, trackerOf }, threads, built };
}

describe('linked work: the mode the doors act on (T3316)', () => {
  it('reads an unset mode as warn and keeps a set one', () => {
    assert.equal(linkedWorkMode({}), 'warn');
    for (const mode of ['refuse', 'warn', 'off'] as const) {
      assert.equal(linkedWorkMode({ mode }), mode);
    }
  });

  it('passes a found item and off, and warns or refuses every other verdict by the mode', () => {
    const missing: LinkedWorkVerdict = { kind: 'missing', task: 'T3', item: 'acme/web#7', tracker: 'Desk' };
    assert.deepEqual([outcomeOf(missing, 'refuse'), outcomeOf(missing, 'warn'), outcomeOf(missing, 'off')], ['refuse', 'warn', 'pass']);
    assert.equal(outcomeOf({ kind: 'linked', task: 'T3', item: 'T3' }, 'refuse'), 'pass');
    assert.equal(outcomeOf({ kind: 'off' }, 'refuse'), 'pass');
    const unproven: readonly LinkedWorkVerdict[] = [
      { kind: 'failed', branch: BRANCH, item: 'acme/web#7', tracker: 'Desk', reason: 'HTTP 502' },
      { kind: 'no-tracker', branch: BRANCH, connector: 'desk', reason: 'it builds no tracker' },
      { kind: 'unread', branch: BRANCH, reason: 'locked' },
    ];
    for (const verdict of unproven) {
      assert.equal(outcomeOf(verdict, 'refuse'), 'refuse', `${verdict.kind} is never a pass`);
    }
  });
});

describe('linked work: one branch', () => {
  it('reads nothing and builds no tracker under mode off', async () => {
    const { check, threads, built } = checkOf(BRANCH, { ...CONNECTOR, mode: 'off' }, registerOf({ T3: 'gh:acme/web#7' }));
    assert.deepEqual(await checkBranch(check), { kind: 'off' });
    assert.deepEqual([threads.asked, built], [[], []]);
  });

  it('finds no task in a branch with no t<id> part, by the one branch reader', async () => {
    for (const branch of ['main-fix', 'feat/fix-x', 'feat/t0-x', 'feat/tea-x']) {
      const { check } = checkOf(branch, CONNECTOR, registerOf({}));
      assert.deepEqual(await checkBranch(check), { kind: 'no-task', branch }, branch);
    }
  });

  it('fails shut on a register that does not read, and on a task it does not hold', async () => {
    const unread = checkOf(BRANCH, CONNECTOR, { kind: 'unread', reason: 'the register is locked' });
    assert.deepEqual(await checkBranch(unread.check), { kind: 'unread', branch: BRANCH, reason: 'the register is locked' });
    const unknown = checkOf(BRANCH, REGISTER, registerOf({ T4: null }));
    assert.deepEqual(await checkBranch(unknown.check), { kind: 'unknown-task', branch: BRANCH, task: 'T3' });
  });

  it('takes the task itself as the item of the register kind, building no tracker', async () => {
    const { check, threads, built } = checkOf('t3-x', REGISTER, registerOf({ T3: null }));
    assert.deepEqual(await checkBranch(check), { kind: 'linked', task: 'T3', item: 'T3' });
    assert.deepEqual([threads.asked, built], [[], []]);
  });

  it('takes an issue of a listed place, open or closed, read live from the ref through the configured connector', async () => {
    const host = new FakeIssueHost().holdsThread(7, { state: 'closed', repo: 'acme/web' });
    const { check, threads, built } = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'gh:acme/web#7' }), host);
    assert.deepEqual(await checkBranch(check), { kind: 'linked', task: 'T3', item: 'acme/web#7' });
    assert.deepEqual([threads.asked, built], [[{ repo: 'acme/web', number: 7 }], ['desk']]);
  });

  it("reads another connector's refs by that connector's own reader, and its item stays the ref as the team writes it", async () => {
    const read = (ref: string): IssueTarget | undefined => (ref === 'desk:WEB-7' ? { repo: 'acme/web', number: 7 } : undefined);
    const { check, threads } = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'desk:WEB-7' }), new FakeIssueHost().holdsThread(7, {}), read);
    assert.deepEqual(await checkBranch(check), { kind: 'linked', task: 'T3', item: 'desk:WEB-7' }, 'a thread with no repo is judged by the place the ref names');
    assert.deepEqual(threads.asked, [{ repo: 'acme/web', number: 7 }]);
    const other = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'gh:acme/web#7' }), new FakeIssueHost(), read);
    assert.deepEqual(await checkBranch(other.check), { kind: 'no-item', branch: BRANCH, task: 'T3', tracker: 'Desk', places: PLACES });
  });

  it('takes a ref that names the old repository of a renamed one by where the host serves the issue now', async () => {
    const { check } = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'gh:oldorg/web#7' }), new FakeIssueHost().holdsThread(7, { repo: 'acme/web' }));
    assert.deepEqual(await checkBranch(check), { kind: 'linked', task: 'T3', item: 'oldorg/web#7' });
    const away = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'gh:acme/web#7' }), new FakeIssueHost().holdsThread(7, { repo: 'other/app' }));
    assert.deepEqual(await checkBranch(away.check), { kind: 'other-place', task: 'T3', item: 'acme/web#7', tracker: 'Desk', places: PLACES });
  });

  it('finds no item for a task with no issue ref, one whose issue opens later too, and reads nothing for it', async () => {
    for (const ref of [null, '', 'issue later: dev tooling', 'https://example.test/x']) {
      const { check, threads } = checkOf(BRANCH, CONNECTOR, registerOf({ T3: ref }));
      assert.deepEqual(await checkBranch(check), { kind: 'no-item', branch: BRANCH, task: 'T3', tracker: 'Desk', places: PLACES }, String(ref));
      assert.deepEqual(threads.asked, []);
    }
  });

  it('gives a task kept off the tracker its own verdict, never a pass, whatever the pattern takes', async () => {
    const any: LinkedWorkConfig = { tracker: 'pattern', pattern: '.+', exemptAuthors: EXEMPT };
    for (const config of [CONNECTOR, any]) {
      const { check, threads } = checkOf(BRANCH, config, registerOf({ T3: 'local: names an unfixed weakness' }));
      const verdict = await checkBranch(check);
      assert.deepEqual(verdict, { kind: 'kept-local', branch: BRANCH, task: 'T3' }, config.tracker);
      assert.equal(outcomeOf(verdict, 'refuse'), 'refuse', config.tracker);
      assert.deepEqual(threads.asked, []);
    }
  });

  it('refuses a pull request, a missing issue, an unlisted place and a failed read, each by its own verdict', async () => {
    const register = registerOf({ T3: 'gh:acme/web#7' });
    const pull = checkOf(BRANCH, CONNECTOR, register, new FakeIssueHost().holdsThread(7, { pull: true, repo: 'acme/web' }));
    assert.deepEqual(await checkBranch(pull.check), { kind: 'not-issue', task: 'T3', item: 'acme/web#7' });
    const gone = checkOf(BRANCH, CONNECTOR, register, new FakeIssueHost().readsThread({ kind: 'missing' }));
    assert.deepEqual(await checkBranch(gone.check), { kind: 'missing', task: 'T3', item: 'acme/web#7', tracker: 'Desk' });
    const failed = checkOf(BRANCH, CONNECTOR, register, new FakeIssueHost().readsThread({ kind: 'failed', reason: 'HTTP 502' }));
    assert.deepEqual(await checkBranch(failed.check), { kind: 'failed', branch: BRANCH, item: 'acme/web#7', tracker: 'Desk', reason: 'HTTP 502' });
    const unlisted = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'gh:other/app#7' }), new FakeIssueHost().holdsThread(7, {}));
    assert.deepEqual(await checkBranch(unlisted.check), { kind: 'other-place', task: 'T3', item: 'other/app#7', tracker: 'Desk', places: PLACES });
  });

  it('gives a connector that cannot be built its own verdict', async () => {
    const { check } = checkOf(BRANCH, CONNECTOR, registerOf({ T3: 'gh:acme/web#7' }));
    const broken: BranchCheck = { ...check, trackerOf: () => Promise.resolve({ kind: 'broken', reason: 'it builds no tracker' }) };
    assert.deepEqual(await checkBranch(broken), { kind: 'no-tracker', branch: BRANCH, connector: 'desk', reason: 'it builds no tracker' });
  });

  it('matches a pattern tracker ref whole, never building a tracker', async () => {
    const config: LinkedWorkConfig = { tracker: 'pattern', pattern: '[A-Z]+-\\d+', exemptAuthors: EXEMPT };
    const found = checkOf(BRANCH, config, registerOf({ T3: 'WEB-12' }));
    assert.deepEqual(await checkBranch(found.check), { kind: 'linked', task: 'T3', item: 'WEB-12' });
    for (const ref of ['see WEB-12', 'WEB-12 and more', 'web-12']) {
      const mismatch = checkOf(BRANCH, config, registerOf({ T3: ref }));
      assert.deepEqual(await checkBranch(mismatch.check), { kind: 'pattern-mismatch', task: 'T3', ref, pattern: '[A-Z]+-\\d+' }, ref);
      assert.deepEqual(mismatch.built, []);
    }
    const none = checkOf(BRANCH, config, registerOf({ T3: null }));
    assert.deepEqual(await checkBranch(none.check), { kind: 'no-ref', branch: BRANCH, task: 'T3' });
  });
});

describe('linked work: what a door prints', () => {
  it('prints nothing for a pass', () => {
    assert.equal(verdictLines({ kind: 'linked', task: 'T3', item: 'T3' }), undefined);
    assert.equal(verdictLines({ kind: 'off' }), undefined);
  });

  it('names the one-task command for a missing or wrong issue, with --replace once the ref names one', () => {
    const issueVerdicts: readonly LinkedWorkVerdict[] = [
      { kind: 'no-item', branch: BRANCH, task: 'T3', tracker: 'Desk', places: PLACES },
      { kind: 'other-place', task: 'T3', item: 'other/app#7', tracker: 'Desk', places: PLACES },
      { kind: 'not-issue', task: 'T3', item: 'acme/web#7' },
      { kind: 'missing', task: 'T3', item: 'acme/web#7', tracker: 'Desk' },
    ];
    for (const verdict of issueVerdicts) {
      const replace = verdict.kind === 'no-item' ? '' : ' --replace';
      assert.equal(verdictLines(verdict)?.[1], `Give it one: \`teamrig issue open T3 --title <title> --body-file <file>${replace}\`. Then merge again.`, verdict.kind);
    }
  });

  it('sends a task kept off the tracker to its leader, never to the command that opens a public issue', () => {
    assert.deepEqual(verdictLines({ kind: 'kept-local', branch: BRANCH, task: 'T3' }), [
      'T3, the task of `feat/t3-x`, is kept off the tracker on purpose, so linked work cannot clear it.',
      'Open nothing public for it: its leader decides how this change goes on.',
    ]);
  });

  it("says what is wrong in the tracker's own name", () => {
    assert.equal(verdictLines({ kind: 'no-item', branch: BRANCH, task: 'T3', tracker: 'Desk', places: PLACES })?.[0], 'T3, the task of `feat/t3-x`, names no issue of acme/web.');
    assert.equal(verdictLines({ kind: 'no-item', branch: BRANCH, task: 'T3', tracker: 'Desk', places: [] })?.[0], 'T3, the task of `feat/t3-x`, names no issue of Desk (the config lists no place of it).');
    assert.equal(verdictLines({ kind: 'missing', task: 'T3', item: 'acme/web#7', tracker: 'Desk' })?.[0], '`acme/web#7`, the ref of T3, was not found on Desk.');
    assert.deepEqual(verdictLines({ kind: 'failed', branch: BRANCH, item: 'acme/web#7', tracker: 'Desk', reason: 'HTTP 502' }), [
      'could not read `acme/web#7` on Desk (HTTP 502), so linked work cannot clear `feat/t3-x`.',
      'Merge again once Desk answers.',
    ]);
    assert.deepEqual(verdictLines({ kind: 'no-tracker', branch: BRANCH, connector: 'desk', reason: 'it builds no tracker' }), [
      'could not load the tracker `desk` (it builds no tracker), so linked work cannot clear `feat/t3-x`.',
      'Fix `linkedWork.tracker` or the settings of that connector. Then merge again.',
    ]);
  });

  it('says how to clear a branch, a register or a ref that gives no item', () => {
    assert.match(verdictLines({ kind: 'no-task', branch: 'main-fix' })?.[0] ?? '', /^`main-fix` names no task/);
    assert.match(verdictLines({ kind: 'unread', branch: BRANCH, reason: 'locked' })?.[1] ?? '', /once the register reads/);
    assert.match(verdictLines({ kind: 'unknown-task', branch: BRANCH, task: 'T3' })?.[1] ?? '', /teamrig worktree add --task/);
    for (const verdict of [{ kind: 'no-ref', branch: BRANCH, task: 'T3' }, { kind: 'pattern-mismatch', task: 'T3', ref: 'x', pattern: 'P' }] as const) {
      assert.equal(verdictLines(verdict)?.[1], "Set its ref to the tracker's id: `teamrig update T3 --ref <id>`. Then merge again.", verdict.kind);
    }
  });
});
