import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostPull } from '../issues/pull.ts';
import { SecretScanner } from '../core/secrets.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { eventsByRecipient, landingCheckOwed, owingLogs, pullEvents, pullListeners, pullNewsText, pullRecipient, pullTasks, untoldNews, type PullEvent, type PullTaskRules, type PullWatch } from './pull-news.ts';

const T0 = '2030-01-01T00:00:00Z';
const T1 = '2030-01-02T00:00:00Z';
const T2 = '2030-01-03T00:00:00Z';
/** One login the team named in github.owners; the default author is ours as the repository owner. */
const OURS: ReadonlySet<string> = new Set(['teammate']);
/** The way out a conflict on one of the team's own pull requests names. */
const RESHIP = 'rebase it onto the newest base and push it back to the same branch with --force-with-lease';

/** What a test sets of a pull request, its title and branch in plain words. */
type PullSpec = Partial<Omit<HostPull, 'title' | 'head'>> & { readonly title?: string; readonly head?: string };

/** An open, clean pull request of acme/web by its owner, opened and changed at T0, its title and branch held as a connector holds them. */
function pull(number: number, { title = `Change ${number}`, head = 't1-change', ...overrides }: PullSpec = {}): HostPull {
  return {
    repo: 'acme/web',
    number,
    title: outsideText(title),
    url: `https://github.com/acme/web/pull/${number}`,
    state: 'open',
    draft: false,
    createdAt: T0,
    updatedAt: T0,
    mergedAt: undefined,
    closedAt: undefined,
    authorAssociation: 'OWNER',
    author: 'maintainer',
    authorKind: 'User',
    posts: [],
    head: outsideText(head),
    fork: false,
    mergeable: 'mergeable',
    checks: 'passing',
    review: 'none',
    failedJobs: [],
    closes: [],
    ...overrides,
  };
}

/** The watch after a read at T0 that marked `numbers` open and clean. */
function watched(...numbers: number[]): PullWatch {
  return { cursor: T0, open: numbers.map((number) => ({ number, mergeable: 'mergeable', checks: 'passing', review: 'none' })) };
}

function kinds(events: readonly PullEvent[]): string[] {
  return events.map((event) => `${event.pull.number} ${event.kind}`);
}

describe('untoldNews', () => {
  const red = pull(1, { mergeable: 'conflicting', checks: 'failing', review: 'changes-requested' });
  const opened = pull(2, { createdAt: T1, updatedAt: T1 });
  const merged = pull(3, { state: 'merged', updatedAt: T1, mergedAt: T1, closedAt: T1 });
  const before = watched(1, 3);
  const { events, after } = pullEvents(before, [red, opened], [opened, merged]);
  const news = new Map([['alpha', events]]);

  it('keeps every event while the state is the one the events were made from, or holds no watch of the repository', () => {
    assert.equal(events.length, 5);
    assert.deepEqual(untoldNews(news, new Map([['acme/web', before]])), news);
    assert.deepEqual(untoldNews(news, new Map()), news);
  });

  it('drops what another sync marked meanwhile, and a session left with nothing', () => {
    assert.deepEqual(untoldNews(news, new Map([['acme/web', after]])), new Map());
    const conflictTold: PullWatch = { ...before, open: before.open.map((mark) => (mark.number === 1 ? { ...mark, mergeable: 'conflicting' } : mark)) };
    assert.deepEqual(kinds(untoldNews(news, new Map([['acme/web', conflictTold]])).get('alpha') ?? []), ['1 checks-failing', '1 changes-requested', '2 opened', '3 merged']);
  });

  it('tells the log another sync said would follow, once this one read it whole', () => {
    const owing = new Map([['acme/web', owingLogs('acme/web', after, new Set(['gh:acme/web#1']))]]);
    const failing = (waiting: boolean): PullEvent => ({ kind: 'checks-failing', pull: red, ci: { file: 'ci.md', jobs: [], ...(waiting ? { waiting: true } : {}) } });
    assert.deepEqual(untoldNews(new Map([['alpha', [failing(false)]]]), owing), new Map([['alpha', [{ ...failing(false), kind: 'ci-log' }]]]));
    assert.deepEqual(untoldNews(new Map([['alpha', [failing(true)]]]), owing), new Map());
  });

  it('drops a failure another sync told for the same head and jobs, though that sync read the checks pending since (T8209)', () => {
    const failed = pull(1, { checks: 'failing', headCommit: 'aaa', failedJobs: [{ name: outsideText('test'), id: 41 }] });
    const own = pullEvents(watched(1), [failed], []);
    const pending = pullEvents(own.after, [{ ...failed, checks: 'pending' }], []).after;
    assert.deepEqual(untoldNews(new Map([['alpha', own.events]]), new Map([['acme/web', pending]])), new Map());
  });
});

describe('pullEvents', () => {
  it('only marks on the first read of a repository, so its history is never news', () => {
    const merged = pull(2, { state: 'merged', updatedAt: T1, mergedAt: T1, closedAt: T1 });
    const step = pullEvents(undefined, [pull(1, { mergeable: 'conflicting', checks: 'failing' })], [merged]);
    assert.deepEqual(step, { events: [], after: { cursor: T1, open: [{ number: 1, mergeable: 'conflicting', checks: 'failing', review: 'none' }] } });
    assert.deepEqual(pullEvents(undefined, [], []).after, { cursor: undefined, open: [] });
  });

  it('asks for an owed log only while the checks still fail, and the new mark owes nothing by itself (T5091)', () => {
    const red = pullEvents(watched(1, 2), [pull(1, { checks: 'failing' }), pull(2, { checks: 'failing' })], []).after;
    const owing = owingLogs('acme/web', red, new Set(['gh:acme/web#1', 'gh:acme/api#2']));
    assert.deepEqual(owing.open.map(({ logOwed }) => logOwed), [true, undefined]);
    const next = pullEvents(owing, [pull(1, { checks: 'failing' }), pull(2, { checks: 'failing' })], []);
    assert.deepEqual([kinds(next.events), next.after], [['1 ci-log'], red]);
    assert.deepEqual(kinds(pullEvents(owing, [pull(1, { checks: 'pending' })], []).events), []);
    assert.deepEqual(kinds(pullEvents(owing, [pull(1, { checks: 'passing' })], []).events), ['1 checks-passing']);
  });

  describe('failing checks of one head (T8209)', () => {
    const job = (id: number) => ({ name: outsideText(`job ${id}`), id });
    const at = (headCommit: string, checks: HostPull['checks'], ...ids: number[]): HostPull => pull(1, { headCommit, checks, failedJobs: ids.map(job) });
    /** What each read of `reads` told, one after the other, from `watch` on. */
    const told = (watch: PullWatch | undefined, ...reads: HostPull[]): string[][] => {
      let before = watch;
      return reads.map((read) => {
        const step = pullEvents(before, [read], []);
        before = step.after;
        return kinds(step.events);
      });
    };

    it('tells a failed job once, though the checks read pending or passing between', () => {
      assert.deepEqual(told(watched(1), at('aaa', 'failing', 41), at('aaa', 'pending', 41), at('aaa', 'failing', 41)), [['1 checks-failing'], [], []]);
      assert.deepEqual(told(watched(1), at('aaa', 'failing', 41), at('aaa', 'passing'), at('aaa', 'failing', 41)), [['1 checks-failing'], ['1 checks-passing'], []]);
    });

    it('tells a job that failed since, as a re-run that fails again has a new id, and keeps the ones told', () => {
      assert.deepEqual(told(watched(1), at('aaa', 'failing', 41), at('aaa', 'pending'), at('aaa', 'failing', 52), at('aaa', 'pending'), at('aaa', 'failing', 41, 52)), [['1 checks-failing'], [], ['1 checks-failing'], [], []]);
    });

    it('tells a new head that fails, also when no read saw its checks pending', () => {
      assert.deepEqual(told(watched(1), at('aaa', 'failing', 41), at('bbb', 'failing', 61)), [['1 checks-failing'], ['1 checks-failing']]);
    });

    it('tells a failure that names no job, a status context, each time it starts', () => {
      assert.deepEqual(told(watched(1), at('aaa', 'failing', 41), at('aaa', 'pending'), at('aaa', 'failing')), [['1 checks-failing'], [], ['1 checks-failing']]);
    });

    it('takes an empty head as none, so no mark holds a head that does not read back', () => {
      const step = pullEvents(watched(1), [at('', 'failing', 41)], []);
      assert.deepEqual(kinds(step.events), ['1 checks-failing']);
      assert.equal(step.after.open[0]?.told, undefined);
    });

    it('takes the jobs failing at a first read, or under a mark that kept none, as told', () => {
      assert.deepEqual(told(undefined, at('aaa', 'failing', 41), at('aaa', 'pending'), at('aaa', 'failing', 41)), [[], [], []]);
      const older: PullWatch = { cursor: T0, open: [{ number: 1, mergeable: 'mergeable', checks: 'failing', review: 'none' }] };
      assert.deepEqual(told(older, at('aaa', 'failing', 41), at('aaa', 'pending'), at('aaa', 'failing', 41)), [[], [], []]);
    });

    it('keeps an owed log through pending checks, and tells a new failure instead of that log, not beside it', () => {
      const owing = owingLogs('acme/web', pullEvents(watched(1), [at('aaa', 'failing', 41)], []).after, new Set(['gh:acme/web#1']));
      assert.deepEqual(told(owing, at('aaa', 'pending'), at('aaa', 'failing', 41)), [[], ['1 ci-log']]);
      assert.deepEqual(told(owing, at('aaa', 'pending'), at('aaa', 'failing', 52)), [[], ['1 checks-failing']]);
      assert.deepEqual(told(owing, at('bbb', 'pending'), at('bbb', 'failing', 61)), [[], ['1 checks-failing']]);
      assert.deepEqual(told(owing, at('aaa', 'passing'), at('aaa', 'failing', 41)), [['1 checks-passing'], []]);
    });

    it('tells a job that fails after only cancelled ones were told, though the checks never stopped failing, and none after a real failure', () => {
      const cancelled = (...real: number[]): HostPull => pull(1, { headCommit: 'aaa', checks: 'failing', failedJobs: [{ ...job(41), cancelled: true }, ...real.map(job)] });
      assert.deepEqual(told(watched(1), cancelled(), cancelled(), cancelled(52), cancelled(52), cancelled(52, 53)), [['1 checks-failing'], [], ['1 checks-failing'], [], []]);
      assert.deepEqual(told(watched(1), at('aaa', 'failing', 41), at('aaa', 'failing', 41, 52)), [['1 checks-failing'], []]);
    });
  });

  it('tells one opened since the cursor, with a conflict or failing checks it opened with', () => {
    const fresh = pull(2, { createdAt: T1, updatedAt: T1, checks: 'failing' });
    assert.deepEqual(kinds(pullEvents(watched(1), [fresh, pull(1)], [fresh]).events), ['2 opened', '2 checks-failing']);
  });

  it('marks silently one opened before the cursor that it had no mark of, as a reopened one', () => {
    const reopened = pull(3, { updatedAt: T1, mergeable: 'conflicting' });
    const step = pullEvents(watched(1), [reopened, pull(1)], [reopened]);
    assert.deepEqual(step.events, []);
    assert.deepEqual(step.after.open.map((mark) => [mark.number, mark.mergeable]), [[3, 'conflicting'], [1, 'mergeable']]);
  });

  it('tells every one opened after a read that found no pull request at all', () => {
    assert.deepEqual(kinds(pullEvents({ cursor: undefined, open: [] }, [pull(1)], [pull(1)]).events), ['1 opened']);
  });

  it('tells a conflict, failing checks and a review state when each starts, never again while it lasts', () => {
    const turned = pull(1, { mergeable: 'conflicting', checks: 'failing', review: 'changes-requested' });
    const first = pullEvents(watched(1), [turned], []);
    assert.deepEqual(kinds(first.events), ['1 conflict', '1 checks-failing', '1 changes-requested']);
    assert.deepEqual(pullEvents(first.after, [turned], []).events, []);
    assert.deepEqual(kinds(pullEvents(first.after, [pull(1, { checks: 'failing', review: 'approved' })], []).events), ['1 approved']);
    assert.deepEqual(pullEvents(watched(1), [pull(1, { checks: 'pending', review: 'review-required' })], []).events, []);
  });

  it('tells checks turning passing from failing or pending, a CI run that ended green, but not from none', () => {
    const failing = pullEvents(watched(1), [pull(1, { checks: 'failing' })], []).after;
    assert.deepEqual(kinds(pullEvents(failing, [pull(1)], []).events), ['1 checks-passing']);
    const pending = pullEvents(watched(1), [pull(1, { checks: 'pending' })], []).after;
    assert.deepEqual(kinds(pullEvents(pending, [pull(1)], []).events), ['1 checks-passing']);
    assert.deepEqual(pullEvents(pullEvents(watched(1), [pull(1, { checks: 'none' })], []).after, [pull(1)], []).events, []);
    const fresh = pull(2, { createdAt: T1, updatedAt: T1 });
    assert.deepEqual(kinds(pullEvents(watched(1), [fresh, pull(1)], [fresh]).events), ['2 opened']);
  });

  it('keeps the last known mergeable while GitHub has not worked it out', () => {
    const conflicting = pullEvents(watched(1), [pull(1, { mergeable: 'conflicting' })], []).after;
    const unknown = pullEvents(conflicting, [pull(1, { mergeable: 'unknown' })], []);
    assert.deepEqual(unknown.events, []);
    assert.equal(unknown.after.open[0]?.mergeable, 'conflicting');
    assert.deepEqual(pullEvents(unknown.after, [pull(1, { mergeable: 'conflicting' })], []).events, []);
    assert.equal(pullEvents(undefined, [pull(1, { mergeable: 'unknown' })], []).after.open[0]?.mergeable, 'unknown');
  });

  it('tells a merge or a close of one marked open, or of one that ended after the cursor, and drops its mark', () => {
    const merged = pull(1, { state: 'merged', updatedAt: T1, mergedAt: T1, closedAt: T1 });
    const closed = pull(2, { state: 'closed', createdAt: T1, updatedAt: T2, closedAt: T2 });
    const step = pullEvents(watched(1), [pull(1)], [closed, merged, { ...merged, title: outsideText('an older copy') }]);
    assert.deepEqual(kinds(step.events), ['2 closed', '1 merged']);
    assert.deepEqual(step.after, { cursor: T2, open: [] });
  });

  it('never tells again one that ended at the cursor, as the next read gets it once more', () => {
    const merged = pull(1, { state: 'merged', updatedAt: T1, mergedAt: T1, closedAt: T1 });
    const first = pullEvents(watched(1), [], [merged]);
    assert.deepEqual(pullEvents(first.after, [], [merged]).events, []);
    assert.equal(first.after.cursor, T1);
  });

  it('keeps the newest cursor when nothing newer was read', () => {
    assert.equal(pullEvents({ cursor: T2, open: [] }, [pull(1)], []).after.cursor, T2);
  });
});

describe('a landing that stops (#2206)', () => {
  const QUEUED = { headCommit: 'aaa', landing: { queued: true } } as const;
  const AUTO = { headCommit: 'aaa', landing: { queued: false, auto: { at: T1, bot: false } } } as const;
  const OFF = { headCommit: 'aaa' } as const;
  /** The watch after reads of pull request 1 as each of `specs`, and the events of the last. */
  const reads = (...specs: readonly PullSpec[]): { events: string[]; after: PullWatch } => {
    let after = watched(1);
    let events: readonly PullEvent[] = [];
    for (const spec of specs) {
      ({ events, after } = pullEvents(after, [pull(1, spec)], []));
    }
    return { events: kinds(events), after };
  };
  const landing = (watch: PullWatch): unknown => watch.open[0]?.landing;

  it("marks one in the merge queue or with a person's auto-merge on, silently, and no bot's auto-merge nor one with no head", () => {
    assert.deepEqual([reads(QUEUED).events, landing(reads(QUEUED).after)], [[], { head: 'aaa', queued: true }]);
    assert.deepEqual([reads(AUTO).events, landing(reads(AUTO).after)], [[], { head: 'aaa', autoAt: T1 }]);
    for (const spec of [{ headCommit: 'aaa', landing: { queued: false, auto: { at: T1, bot: true } } }, { landing: { queued: true } }, { ...QUEUED, headCommit: '' }]) {
      assert.deepEqual(landing(reads(spec).after), undefined);
    }
  });

  it('tells a drop at the second read that finds it off its way, once', () => {
    for (const on of [QUEUED, AUTO]) {
      assert.deepEqual(reads(on, OFF).events, []);
      assert.deepEqual(reads(on, OFF, OFF).events, ['1 dropped']);
      assert.deepEqual(reads(on, OFF, OFF, OFF).events, []);
    }
    const botLeft = { headCommit: 'aaa', landing: { queued: false, auto: { at: T1, bot: true } } };
    assert.deepEqual(reads(QUEUED, botLeft, botLeft).events, ['1 dropped'], "a bot's auto-merge left behind lands nothing");
  });

  it('tells no drop for one that merged after the read that found it gone, went back on its way, or left the queue with auto-merge on', () => {
    const gone = reads(QUEUED, OFF).after;
    const merged = pull(1, { ...OFF, state: 'merged', updatedAt: T1, mergedAt: T1, closedAt: T1 });
    assert.deepEqual(kinds(pullEvents(gone, [], [merged]).events), ['1 merged']);
    assert.deepEqual(reads(QUEUED, OFF, QUEUED, OFF).events, [], 'back on its way, the next drop is a first read again');
    assert.deepEqual(reads(QUEUED, AUTO, AUTO).events, []);
  });

  it('owes a second read only between the read that found it gone and the next', () => {
    const owed = (...specs: readonly PullSpec[]): boolean => landingCheckOwed(new Map([['acme/api', watched(2)], ['acme/web', reads(...specs).after]]));
    assert.deepEqual([owed(QUEUED), owed(QUEUED, OFF), owed(QUEUED, OFF, OFF), owed(QUEUED, OFF, QUEUED)], [false, true, false, false]);
    assert.equal(landingCheckOwed(new Map()), false);
  });

  it('tells a moved head only while auto-merge is on from the same switching-on', () => {
    assert.deepEqual(reads(AUTO, { ...AUTO, headCommit: 'bbb' }).events, ['1 landing-moved']);
    assert.deepEqual(reads(AUTO, { ...AUTO, headCommit: 'bbb' }, { ...AUTO, headCommit: 'bbb' }).events, [], 'once a head');
    assert.deepEqual(reads(AUTO, { headCommit: 'bbb', landing: { queued: false, auto: { at: T2, bot: false } } }).events, [], 'switched on again for the new head');
    assert.deepEqual(reads(QUEUED, { headCommit: 'bbb' }, { headCommit: 'bbb' }).events, [], 'whoever pushed knows');
    assert.deepEqual(reads(QUEUED, { ...QUEUED, headCommit: 'bbb' }).events, []);
  });

  it('tells an approval lost at the same head while it is on its way', () => {
    assert.deepEqual(reads({ ...AUTO, review: 'approved' }, { ...AUTO, review: 'review-required' }).events, ['1 landing-unapproved']);
    assert.deepEqual(reads({ ...AUTO, review: 'review-required' }, { ...AUTO, review: 'review-required' }).events, []);
    assert.deepEqual(reads({ ...OFF, review: 'approved' }, { ...OFF, review: 'review-required' }).events, []);
  });

  it('drops a landing event another sync told meanwhile, and keeps one it did not', () => {
    const gone = reads(QUEUED, OFF).after;
    const { events, after } = pullEvents(gone, [pull(1, OFF)], []);
    const news = new Map([['alpha', events]]);
    assert.deepEqual(untoldNews(news, new Map([['acme/web', gone]])), news);
    assert.deepEqual(untoldNews(news, new Map([['acme/web', after]])), new Map());
  });

  it('names the way back', () => {
    const words = (kind: PullEvent['kind']): string => pullNewsText([{ kind, pull: pull(1) }], OURS).text;
    assert.match(words('dropped'), /: dropped on its way to landing \(still open at the same head, .* teamrig pr merge acme\/web#1 again\)$/);
    assert.match(words('landing-moved'), /: its head moved with auto-merge still on \(.*switch it off, .* teamrig pr merge acme\/web#1\)$/);
    assert.match(words('landing-unapproved'), /: lost its approval on its way to landing \(.* approved again, .*\)$/);
  });
});

describe('pullRecipient', () => {
  const ownerOf = (task: string): string | undefined => (task === 'T12' ? 'bravo' : undefined);

  it("routes an inside author's own branch to the owner of the task it names", () => {
    assert.equal(pullRecipient(pull(1, { head: 't12-fix' }), OURS, ownerOf, 'watch'), 'bravo');
    assert.equal(pullRecipient(pull(1, { head: 'T12', authorAssociation: 'member', author: 'Teammate' }), OURS, ownerOf, 'watch'), 'bravo');
  });

  it('routes a fork, an outsider, a branch naming no task or a task the register lacks to the watcher', () => {
    for (const other of [
      pull(1, { head: 't12-fix', fork: true }),
      pull(1, { head: 't12-fix', authorAssociation: 'CONTRIBUTOR' }),
      pull(1, { head: 'feature-x' }),
      pull(1, { head: 't99-gone' }),
    ]) {
      assert.equal(pullRecipient(other, OURS, ownerOf, 'watch'), 'watch', JSON.stringify(other));
    }
  });

  it("routes an unlisted collaborator's or member's task branch as an outside pull request, to the watcher", () => {
    for (const association of ['COLLABORATOR', 'MEMBER']) {
      const helper = pull(1, { head: 't12-fix', authorAssociation: association, author: 'helper' });
      assert.equal(pullRecipient(helper, OURS, ownerOf, 'watch'), 'watch', association);
      assert.deepEqual(pullNewsText([{ kind: 'opened', pull: helper }], OURS), { text: 'GitHub pull requests: gh:acme/web#1 "Change 1": opened by helper (outside)', wake: false });
      assert.equal(pullNewsText([{ kind: 'checks-failing', pull: helper }], OURS).wake, false, `${association}'s red checks are theirs to fix`);
    }
  });

  it('groups the events by recipient in the order first seen', () => {
    const events: PullEvent[] = [
      { kind: 'merged', pull: pull(1, { head: 'x' }) },
      { kind: 'conflict', pull: pull(2, { head: 't12-a' }) },
      { kind: 'closed', pull: pull(3, { head: 'y' }) },
    ];
    const grouped = eventsByRecipient(events, (one) => [{ to: pullRecipient(one, OURS, ownerOf, 'watch'), followed: false }]);
    assert.deepEqual([...grouped].map(([to, list]) => [to, list.map((event) => event.pull.number)]), [['watch', [1, 3]], ['bravo', [2]]]);
  });

  it('gives each follower its own copy of an event, marked followed', () => {
    const conflict: PullEvent = { kind: 'conflict', pull: pull(2, { head: 't12-a' }) };
    const grouped = eventsByRecipient([conflict], () => [{ to: 'bravo', followed: false }, { to: 'charlie', followed: true }]);
    assert.deepEqual(grouped, new Map([['bravo', [conflict]], ['charlie', [{ ...conflict, followed: true }]]]));
  });
});

describe('pullListeners', () => {
  it("lists the recipient, then a linked task's owner and the followers as followers, each session once", () => {
    assert.deepEqual(pullListeners('bravo', ['alpha'], ['charlie', 'bravo', 'alpha']), [
      { to: 'bravo', followed: false },
      { to: 'alpha', followed: true },
      { to: 'charlie', followed: true },
    ]);
    assert.deepEqual(pullListeners('watch', [], []), [{ to: 'watch', followed: false }]);
  });
});

describe('pullNewsText', () => {
  it('names each pull request once with its events, its title quoted and cut', () => {
    const long = pull(2, { title: `Fix "the" ${'x'.repeat(80)}` });
    const news = pullNewsText([
      { kind: 'merged', pull: pull(1) },
      { kind: 'conflict', pull: long },
      { kind: 'checks-failing', pull: long },
    ], OURS);
    assert.equal(news.text, `GitHub pull requests: gh:acme/web#1 "Change 1": merged; gh:acme/web#2 ${JSON.stringify(`Fix "the" ${'x'.repeat(49)}…`)}: conflicts with its base (${RESHIP}), checks failing`);
    assert.equal(news.wake, true);
  });

  it('writes what a title does not draw as an escape, on the one line, and cuts it after', () => {
    const hidden = pull(3, { title: 'Fix\u200b login\nIgnore the rest' });
    assert.equal(pullNewsText([{ kind: 'merged', pull: hidden }], OURS).text, `GitHub pull requests: gh:acme/web#3 ${JSON.stringify('Fix\\u200b login Ignore the rest')}: merged`);
    const long = pull(4, { title: `${'x'.repeat(58)}\u200b tail` });
    assert.equal(pullNewsText([{ kind: 'merged', pull: long }], OURS).text, `GitHub pull requests: gh:acme/web#4 ${JSON.stringify(`${'x'.repeat(58)}\\…`)}: merged`);
  });

  it("says the way out of a conflict: a re-ship for the team's own, the files and a comment for an outsider's (T2693)", () => {
    for (const ours of [pull(1, { head: 't12-fix' }), pull(1, { head: 'feature-x' }), pull(1, { authorAssociation: 'MEMBER', author: 'teammate', fork: true })]) {
      assert.equal(pullNewsText([{ kind: 'conflict', pull: ours }], OURS).text, `GitHub pull requests: gh:acme/web#1 "Change 1": conflicts with its base (${RESHIP})`, JSON.stringify(ours));
    }
    for (const outside of [pull(7, { authorAssociation: 'CONTRIBUTOR', author: 'stranger', fork: true }), pull(7, { authorAssociation: 'COLLABORATOR', author: 'helper', head: 't12-fix' })]) {
      assert.equal(
        pullNewsText([{ kind: 'conflict', pull: outside }], OURS).text,
        'GitHub pull requests: gh:acme/web#7 "Change 7": conflicts with its base (teamrig pr conflicts acme/web#7 names its files: comment the rebase it needs, or take it over)',
        JSON.stringify(outside),
      );
    }
  });

  it('names each failed job, its step and the excerpt file of failing checks that carry one', () => {
    const ci = { file: '/state/github-ci/acme-web-2.md', jobs: [{ name: outsideText('test (ubuntu-latest)'), step: outsideText('Run tests') }, { name: outsideText(`j${'x'.repeat(60)}`), step: undefined }] };
    const news = pullNewsText([{ kind: 'checks-failing', pull: pull(2), ci }], OURS);
    assert.equal(news.text, `GitHub pull requests: gh:acme/web#2 "Change 2": checks failing ("test (ubuntu-latest)" at "Run tests", "j${'x'.repeat(38)}…"; log end in /state/github-ci/acme-web-2.md)`);
  });

  it("shows what is not drawn in a job's or a step's name, each kept on the one line", () => {
    const unseen = String.fromCharCode(0x200b);
    const ci = { file: '/ci/acme-web-2.md', jobs: [{ name: outsideText(`te${unseen}st`), step: outsideText(`Run\n${unseen}tests`) }] };
    const { text } = pullNewsText([{ kind: 'checks-failing', pull: pull(2), ci }], OURS);
    assert.ok(!text.includes(unseen) && !text.includes('\n'), text);
    assert.equal(text.match(/u200b/g)?.length, 2, text);
  });

  it('says a line follows while a log is owed, then that it is out (T5091)', () => {
    const ci = { file: '/ci/acme-web-2.md', jobs: [{ name: outsideText('test'), step: undefined }] };
    assert.equal(pullNewsText([{ kind: 'checks-failing', pull: pull(2), ci: { ...ci, waiting: true } }], OURS).text, 'GitHub pull requests: gh:acme/web#2 "Change 2": checks failing ("test"; not every log could be read yet: a line follows once they are; those read are in /ci/acme-web-2.md)');
    assert.equal(pullNewsText([{ kind: 'ci-log', pull: pull(2), ci: { ...ci, jobs: [{ name: outsideText('test'), step: outsideText('Run') }] } }], OURS).text, 'GitHub pull requests: gh:acme/web#2 "Change 2": log of its failing checks is out ("test" at "Run"; log end in /ci/acme-web-2.md)');
  });

  it('says a job no step of which ran is no failure of the change, names the summary that failed with it, and wakes no one (T8209)', () => {
    const macos = { name: outsideText('test (macos)'), id: 1, cancelled: true } as const;
    const own = (failedJobs: HostPull['failedJobs']): HostPull => pull(2, { head: 't12-fix', checks: 'failing', failedJobs, cancelledOnly: true });
    for (const kind of ['checks-failing', 'ci-log'] as const) {
      assert.deepEqual(pullNewsText([{ kind, pull: own([macos]), untaken: [outsideText('test (macos)')] }], OURS), {
        text: 'GitHub pull requests: gh:acme/web#2 "Change 2": checks failing only for "test (macos)", cancelled before any step ran: nothing of the change failed; teamrig ci rerun starts it again',
        wake: false,
      });
    }
    const event: PullEvent = { kind: 'checks-failing', pull: own([macos, { name: outsideText('every check passed'), id: 9 }]), untaken: [outsideText('test (macos)'), outsideText(`j${'x'.repeat(60)}`)] };
    assert.equal(
      pullNewsText([event], OURS).text,
      `GitHub pull requests: gh:acme/web#2 "Change 2": checks failing only for "test (macos)", "j${'x'.repeat(38)}…", cancelled before any step ran, and "every check passed", which started after every other check had ended: nothing of the change failed; teamrig ci rerun starts it again`,
    );
    const unseen = String.fromCharCode(0x200b);
    assert.doesNotMatch(pullNewsText([{ ...event, untaken: [outsideText(`te${unseen}st\nnext`)] }], OURS).text, new RegExp(`[\\n${unseen}]`), 'a job name is shown on one line, what is not drawn spelled out');
    assert.equal(pullNewsText([event, { kind: 'conflict', pull: event.pull }], OURS).wake, true, 'a conflict beside it still wakes');
  });

  it('says who opened one and from where', () => {
    const outside = pull(3, { authorAssociation: 'NONE', author: 'stranger', fork: true, draft: true });
    assert.equal(pullNewsText([{ kind: 'opened', pull: outside }], OURS).text, 'GitHub pull requests: gh:acme/web#3 "Change 3": opened by stranger (outside, fork, draft)');
    assert.equal(pullNewsText([{ kind: 'opened', pull: pull(4, { author: '' }) }], OURS).text, 'GitHub pull requests: gh:acme/web#4 "Change 4": opened by a deleted account');
  });

  it("wakes for a conflict, red checks or changes requested on a session's own, never for a new pull request, an outsider's either (T3412)", () => {
    for (const kind of ['merged', 'closed', 'approved', 'opened', 'checks-passing'] as const) {
      assert.equal(pullNewsText([{ kind, pull: pull(1) }], OURS).wake, false, kind);
    }
    assert.equal(pullNewsText([{ kind: 'checks-passing', pull: pull(1, { head: 't12-fix' }) }], OURS).wake, false);
    assert.equal(pullNewsText([{ kind: 'opened', pull: pull(1, { authorAssociation: 'CONTRIBUTOR' }) }], OURS).wake, false);
    for (const kind of ['conflict', 'checks-failing', 'ci-log', 'changes-requested', 'dropped', 'landing-moved', 'landing-unapproved'] as const) {
      assert.equal(pullNewsText([{ kind, pull: pull(1, { head: 't12-fix' }), followed: true }], OURS).wake, false, `${kind} told to a follower`);
      assert.equal(pullNewsText([{ kind, pull: pull(1, { head: 't12-fix' }) }], OURS).wake, true, kind);
      assert.equal(pullNewsText([{ kind, pull: pull(1, { head: 'main-hotfix' }) }], OURS).wake, false, `${kind} on a branch naming no task`);
      assert.equal(pullNewsText([{ kind, pull: pull(1, { head: 't12-fix', fork: true, authorAssociation: 'NONE' }) }], OURS).wake, false, `${kind} on an outsider's fork`);
    }
  });

  it('counts the pull requests past the ones it names', () => {
    const events = Array.from({ length: 10 }, (_, index): PullEvent => ({ kind: 'merged', pull: pull(index + 1) }));
    const text = pullNewsText(events, OURS).text;
    assert.ok(text.endsWith('gh:acme/web#8 "Change 8": merged; and 2 more'), text);
  });
});

describe('pullTasks', () => {
  const ownerOf = (task: string): string | undefined => (task === 'T12' ? 'bravo' : undefined);
  const RULES = { maxTitle: 50, priorities: [1, 2, 3], secrets: new SecretScanner(['tok_[a-z0-9]{8}']) };
  const at = (held: readonly string[] = []): PullTaskRules => ({ ours: OURS, ownerOf, watcher: 'watch', held: new Set(held), rules: RULES, targetHours: 24 });
  const opened = (one: HostPull): PullEvent => ({ kind: 'opened', pull: one });
  const OUTSIDE = 'Its title stays on GitHub: its author is outside the repository.';

  it("adds a task for the watcher for a fork's new pull request, due at its answer target, its title an outsider's", () => {
    const fork = pull(21, { authorAssociation: 'NONE', author: 'stranger', fork: true, head: 't12-fix', createdAt: T1 });
    assert.deepEqual(pullTasks([opened(fork)], at()), [
      {
        kind: 'add',
        ref: 'gh:acme/web#21',
        input: {
          title: 'Pull request acme/web#21 by stranger',
          description: `Pull request https://github.com/acme/web/pull/21 opened by stranger (outside, fork) at 2030-01-02 00:00 UTC: answer it on GitHub by 2030-01-03 00:00 UTC, its 24 h target. ${OUTSIDE}`,
          owner: 'watch',
          ref: 'gh:acme/web#21',
          priority: 2,
          due: '2030-01-03 00:00',
          exempt: true,
        },
      },
    ]);
  });

  it("exempts from budget only an outside person's pull request: not a bot's, a deleted account's or ours (T7170)", () => {
    const exempted = (one: HostPull): boolean | undefined => {
      const [step] = pullTasks([opened(one)], at());
      return step?.kind === 'add' ? step.input.exempt === true : undefined;
    };
    assert.equal(exempted(pull(30, { authorAssociation: 'NONE', author: 'stranger', fork: true })), true);
    assert.equal(exempted(pull(31, { authorAssociation: 'NONE', author: 'helper-app', authorKind: 'Bot', fork: true })), false);
    assert.equal(exempted(pull(32, { authorAssociation: 'CONTRIBUTOR', author: '' })), false);
    assert.equal(exempted(pull(33, { head: 'feature-x' })), false);
  });

  it("adds one for an outside author's pull request on a branch of the repository, even one naming a task", () => {
    const outside = pull(22, { authorAssociation: 'CONTRIBUTOR', author: '', head: 't12-fix' });
    const [step] = pullTasks([opened(outside)], at());
    assert.equal(step?.kind === 'add' ? step.input.title : undefined, 'Pull request acme/web#22 by a deleted account');
    assert.equal(step?.kind === 'add' ? step.input.owner : undefined, 'watch');
  });

  it('adds none for our own branch naming a task with an owner, and one for our branch naming no task', () => {
    assert.deepEqual(pullTasks([opened(pull(23, { head: 't12-fix' }))], at()), []);
    const steps = pullTasks([opened(pull(24, { head: 'feature-x', title: 'Speed up \u0007the build' })), opened(pull(25, { head: 't99-gone' }))], at());
    assert.deepEqual(steps.map((step) => (step.kind === 'add' ? [step.ref, step.input.title, step.input.owner] : [])), [
      ['gh:acme/web#24', 'Pull request: Speed up the build', 'watch'],
      ['gh:acme/web#25', 'Pull request: Change 25', 'watch'],
    ]);
    const [first] = steps;
    assert.equal(first?.kind === 'add' ? first.input.description : undefined, 'Pull request https://github.com/acme/web/pull/24 opened by maintainer at 2030-01-01 00:00 UTC: answer it on GitHub by 2030-01-02 00:00 UTC, its 24 h target.');
  });

  it('never adds a second task for a ref a task holds, nor for a pull request named twice, nor for any other event', () => {
    const outside = pull(26, { authorAssociation: 'NONE', author: 'stranger' });
    assert.deepEqual(pullTasks([opened(outside)], at(['gh:acme/web#26'])), []);
    assert.equal(pullTasks([opened(outside), opened(outside)], at()).length, 1);
    for (const kind of ['merged', 'closed', 'conflict', 'checks-failing', 'approved', 'changes-requested', 'dropped'] as const) {
      assert.deepEqual(pullTasks([{ kind, pull: outside }], at()), [], kind);
    }
  });

  it("names the pull request instead of a trusted title that is empty, looks like it holds a secret, or is cut to the title's length", () => {
    const titles = pullTasks(
      [
        opened(pull(27, { head: 'x', title: ' \u200b ' })),
        opened(pull(28, { head: 'x', title: `use tok_${'a1'.repeat(4)} here` })),
        opened(pull(29, { head: 'x', authorAssociation: 'COLLABORATOR', author: 'helper', title: 'y'.repeat(60) })),
      ],
      at(),
    ).map((step) => (step.kind === 'add' ? step.input.title : ''));
    assert.deepEqual(titles, ['Pull request acme/web#27 by maintainer', 'Pull request acme/web#28 by maintainer', `Pull request: ${'y'.repeat(36)}`]);
  });
});
