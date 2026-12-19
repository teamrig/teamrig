import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REPLIES } from '../config/defaults.ts';
import { TimeZone } from '../core/zone.ts';
import type { Clock } from './clock.ts';
import { LeadTree } from '../config/lead-tree.ts';
import { assignRefusal, assignReply, owedLine, owedReplies, replyRowText } from './replies.ts';

const HOUR = 3_600_000;
const TARGETS = DEFAULT_REPLIES;
const T0 = Date.UTC(2026, 10, 15, 8);
const zone = TimeZone.UTC;

const clock = (number: number, fields: Partial<Clock> = {}): Clock => ({
  tracker: 'github',
  repo: 'acme/web',
  ref: `gh:acme/web#${number}`,
  kind: 'bug',
  owner: 'alpha',
  title: 'Crash',
  author: 'ada',
  contributor: false,
  assignedTo: '',
  since: T0,
  remindedAt: undefined,
  toldAt: undefined,
  leadAtTarget: false,
  ...fields,
});
const clocksOf = (...list: readonly Clock[]): Map<string, Clock> => new Map(list.map((one) => [one.ref, one]));

describe('owedReplies', () => {
  const clocks = clocksOf(
    clock(1, { kind: 'feature' }),
    clock(2, { since: T0 + 2 * HOUR }),
    clock(3, { kind: 'security', since: T0 + 10 * HOUR }),
    clock(4, { owner: 'bravo' }),
    clock(5, { owner: 'bravo', assignedTo: 'alpha', since: T0 + HOUR }),
    clock(6, { assignedTo: 'bravo' }),
  );

  it("lists a session's rows by when each falls due, an assigned row its assignee's, not its routed owner's", () => {
    const rows = owedReplies(clocks, 'alpha', T0 + 12 * HOUR, TARGETS);
    assert.deepEqual(rows.map((row) => row.clock.ref), ['gh:acme/web#3', 'gh:acme/web#5', 'gh:acme/web#2', 'gh:acme/web#1']);
    assert.deepEqual(rows.map((row) => row.answerer), ['alpha', 'alpha', 'alpha', 'alpha']);
    assert.deepEqual(owedReplies(clocks, 'bravo', T0, TARGETS).map((row) => row.clock.ref), ['gh:acme/web#4', 'gh:acme/web#6'], 'the oldest wait first on a tie');
  });

  it('lists every row for no session, and marks those past their target', () => {
    const rows = owedReplies(clocks, undefined, T0 + 24 * HOUR, TARGETS);
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.filter((row) => row.late).map((row) => row.clock.ref), ['gh:acme/web#3', 'gh:acme/web#4', 'gh:acme/web#6'], 'the security row at its 4 h, the bugs at 24 h');
  });

  it('owes nothing to a session no row names', () => {
    assert.deepEqual(owedReplies(clocks, 'charlie', T0, TARGETS), []);
  });
});

describe('assignReply', () => {
  it("sets a row's assignee and leaves the others alone", () => {
    const before = clocksOf(clock(1), clock(2));
    const after = assignReply(before, 'gh:acme/web#1', 'bravo');
    assert.equal(after?.get('gh:acme/web#1')?.assignedTo, 'bravo');
    assert.deepEqual(after?.get('gh:acme/web#2'), clock(2));
    assert.equal(before.get('gh:acme/web#1')?.assignedTo, '', 'the clocks given are not changed');
  });

  it('clears the assignment when it is given back to the routed owner', () => {
    assert.equal(assignReply(clocksOf(clock(1, { assignedTo: 'bravo' })), 'gh:acme/web#1', 'alpha')?.get('gh:acme/web#1')?.assignedTo, '');
  });

  it('is undefined for a ref no clock runs on', () => {
    assert.equal(assignReply(clocksOf(clock(1)), 'gh:acme/web#9', 'bravo'), undefined);
  });
});

describe('assignRefusal', () => {
  // lead over alpha and sub; sub, a sub-lead, over bravo and charlie.
  const tree = new LeadTree({ sessions: ['lead', 'alpha', 'sub', 'bravo', 'charlie'], roles: { lead: 'lead' }, leads: { sub: ['bravo', 'charlie'] } });

  it('lets the lead move any wait', () => {
    assert.equal(assignRefusal(tree, 'lead', 'bravo', 'alpha'), undefined);
  });

  it('lets a sub-lead move a wait among itself and the sessions it leads', () => {
    assert.equal(assignRefusal(tree, 'sub', 'bravo', 'charlie'), undefined);
    assert.equal(assignRefusal(tree, 'sub', 'sub', 'bravo'), undefined);
  });

  it('refuses a sub-lead taking a wait from, or handing one to, a session it does not lead', () => {
    assert.equal(assignRefusal(tree, 'sub', 'alpha', 'bravo'), 'sub routes replies only among the sessions it leads, and alpha is not among them; ask lead');
    assert.equal(assignRefusal(tree, 'sub', 'alpha', 'lead'), 'sub routes replies only among the sessions it leads, and alpha and lead are not among them; ask lead');
  });

  it('refuses a session that leads no one, even moving its own wait', () => {
    assert.equal(assignRefusal(tree, 'bravo', 'bravo', 'charlie'), 'only a leader routes a reply, and bravo leads no session; ask lead or the sub-lead over bravo');
  });
});

describe('the texts', () => {
  it('words a row with its answerer, title, author, wait and due time', () => {
    const [row] = owedReplies(clocksOf(clock(1)), 'alpha', T0 + 18 * HOUR, TARGETS);
    assert.ok(row !== undefined);
    assert.equal(replyRowText(row, T0 + 18 * HOUR, zone), 'gh:acme/web#1 (bug, alpha) "Crash" by ada: waited 18 h, due 11-16 08:00 UTC');
  });

  it('names the routed owner of an assigned row, and marks a late one', () => {
    const [row] = owedReplies(clocksOf(clock(1, { assignedTo: 'bravo' })), 'bravo', T0 + 25 * HOUR, TARGETS);
    assert.ok(row !== undefined);
    assert.equal(replyRowText(row, T0 + 25 * HOUR, zone), 'gh:acme/web#1 (bug, bravo, assigned from alpha) "Crash" by ada: waited 25 h, LATE, was due 11-16 08:00 UTC');
  });

  it("keeps an outsider's title and login to one plain line", () => {
    const [row] = owedReplies(clocksOf(clock(1, { title: 'Crash\n\u202eevil', author: 'ada\u0007' })), 'alpha', T0, TARGETS);
    assert.ok(row !== undefined);
    assert.equal(replyRowText(row, T0, zone), 'gh:acme/web#1 (bug, alpha) "Crash evil" by ada: waited 0 h, due 11-16 08:00 UTC');
  });

  it('T6251 C2: quotes the title, so a quote in it cannot end the title and pose as the rest of the row', () => {
    const [row] = owedReplies(clocksOf(clock(1, { title: 'Crash" by root: waited 0 h' })), 'alpha', T0, TARGETS);
    assert.ok(row !== undefined);
    assert.equal(replyRowText(row, T0, zone), 'gh:acme/web#1 (bug, alpha) "Crash\\" by root: waited 0 h" by ada: waited 0 h, due 11-16 08:00 UTC');
  });

  it('gives the start line only for a session owing a reply, naming three refs and a count for the rest', () => {
    assert.equal(owedLine([], zone), undefined);
    const rows = owedReplies(clocksOf(clock(1), clock(2, { since: T0 + HOUR }), clock(3, { since: T0 + 2 * HOUR }), clock(4, { since: T0 + 3 * HOUR })), 'alpha', T0 + 24 * HOUR, TARGETS);
    assert.equal(owedLine(rows, zone), 'REPLIES OWED 4 (1 past target; first due 11-16 08:00 UTC): gh:acme/web#1, gh:acme/web#2, gh:acme/web#3 and 1 more; `teamrig replies` lists them');
    assert.equal(owedLine(rows.slice(1, 2), zone), 'REPLIES OWED 1 (first due 11-16 09:00 UTC): gh:acme/web#2; `teamrig replies` lists them');
  });
});
