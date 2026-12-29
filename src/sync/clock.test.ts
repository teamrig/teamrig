import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostPull } from '../issues/pull.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { testHostIssue } from '../testing/host-issue.ts';
import { TimeZone } from '../core/zone.ts';
import { DEFAULT_REPLIES } from '../config/defaults.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import {
  answererOf,
  CLOCK_STATE_FORMAT,
  firstToldOf,
  formatClocks,
  isLate,
  issueThread,
  lateGroupText,
  lateText,
  leadTurnAt,
  ownerFirstOf,
  parseClocks,
  pullThread,
  readClocks,
  remindersText,
  reminderText,
  remindWakes,
  REMIND_SHARE,
  stepClocks,
  targetHoursOf,
  toldsText,
  toldText,
  waitingSince,
  type Clock,
  type MarkPost,
  type OwnerFirst,
  type Thread,
  type ThreadPost,
} from './clock.ts';

const HOUR = 3_600_000;
/** A team that set no `replies.targetHours`: the design table. */
const TARGETS = DEFAULT_REPLIES;
/** A tracker's marks as a test states them: a bot's none, a member's ours, any other's theirs. */
/** alpha is a session of the team, told GH-LATE before the lead. */
const ALPHA_FIRST: OwnerFirst = (owner) => owner === 'alpha';
const NOBODY_FIRST: OwnerFirst = () => false;
const BY_TIE: MarkPost = (post) => (post.authorKind === 'Bot' ? 'none' : post.authorAssociation === 'MEMBER' ? 'ours' : 'theirs');
const T0 = Date.UTC(2026, 10, 15, 8);
const outside = (hours: number): ThreadPost => ({ at: T0 + hours * HOUR, ours: false, login: `ada${hours}` });
const ours = (hours: number): ThreadPost => ({ at: T0 + hours * HOUR, ours: true, login: 'octocat' });
const thread = (number: number, posts: readonly ThreadPost[], kind: Thread['kind'] = 'bug'): Thread => ({ tracker: 'github', repo: 'acme/app', ref: `acme/app#${number}`, kind, owner: 'alpha', title: 'Crash', posts });
/** A clock of acme/app#1 as stepClocks starts it from `thread`. */
const stepped = (since: number, author: string, remindedAt: number | undefined = undefined): Clock => ({ tracker: 'github', repo: 'acme/app', ref: 'acme/app#1', kind: 'bug', owner: 'alpha', title: 'Crash', author, contributor: false, assignedTo: '', since, remindedAt, toldAt: undefined, leadAtTarget: false });

describe('waitingSince', () => {
  it('starts at the oldest outside post after our newest one, so a follow-up does not restart the wait', () => {
    assert.equal(waitingSince([outside(0), ours(1), outside(2), outside(5)]), T0 + 2 * HOUR);
  });

  it('is undefined when we spoke last, or only we posted', () => {
    assert.equal(waitingSince([outside(0), ours(1)]), undefined);
    assert.equal(waitingSince([ours(0)]), undefined);
    assert.equal(waitingSince([]), undefined);
  });

  it('reads posts in time order whatever order they come in', () => {
    assert.equal(waitingSince([outside(5), ours(1), outside(0), outside(2)]), T0 + 2 * HOUR);
  });
});

describe('the answer targets', () => {
  it('pins the design table: security 4 h, bug, pull and comment 24 h, feature 72 h; reminded at 75%', () => {
    assert.deepEqual(TARGETS.targetHours, { security: 4, bug: 24, pull: 24, comment: 24, feature: 72 });
    assert.equal(REMIND_SHARE, 0.75);
  });

  it("times each clock by the team's own target, in the reminder text too (T5796)", () => {
    const team = { ...TARGETS, targetHours: { ...TARGETS.targetHours, bug: 8 } };
    const clock: Clock = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'alpha', title: '', author: '', contributor: false, assignedTo: '', since: T0, remindedAt: undefined, toldAt: undefined, leadAtTarget: false };
    assert.equal(isLate(clock, T0 + 8 * HOUR, team), true);
    assert.equal(isLate(clock, T0 + 8 * HOUR, TARGETS), false);
    assert.deepEqual(stepClocks(new Map(), new Set(['acme/app']), [thread(1, [outside(0)])], T0 + 6 * HOUR, team, NOBODY_FIRST).remind.map((one) => one.ref), ['acme/app#1']);
    assert.match(reminderText(clock, T0 + 6 * HOUR, TimeZone.UTC, team, NOBODY_FIRST), /by 11-15 16:00 UTC, its 8 h target/);
  });

  it('is late at its target, not before', () => {
    assert.equal(isLate({ kind: 'security', contributor: false, since: T0 }, T0 + 4 * HOUR - 1, TARGETS), false);
    assert.equal(isLate({ kind: 'security', contributor: false, since: T0 }, T0 + 4 * HOUR, TARGETS), true);
  });
});

describe('the active contributor clock (T5798)', () => {
  const read = new Set(['acme/app']);
  const active = (login: string): boolean => login === 'ada0';

  it("times an active contributor's wait by the shorter of their target and the kind's, and leaves a security report's 4 h", () => {
    assert.equal(targetHoursOf({ kind: 'bug', contributor: true }, TARGETS), 6);
    assert.equal(targetHoursOf({ kind: 'feature', contributor: true }, TARGETS), 6);
    assert.equal(targetHoursOf({ kind: 'security', contributor: true }, TARGETS), 4);
    assert.equal(targetHoursOf({ kind: 'bug', contributor: false }, TARGETS), 24);
  });

  it("wakes the reminder only when the faster clock shortened the target; set to a kind's target it is off for that kind", () => {
    assert.equal(remindWakes({ kind: 'bug', contributor: true }, TARGETS), true);
    assert.equal(remindWakes({ kind: 'security', contributor: true }, TARGETS), false);
    assert.equal(remindWakes({ kind: 'bug', contributor: false }, TARGETS), false);
    const off = { ...TARGETS, activeTargetHours: 24 };
    assert.equal(remindWakes({ kind: 'bug', contributor: true }, off), false);
    assert.equal(targetHoursOf({ kind: 'bug', contributor: true }, off), 24);
  });

  it("marks the clock from the waiting post's author and reminds at 75% of 6 h; an unknown author keeps the kind's target", () => {
    const step = stepClocks(new Map(), read, [thread(1, [outside(0)]), { ...thread(2, [outside(1)]), ref: 'acme/app#2' }], T0 + 4.5 * HOUR, TARGETS, ALPHA_FIRST, active);
    assert.equal(step.clocks.get('acme/app#1')?.contributor, true);
    assert.equal(step.clocks.get('acme/app#2')?.contributor, false);
    assert.deepEqual(step.remind.map((clock) => clock.ref), ['acme/app#1']);
  });

  it("names the active contributor only while their faster clock times the wait", () => {
    const clock: Clock = { ...stepped(T0, 'ada0'), contributor: true };
    assert.match(reminderText(clock, T0 + 18 * HOUR, TimeZone.UTC, { ...TARGETS, activeTargetHours: 24 }, NOBODY_FIRST), /^acme\/app#1 \(bug\) has waited/);
  });

  it('says the active contributor in its reminder', () => {
    const clock: Clock = { ...stepped(T0, 'ada0'), contributor: true };
    assert.match(reminderText(clock, T0 + 4.5 * HOUR, TimeZone.UTC, TARGETS, NOBODY_FIRST), /^acme\/app#1 \(bug, active contributor\) has waited 4 h .+ by 11-15 14:00 UTC, its 6 h target/);
  });

  it("gives the lead's turn a window as long as the faster target, and tells its owner at that target (#1507)", () => {
    const clock: Clock = { ...stepped(T0, 'ada0'), contributor: true, toldAt: T0 + 6 * HOUR };
    assert.equal(leadTurnAt(clock, TARGETS, ALPHA_FIRST), T0 + 12 * HOUR);
    const step = stepClocks(new Map(), read, [thread(1, [outside(0)])], T0 + 6 * HOUR, TARGETS, ALPHA_FIRST, active);
    assert.deepEqual(step.tell.map((told) => [told.ref, told.contributor]), [['acme/app#1', true]]);
  });
});

describe('stepClocks', () => {
  const read = new Set(['acme/app']);

  it('starts a clock on a thread waiting on us, and none on one we answered', () => {
    const step = stepClocks(new Map(), read, [thread(1, [outside(0)]), thread(2, [outside(0), ours(1)])], T0 + HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual([...step.clocks.keys()], ['acme/app#1']);
    assert.deepEqual(step.clocks.get('acme/app#1'), stepped(T0, 'ada0'));
    assert.deepEqual(step.remind, []);
  });

  it('reminds once at 75% of the target, and keeps the reminder while the same wait runs', () => {
    const at = T0 + 18 * HOUR;
    const first = stepClocks(new Map(), read, [thread(1, [outside(0)])], at, TARGETS, ALPHA_FIRST);
    assert.deepEqual(first.remind.map((clock) => clock.ref), ['acme/app#1']);
    assert.equal(first.clocks.get('acme/app#1')?.remindedAt, at);
    const second = stepClocks(first.clocks, read, [thread(1, [outside(0), outside(19)])], at + HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(second.remind, []);
    assert.equal(second.clocks.get('acme/app#1')?.remindedAt, at);
  });

  it('does not remind before 75%', () => {
    assert.deepEqual(stepClocks(new Map(), read, [thread(1, [outside(0)])], T0 + 18 * HOUR - 1, TARGETS, ALPHA_FIRST).remind, []);
  });

  it('tells a session owner GH-LATE once at the target, keeps it while the same wait runs, and tells again for a fresh wait (#1507)', () => {
    const before = stepClocks(new Map(), read, [thread(1, [outside(0)])], T0 + 18 * HOUR, TARGETS, ALPHA_FIRST).clocks;
    assert.deepEqual(stepClocks(before, read, [thread(1, [outside(0)])], T0 + 24 * HOUR - 1, TARGETS, ALPHA_FIRST).tell, []);
    const late = stepClocks(before, read, [thread(1, [outside(0)])], T0 + 24 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(late.tell.map((clock) => clock.ref), ['acme/app#1']);
    assert.equal(late.clocks.get('acme/app#1')?.toldAt, T0 + 24 * HOUR);
    const again = stepClocks(late.clocks, read, [thread(1, [outside(0), outside(25)])], T0 + 26 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(again.tell, []);
    assert.equal(again.clocks.get('acme/app#1')?.toldAt, T0 + 24 * HOUR);
    const fresh = stepClocks(late.clocks, read, [thread(1, [outside(0), ours(27), outside(28)])], T0 + 52 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(fresh.tell.map((clock) => clock.toldAt), [T0 + 52 * HOUR]);
  });

  it('tells GH-LATE alone, no reminder too, to an owner first read past its target', () => {
    const step = stepClocks(new Map(), read, [thread(1, [outside(0)])], T0 + 30 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual([step.remind.length, step.tell.length], [0, 1]);
  });

  it('tells nothing to an owner the lead is told about first: off the team, or the lead itself', () => {
    const step = stepClocks(new Map(), read, [thread(1, [outside(0)])], T0 + 30 * HOUR, TARGETS, NOBODY_FIRST);
    assert.deepEqual(step.tell, []);
    assert.equal(step.clocks.get('acme/app#1')?.toldAt, undefined);
  });

  it('leaves a clock the lead has already to the lead: no line to its owner, and its turn kept while the same wait runs (#1507)', () => {
    const before = parseClocks(`{"v":2,"clocks":[{"tracker":"github","repo":"acme/app","ref":"acme/app#1","kind":"bug","owner":"alpha","title":"Crash","author":"ada0","assignedTo":"","since":${T0}}]}`);
    const step = stepClocks(before, read, [thread(1, [outside(0)])], T0 + 30 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual([step.remind, step.tell], [[], []]);
    const later = stepClocks(parseClocks(formatClocks(step.clocks)), read, [thread(1, [outside(0)])], T0 + 31 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual([later.remind, later.tell], [[], []]);
    const clock = later.clocks.get('acme/app#1');
    assert.ok(clock !== undefined);
    assert.equal(leadTurnAt(clock, TARGETS, ALPHA_FIRST), T0 + 24 * HOUR);
    const fresh = stepClocks(later.clocks, read, [thread(1, [outside(0), ours(32), outside(33)])], T0 + 34 * HOUR, TARGETS, ALPHA_FIRST);
    assert.equal(fresh.clocks.get('acme/app#1')?.leadAtTarget, false, 'a fresh wait starts afresh');
    const taken = stepClocks(later.clocks, read, [{ ...thread(1, [outside(0)]), owner: 'bravo' }], T0 + 34 * HOUR, TARGETS, (owner) => owner === 'bravo');
    assert.deepEqual(taken.tell.map((told) => [told.owner, told.leadAtTarget]), [['bravo', false]], 'a new owner gets its own window');
  });

  it('tells the owner of an older format clock not yet past its target first, a repository not read included (#1507)', () => {
    const file = `{"v":1,"clocks":[{"repo":"acme/app","ref":"acme/app#1","kind":"bug","owner":"alpha","since":${T0}},{"repo":"acme/docs","ref":"acme/docs#3","kind":"bug","owner":"alpha","since":${T0}}]}`;
    const step = stepClocks(parseClocks(file), read, [thread(1, [outside(0)])], T0 + 20 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual([...step.clocks.values()].map((clock) => clock.leadAtTarget), [false, false]);
    const late = stepClocks(step.clocks, read, [thread(1, [outside(0)])], T0 + 24 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(late.tell.map((clock) => clock.ref), ['acme/app#1']);
  });

  it('tells a new owner who takes the thread over mid-wait afresh, as the old owner was the one told', () => {
    const before: ReadonlyMap<string, Clock> = new Map([['acme/app#1', { ...stepped(T0, 'ada0', T0 + 18 * HOUR), owner: 'bravo', toldAt: T0 + 24 * HOUR }]]);
    const step = stepClocks(before, read, [thread(1, [outside(0)])], T0 + 30 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(step.tell.map((clock) => [clock.owner, clock.toldAt]), [['alpha', T0 + 30 * HOUR]]);
    assert.equal(step.clocks.get('acme/app#1')?.since, T0);
  });

  it('starts afresh, reminder, told time and assignee cleared, once we answered and the outsider posts again (#1507)', () => {
    const before: ReadonlyMap<string, Clock> = new Map([['acme/app#1', { ...stepped(T0, 'ada0', T0 + 18 * HOUR), toldAt: T0 + 24 * HOUR, assignedTo: 'bravo' }]]);
    const step = stepClocks(before, read, [thread(1, [outside(0), ours(20), outside(21)])], T0 + 22 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual(step.clocks.get('acme/app#1'), stepped(T0 + 21 * HOUR, 'ada21'), 'the new wait goes back to the routing, its author the new one');
  });

  it('keeps the assignee while the same wait runs, a follow-up post too (T5797)', () => {
    const before: ReadonlyMap<string, Clock> = new Map([['acme/app#1', { ...stepped(T0, 'ada0'), assignedTo: 'bravo' }]]);
    const step = stepClocks(before, read, [thread(1, [outside(0), outside(2)])], T0 + 3 * HOUR, TARGETS, ALPHA_FIRST);
    assert.equal(step.clocks.get('acme/app#1')?.assignedTo, 'bravo');
  });

  it("tells the session a wait is assigned to at the target, in place of the routed owner, and the lead only after its window (#1507)", () => {
    const team = ownerFirstOf(['lead', 'alpha', 'bravo'], 'lead');
    const before: ReadonlyMap<string, Clock> = new Map([['acme/app#1', { ...stepped(T0, 'ada0', T0 + 18 * HOUR), assignedTo: 'bravo' }]]);
    assert.deepEqual(stepClocks(before, read, [thread(1, [outside(0)])], T0 + 24 * HOUR - 1, TARGETS, team).tell, [], 'not before the target');
    const late = stepClocks(before, read, [thread(1, [outside(0)])], T0 + 24 * HOUR, TARGETS, team);
    assert.deepEqual(late.tell.map((clock) => [firstToldOf(clock, team), clock.toldAt]), [['bravo', T0 + 24 * HOUR]]);
    const clock = late.clocks.get('acme/app#1');
    assert.ok(clock !== undefined);
    assert.equal(leadTurnAt(clock, TARGETS, team), T0 + 48 * HOUR, "the lead's turn a window after the assigned session was told");
    const routed = stepClocks(late.clocks, read, [{ ...thread(1, [outside(0)]), owner: 'lead' }], T0 + 25 * HOUR, TARGETS, team);
    assert.deepEqual([routed.tell, routed.clocks.get('acme/app#1')?.toldAt], [[], T0 + 24 * HOUR], 'a new routed owner under the same assignment: nothing told twice');
  });

  it('leaves the routed owner told first when the wait is assigned to the lead or off the team (#1507)', () => {
    const team = ownerFirstOf(['lead', 'alpha', 'bravo'], 'lead');
    assert.equal(firstToldOf({ owner: 'alpha', assignedTo: 'bravo' }, team), 'bravo');
    assert.equal(firstToldOf({ owner: 'lead', assignedTo: 'bravo' }, team), 'bravo');
    assert.equal(firstToldOf({ owner: 'alpha', assignedTo: 'lead' }, team), 'alpha');
    assert.equal(firstToldOf({ owner: 'alpha', assignedTo: 'web' }, team), 'alpha');
    assert.equal(firstToldOf({ owner: 'alpha', assignedTo: '' }, team), 'alpha');
    assert.equal(firstToldOf({ owner: 'lead', assignedTo: 'web' }, team), undefined);
    assert.equal(leadTurnAt({ ...stepped(T0, 'ada0'), owner: 'lead', assignedTo: 'web' }, TARGETS, team), T0 + 24 * HOUR, 'no session told first: the lead at the target');
  });

  it('stops the clock of a thread answered, closed or gone from a repository read, and keeps those of one not read', () => {
    const clock = (ref: string): Clock => ({ ...stepped(T0, 'ada0'), repo: ref.slice(0, ref.indexOf('#')), ref });
    const before = new Map([['acme/app#1', clock('acme/app#1')], ['acme/app#2', clock('acme/app#2')], ['acme/docs#3', clock('acme/docs#3')]]);
    const step = stepClocks(before, read, [thread(1, [outside(0), ours(1)])], T0 + 2 * HOUR, TARGETS, ALPHA_FIRST);
    assert.deepEqual([...step.clocks.keys()], ['acme/docs#3']);
  });
});

describe("the lead's turn (#1507)", () => {
  const clock = (kind: Thread['kind'], toldAt: number | undefined, owner = 'alpha'): Clock => ({ ...stepped(T0, 'ada0'), kind, owner, toldAt });

  it('comes a second window after the owner was told, as long as the target and at most 24 h', () => {
    assert.equal(leadTurnAt(clock('security', T0 + 4 * HOUR), TARGETS, ALPHA_FIRST), T0 + 8 * HOUR);
    assert.equal(leadTurnAt(clock('bug', T0 + 24 * HOUR), TARGETS, ALPHA_FIRST), T0 + 48 * HOUR);
    assert.equal(leadTurnAt(clock('feature', T0 + 72 * HOUR), TARGETS, ALPHA_FIRST), T0 + 96 * HOUR);
  });

  it("follows the team's own target, the window too", () => {
    assert.equal(leadTurnAt(clock('bug', undefined), { ...TARGETS, targetHours: { ...TARGETS.targetHours, bug: 8 } }, ALPHA_FIRST), T0 + 16 * HOUR);
  });

  it('counts the window from when the owner was told, so a late sync gives the owner the whole window', () => {
    assert.equal(leadTurnAt(clock('bug', T0 + 30 * HOUR), TARGETS, ALPHA_FIRST), T0 + 54 * HOUR);
  });

  it('counts it from the target while the owner is not told yet', () => {
    assert.equal(leadTurnAt(clock('bug', undefined), TARGETS, ALPHA_FIRST), T0 + 48 * HOUR);
  });

  it('comes at the target for a clock the lead has already', () => {
    assert.equal(leadTurnAt({ ...clock('bug', undefined), leadAtTarget: true }, TARGETS, ALPHA_FIRST), T0 + 24 * HOUR);
  });

  it('comes at the target when the owner is no session told first', () => {
    assert.equal(leadTurnAt(clock('bug', undefined, 'web'), TARGETS, ALPHA_FIRST), T0 + 24 * HOUR);
    assert.equal(leadTurnAt(clock('security', undefined, 'alpha'), TARGETS, NOBODY_FIRST), T0 + 4 * HOUR);
  });

  it('tells first every session of the team but the lead', () => {
    const first = ownerFirstOf(['lead', 'alpha', 'bravo'], 'lead');
    assert.deepEqual(['lead', 'alpha', 'bravo', 'web'].map(first), [false, true, true, false]);
  });
});

describe('pullThread', () => {
  it("keeps the title's own words, what it does not draw made a space", () => {
    const opened = new Date(T0).toISOString();
    const pull: HostPull = {
      repo: 'acme/web',
      number: 5,
      title: outsideText('Fix\u200blogin'),
      url: 'https://github.com/acme/web/pull/5',
      state: 'open',
      draft: false,
      createdAt: opened,
      updatedAt: opened,
      mergedAt: undefined,
      closedAt: undefined,
      authorAssociation: 'NONE',
      author: 'ada',
      authorKind: 'User',
      posts: [],
      head: outsideText('patch-1'),
      fork: true,
      mergeable: 'mergeable',
      checks: 'none',
      review: 'none',
      failedJobs: [],
      closes: [],
    };
    assert.deepEqual(pullThread('github', pull, 'gh:acme/web#5', 'alpha', BY_TIE), {
      tracker: 'github',
      repo: 'acme/web',
      ref: 'gh:acme/web#5',
      kind: 'pull',
      owner: 'alpha',
      title: 'Fix login',
      posts: [{ at: T0, ours: false, login: 'ada' }],
    });
  });
});

describe('issueThread', () => {
  const at = (hours: number): string => new Date(T0 + hours * HOUR).toISOString();

  it('reads the opening post and the comments, ours by tie, a bot left out', () => {
    const issue = testHostIssue(4, {
      authorAssociation: 'NONE',
      createdAt: at(0),
      comments: [
        { at: at(1), login: 'maintainer', authorAssociation: 'MEMBER', authorKind: 'User' },
        { at: at(2), login: 'ci-bot', authorAssociation: 'NONE', authorKind: 'Bot' },
        { at: at(3), login: 'ada', authorAssociation: 'CONTRIBUTOR', authorKind: 'User' },
      ],
    });
    assert.deepEqual(issueThread('github', issue, 'gh:acme/web#4', 'alpha', false, BY_TIE), {
      tracker: 'github',
      repo: 'acme/web',
      ref: 'gh:acme/web#4',
      kind: 'feature',
      owner: 'alpha',
      title: 'Issue 4',
      posts: [
        { at: T0, ours: false, login: issue.author },
        { at: T0 + HOUR, ours: true, login: 'maintainer' },
        { at: T0 + 3 * HOUR, ours: false, login: 'ada' },
      ],
    });
  });

  it('names the kind by label, security before bug, else comment on a held thread, else feature', () => {
    const kind = (labels: readonly string[], held: boolean): string | undefined => issueThread('github', testHostIssue(1, { labels }), 'r', 'alpha', held, BY_TIE)?.kind;
    assert.equal(kind(['Bug', 'Security'], false), 'security');
    assert.equal(kind(['BUG'], true), 'bug');
    assert.equal(kind([], true), 'comment');
    assert.equal(kind(['enhancement'], false), 'feature');
  });

  it('gives no thread for a closed issue', () => {
    assert.equal(issueThread('github', testHostIssue(1, { state: 'closed' }), 'r', 'alpha', false, BY_TIE), undefined);
  });

  it("takes each post's mark from the tracker alone, whatever its tie, opening post first (T5796)", () => {
    const issue = testHostIssue(4, {
      authorAssociation: 'OWNER',
      author: 'acme',
      createdAt: at(0),
      comments: [{ at: at(1), login: 'jira-user', authorAssociation: '', authorKind: '' }],
    });
    const asked: string[] = [];
    const byLogin: MarkPost = (post) => {
      asked.push(post.login);
      return post.login === 'jira-user' ? 'ours' : 'theirs';
    };
    assert.deepEqual(
      issueThread('jira', issue, 'r', 'alpha', false, byLogin)?.posts.map((post) => post.ours),
      [false, true],
    );
    assert.deepEqual(asked, ['acme', 'jira-user']);
  });
});

describe('the clocks file', () => {
  it("reads a format 1 file, GitHub's clocks file, as GitHub's rows with every clock kept (T5796)", () => {
    const rows = parseClocks('{"v":1,"clocks":[{"repo":"a","ref":"a#1","kind":"bug","owner":"x","since":1,"remindedAt":2}]}');
    assert.deepEqual([...rows.values()], [{ tracker: 'github', repo: 'a', ref: 'a#1', kind: 'bug', owner: 'x', title: '', author: '', contributor: false, assignedTo: '', since: 1, remindedAt: 2, toldAt: undefined, leadAtTarget: true }], 'told no owner: the lead\'s at its target, as it was then (#1507)');
  });

  it('reads back what it wrote, a reminder time too, and reads a damaged file or entry as none', () => {
    const clocks = new Map<string, Clock>([
      ['a#1', { tracker: 'github', repo: 'a', ref: 'a#1', kind: 'security', owner: 'alpha', title: '', author: 'ada', contributor: true, assignedTo: '', since: T0, remindedAt: T0 + HOUR, toldAt: T0 + 4 * HOUR, leadAtTarget: false }],
      ['a#2', { ...{ tracker: 'github', repo: 'a', ref: 'a#2', kind: 'feature', owner: 'bravo', title: '', author: '', contributor: false, assignedTo: '', since: T0, remindedAt: undefined, toldAt: undefined, leadAtTarget: true }, tracker: 'jira', title: 'Ask', assignedTo: 'octocat' }],
    ]);
    assert.deepEqual(parseClocks(formatClocks(clocks)), clocks);
    assert.equal(parseClocks('not json').size, 0);
    assert.equal(parseClocks('{"v":4,"clocks":[{"tracker":"github","repo":"a","ref":"a#2","kind":"bug","owner":"x","title":"","author":"","assignedTo":"","since":1}]}').size, 0);
    assert.deepEqual([...parseClocks('{"v":2,"clocks":[{"repo":"a","ref":"a#1","kind":"bug","owner":"x","since":1}]}').keys()], [], 'a format 2 row naming no tracker is damaged');
    assert.deepEqual([...parseClocks('{"v":1,"clocks":[{"repo":"a","ref":"a#1","kind":"urgent","owner":"x","since":1},{"repo":"a","ref":"a#2","kind":"bug","owner":"x","since":1}]}').keys()], ['a#2']);
  });

  it('says what a read left out: a damaged file, a newer format, and each damaged row (T6504)', () => {
    const stateOf = (text: string): [string, number, number] => {
      const read = readClocks(text);
      return [read.state, read.leftOut, read.clocks.size];
    };
    assert.deepEqual(
      ['not json', '{"v":4,"clocks":[]}', '{"v":0,"clocks":[]}', '{"v":2}', '{"v":2,"clocks":[]}'].map(stateOf),
      [['unreadable', 0, 0], ['newer', 0, 0], ['unreadable', 0, 0], ['unreadable', 0, 0], ['read', 0, 0]],
    );
    assert.deepEqual(stateOf('{"v":1,"clocks":[{"repo":"a","ref":"a#1","kind":"urgent","owner":"x","since":1},{"repo":"a","ref":"a#2","kind":"bug","owner":"x","since":1},7]}'), ['read', 2, 1]);
  });

  it("reads format 2, which told no owner, as the lead's at its target (#1507)", () => {
    const row = '{"tracker":"jira","repo":"a","ref":"a#1","kind":"bug","owner":"x","title":"Ask","author":"ada","assignedTo":"","since":1,"remindedAt":2,"toldAt":3}';
    assert.deepEqual(parseClocks(`{"v":2,"clocks":[${row}]}`).get('a#1'), {
      tracker: 'jira',
      repo: 'a',
      ref: 'a#1',
      kind: 'bug',
      owner: 'x',
      title: 'Ask',
      author: 'ada',
      contributor: false,
      assignedTo: '',
      since: 1,
      remindedAt: 2,
      toldAt: undefined,
      leadAtTarget: true,
    });
  });

  it('writes the pinned fields of its format: a field added to the file raises CLOCK_STATE_FORMAT (#1507)', () => {
    const full = new Map<string, Clock>([['a#1', { ...stepped(T0, 'ada0', T0 + HOUR), toldAt: T0 + 2 * HOUR, leadAtTarget: true }]]);
    assert.equal(CLOCK_STATE_FORMAT, 3);
    assert.deepEqual(fieldPaths(JSON.parse(formatClocks(full))), [
      'clocks[].assignedTo',
      'clocks[].author',
      'clocks[].contributor',
      'clocks[].kind',
      'clocks[].leadAtTarget',
      'clocks[].owner',
      'clocks[].ref',
      'clocks[].remindedAt',
      'clocks[].repo',
      'clocks[].since',
      'clocks[].title',
      'clocks[].toldAt',
      'clocks[].tracker',
      'v',
    ]);
  });
});

describe('answererOf', () => {
  it('is the assigned session, else the routed owner (T5797)', () => {
    assert.equal(answererOf({ owner: 'alpha', assignedTo: '' }), 'alpha');
    assert.equal(answererOf({ owner: 'alpha', assignedTo: 'bravo' }), 'bravo');
  });
});

describe('the texts', () => {
  const zone = TimeZone.UTC;
  const clock: Clock = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'alpha', title: '', author: '', contributor: false, assignedTo: '', since: T0, remindedAt: undefined, toldAt: undefined, leadAtTarget: false };

  it("words the owner's reminder and the lead's GH-LATE line, times zone-marked", () => {
    assert.equal(
      reminderText(clock, T0 + 18 * HOUR, zone, TARGETS, NOBODY_FIRST),
      'gh:acme/web#9 (bug) has waited 18 h for an answer of ours, since 11-15 08:00 UTC; answer it in words in its thread by 11-16 08:00 UTC, its 24 h target, or GH-LATE goes to the lead',
    );
    assert.equal(
      reminderText(clock, T0 + 18 * HOUR, zone, TARGETS, ALPHA_FIRST),
      'gh:acme/web#9 (bug) has waited 18 h for an answer of ours, since 11-15 08:00 UTC; answer it in words in its thread by 11-16 08:00 UTC, its 24 h target, or GH-LATE goes to you, and to the lead from 11-17 08:00 UTC',
    );
    assert.equal(
      toldText({ ...clock, toldAt: T0 + 24 * HOUR }, T0 + 24 * HOUR, zone, TARGETS, ALPHA_FIRST),
      'GH-LATE gh:acme/web#9 (bug) has waited 24 h for an answer of ours since 11-15 08:00 UTC, past its 24 h target: answer it in words in its thread by 11-17 08:00 UTC, or it goes to the lead',
    );
    assert.equal(
      lateText({ ...clock, toldAt: T0 + 24 * HOUR }, T0 + 48 * HOUR, zone, TARGETS, ALPHA_FIRST),
      'GH-LATE gh:acme/web#9 (bug, alpha) has waited 48 h for an answer of ours since 11-15 08:00 UTC, past its 24 h target; alpha was told at 11-16 08:00 UTC: have alpha answer it in its thread',
    );
    assert.equal(
      lateText(clock, T0 + 25 * HOUR, zone, TARGETS, NOBODY_FIRST),
      'GH-LATE gh:acme/web#9 (bug, alpha) has waited 25 h for an answer of ours since 11-15 08:00 UTC, past its 24 h target: have alpha answer it in its thread',
    );
  });

  it("names the assigned session in the lead's GH-LATE line, not the routed owner (T5797)", () => {
    const assigned: Clock = { ...clock, assignedTo: 'bravo' };
    assert.match(lateText(assigned, T0 + 25 * HOUR, zone, TARGETS, NOBODY_FIRST), /\(bug, bravo\).*have bravo answer it/);
    assert.match(lateGroupText([assigned, { ...assigned, ref: 'gh:acme/web#10' }], T0 + 25 * HOUR, zone, TARGETS, NOBODY_FIRST), /#9 \(bug, bravo, 25 h\)/);
  });

  it('tells the assigned session in its reminder that GH-LATE comes to it first, and names it to the lead (#1507)', () => {
    const team = ownerFirstOf(['lead', 'alpha', 'bravo'], 'lead');
    const assigned: Clock = { ...clock, owner: 'lead', assignedTo: 'bravo' };
    assert.match(reminderText(assigned, T0 + 18 * HOUR, zone, TARGETS, team), /, or GH-LATE goes to you, and to the lead from 11-17 08:00 UTC$/);
    assert.match(reminderText({ ...clock, assignedTo: 'lead' }, T0 + 18 * HOUR, zone, TARGETS, team), /, or GH-LATE goes to alpha, and to the lead from 11-17 08:00 UTC$/);
    assert.match(
      lateText({ ...assigned, toldAt: T0 + 24 * HOUR }, T0 + 48 * HOUR, zone, TARGETS, team),
      /\(bug, bravo\) has waited 48 h .+; bravo was told at 11-16 08:00 UTC: have bravo answer it in its thread$/,
    );
  });

  it('words one thread as its own line, and several as one line with the count and the first few refs (#1475)', () => {
    const at = (n: number, since: number, kind: Clock['kind'] = 'bug', owner = 'alpha'): Clock => ({ ...clock, ref: `gh:acme/web#${n}`, since, kind, owner });
    assert.equal(remindersText([clock], T0 + 18 * HOUR, zone, TARGETS, ALPHA_FIRST), reminderText(clock, T0 + 18 * HOUR, zone, TARGETS, ALPHA_FIRST));
    assert.equal(toldsText([clock], T0 + 24 * HOUR, zone, TARGETS, ALPHA_FIRST), toldText(clock, T0 + 24 * HOUR, zone, TARGETS, ALPHA_FIRST));
    assert.equal(lateGroupText([clock], T0 + 25 * HOUR, zone, TARGETS, NOBODY_FIRST), lateText(clock, T0 + 25 * HOUR, zone, TARGETS, NOBODY_FIRST));
    // Due first leads the reminder: the security thread's 4 h target falls before the older bug's 24 h one.
    const due = [at(1, T0), at(2, T0 + HOUR), at(3, T0 + 15 * HOUR, 'security'), at(4, T0 + 2 * HOUR), at(5, T0 + 3 * HOUR, 'feature')];
    assert.equal(
      remindersText(due, T0 + 18 * HOUR, zone, TARGETS, NOBODY_FIRST),
      '5 threads wait for an answer of ours: gh:acme/web#3 (security, by 11-16 03:00 UTC), gh:acme/web#1 (bug, by 11-16 08:00 UTC), gh:acme/web#2 (bug, by 11-16 09:00 UTC) and 2 more; answer each in words in its thread by its target, or GH-LATE goes to the lead',
    );
    assert.match(remindersText(due, T0 + 18 * HOUR, zone, TARGETS, ALPHA_FIRST), /; answer each in words in its thread by its target, or GH-LATE goes to you, and to the lead a second window later$/);
    // Told first by when each goes to the lead (#1507): the security thread's 4 h window ends before the bugs' 24 h ones.
    const told = [at(1, T0), at(3, T0 + 15 * HOUR, 'security'), at(2, T0 + HOUR)].map((late) => ({ ...late, toldAt: T0 + 24 * HOUR }));
    assert.equal(
      toldsText(told, T0 + 24 * HOUR, zone, TARGETS, ALPHA_FIRST),
      'GH-LATE 3 threads waited past their answer target for an answer of ours: gh:acme/web#3 (security, by 11-16 12:00 UTC), gh:acme/web#1 (bug, by 11-17 08:00 UTC), gh:acme/web#2 (bug, by 11-17 08:00 UTC); answer each in words in its thread by then, or it goes to the lead',
    );
    const late = [at(7, T0 + HOUR, 'bug', 'bravo'), at(6, T0), at(8, T0 + 2 * HOUR)];
    assert.equal(
      lateGroupText(late, T0 + 30 * HOUR, zone, TARGETS, NOBODY_FIRST),
      'GH-LATE 3 threads waited past their answer target for an answer of ours, oldest first: gh:acme/web#6 (bug, alpha, 30 h), gh:acme/web#7 (bug, bravo, 29 h), gh:acme/web#8 (bug, alpha, 28 h): have their owners answer them in their threads',
    );
  });
});
