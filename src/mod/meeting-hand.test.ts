import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MEETING_RECHECK_MS,
  MEETING_TICK_MS,
  MeetingHand,
  TOAST_MAX_MS,
  clashButtons,
  clashLine,
  meetingCliArgv,
  parseMeetingDueAnswer,
  sameClash,
  type MeetingClash,
  type MeetingDueAnswer,
  type MeetingHandHost,
  type MeetingRun,
} from './meeting-hand.ts';

const TAB = '0123abcd-0000-4000-8000-0000000000a1';
const MEETINGS = '/kit/teams/app/state/meetings.jsonl';
const AT = 1_060_000;
const NOTICE = { id: 'M1', stage: 'start', title: 'teamrig meeting M1 now', text: 'alpha: the release plan (30 min). Start: teamrig meeting start M1', stayMs: null };
const MISSED = { id: 'M2', stage: 'missed', title: 'teamrig meeting M2 missed', text: 'alpha: the release plan has not started. Start: teamrig meeting start M2, or move or drop it', stayMs: 86_400_000 };
const WAIT: MeetingDueAnswer = { kind: 'due', notices: [], clash: null, watch: [MEETINGS], recheckAt: AT };
const SENT: MeetingDueAnswer = { kind: 'due', notices: [NOTICE], clash: null, watch: [MEETINGS], recheckAt: null };
/** M2 due at its slot while the daily meeting is on, read by the lead's tab: it may move M2 and switch. */
const CLASH: MeetingClash = {
  id: 'M2',
  about: 'the release plan',
  onNow: ['the daily meeting'],
  session: 'lead',
  canMove: true,
  switchable: true,
  held: null,
};
const CLASHING: MeetingDueAnswer = { ...WAIT, clash: CLASH };

function run(answer: MeetingDueAnswer): MeetingRun {
  return { exitCode: 0, stdout: `${JSON.stringify(answer)}\n` };
}

/** Claude Code as the mod sees it: the tab, the CLI's answers in turn (the last repeats), and the meetings file. */
class FakeHost implements MeetingHandHost {
  time = 1_000_000;
  answers: MeetingRun[] = [run(WAIT)];
  fileTime: number | undefined = 5;
  readonly calls: { readonly stdin: unknown; readonly env: Readonly<Record<string, string>>; readonly cwd: string }[] = [];
  readonly toasts: { readonly text: string; readonly stayMs: number | null }[] = [];
  redraws = 0;
  readonly acted: string[] = [];
  actAnswer: () => Promise<string> = async () => 'teamrig meeting move: done';

  async sessionId(): Promise<string> {
    return TAB;
  }

  async cwd(): Promise<string> {
    return '/work/app/src';
  }

  async root(): Promise<string> {
    return '/work/app';
  }

  async cli(stdin: string, env: Readonly<Record<string, string>>, cwd: string): Promise<MeetingRun> {
    this.calls.push({ stdin: JSON.parse(stdin), env, cwd });
    const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
    assert.ok(next !== undefined, 'the test set an answer');
    return next;
  }

  async changedAt(path: string): Promise<number | undefined> {
    assert.equal(path, MEETINGS);
    return this.fileTime;
  }

  toast(text: string, stayMs: number | null): void {
    this.toasts.push({ text, stayMs });
  }

  changed(): void {
    this.redraws += 1;
  }

  async act(args: string): Promise<string> {
    this.acted.push(args);
    return this.actAnswer();
  }

  now(): number {
    return this.time;
  }
}

/** A hand past its first two asks: the CLI named the meetings file and its change time is taken. */
async function settled(host: FakeHost): Promise<MeetingHand> {
  const hand = new MeetingHand(host);
  assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: AT });
  assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: AT });
  assert.deepEqual(await hand.tick(), { kind: 'quiet' });
  return hand;
}

describe('meetingCliArgv', () => {
  it("runs the plugin's CLI as hook meeting-due", () => {
    assert.deepEqual(meetingCliArgv('/plugins/teamrig'), ['node', '/plugins/teamrig/dist/cli/main.js', 'hook', 'meeting-due']);
  });
});

describe('parseMeetingDueAnswer', () => {
  it('reads each answer the CLI gives', () => {
    assert.deepEqual(parseMeetingDueAnswer(JSON.stringify(SENT)), SENT);
    assert.deepEqual(parseMeetingDueAnswer('{"kind":"off","why":"not in a team"}'), { kind: 'off', why: 'not in a team' });
  });

  it('takes nothing else', () => {
    assert.equal(parseMeetingDueAnswer('not json'), undefined);
    assert.equal(parseMeetingDueAnswer('{"kind":"due","notices":[{"id":"M1"}],"watch":[],"recheckAt":null}'), undefined);
    assert.equal(parseMeetingDueAnswer('{"kind":"due","notices":[],"watch":[],"recheckAt":"soon"}'), undefined);
    assert.equal(parseMeetingDueAnswer('[]'), undefined);
    assert.equal(parseMeetingDueAnswer(JSON.stringify({ ...SENT, notices: [{ ...NOTICE, stayMs: 'long' }] })), undefined);
    assert.equal(parseMeetingDueAnswer(JSON.stringify({ ...SENT, notices: [{ ...NOTICE, stayMs: 0 }] })), undefined);
    assert.equal(parseMeetingDueAnswer(JSON.stringify({ ...SENT, notices: [{ ...NOTICE, stage: 3 }] })), undefined);
  });

  it("reads an older CLI's notice, with no stage or stay, as one at the slot that keeps the default time", () => {
    const old = { kind: 'due', notices: [{ id: 'M1', title: NOTICE.title, text: NOTICE.text }], watch: [], recheckAt: null };
    assert.deepEqual(parseMeetingDueAnswer(JSON.stringify(old)), { ...old, notices: [NOTICE], clash: null });
  });

  it('reads the clash the CLI names, and takes no malformed one (T6141)', () => {
    assert.deepEqual(parseMeetingDueAnswer(JSON.stringify(CLASHING)), CLASHING);
    const held = { ...CLASH, switchable: false, held: 'the daily meeting: teamrig meeting end' };
    assert.deepEqual(parseMeetingDueAnswer(JSON.stringify({ ...WAIT, clash: held })), { ...WAIT, clash: held });
    for (const clash of [{ ...CLASH, onNow: 'the daily meeting' }, { ...CLASH, canMove: 'yes' }, { ...CLASH, held: 3 }, { ...CLASH, session: undefined }, 'M2']) {
      assert.equal(parseMeetingDueAnswer(JSON.stringify({ ...WAIT, clash })), undefined, JSON.stringify(clash));
    }
  });
});

describe('the clash band (T6141)', () => {
  it('names the meeting due and the one on, with Remind in 5, 15 and 30 minutes and the switch, each as the tab session', () => {
    assert.equal(clashLine(CLASH), 'Meeting M2 (the release plan) is due, but the daily meeting is on.');
    assert.deepEqual(clashButtons(CLASH), [
      { key: 'meeting-remind-5', label: 'Remind in 5m', args: 'meeting move M2 --in 5 --session lead' },
      { key: 'meeting-remind-15', label: 'Remind in 15m', args: 'meeting move M2 --in 15 --session lead' },
      { key: 'meeting-remind-30', label: 'Remind in 30m', args: 'meeting move M2 --in 30 --session lead' },
      { key: 'meeting-switch', label: 'End the daily meeting, start M2', args: 'meeting start M2 --switch --session lead' },
    ]);
  });

  it('offers no switch a tab cannot make, and names who ends the meeting on', () => {
    const held = { ...CLASH, onNow: ['M1 (alpha)', 'the daily meeting of bravo'], switchable: false, held: 'M1 (alpha): teamrig meeting end M1' };
    assert.deepEqual(
      clashButtons(held).map((button) => button.key),
      ['meeting-remind-5', 'meeting-remind-15', 'meeting-remind-30'],
    );
    assert.equal(clashLine(held), 'Meeting M2 (the release plan) is due, but M1 (alpha), the daily meeting of bravo is on. Ends only by: M1 (alpha): teamrig meeting end M1.');
  });

  it('offers no button to a tab that may neither move nor switch, and says whose tab does', () => {
    const neither = { ...CLASH, session: 'bravo', canMove: false, switchable: false, held: 'the daily meeting: teamrig meeting end' };
    assert.deepEqual(clashButtons(neither), []);
    assert.match(clashLine(neither), /The lead's tab, or the tab of the session it meets, moves or switches it\. Ends only by: the daily meeting: teamrig meeting end\.$/);
  });

  it('a switch names the meetings on when more than one is', () => {
    const two = { ...CLASH, onNow: ['M1', 'M3'] };
    assert.equal(clashButtons(two).at(-1)?.label, 'End the meetings on, start M2');
  });

  it('draws two clashes the same only when their line and buttons match', () => {
    assert.equal(sameClash(null, null), true);
    assert.equal(sameClash(null, undefined), false);
    assert.equal(sameClash(CLASH, { ...CLASH }), true);
    assert.equal(sameClash(CLASH, { ...CLASH, session: 'alpha' }), false);
    assert.equal(sameClash(CLASH, { ...CLASH, canMove: false }), false);
    assert.equal(sameClash(CLASH, null), false);
  });
});

describe('MeetingHand', () => {
  it('asks the CLI as the tab, then only once the meetings file changed', async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    assert.deepEqual(host.calls[0], { stdin: { session_id: TAB, cwd: '/work/app/src' }, env: { CLAUDE_CODE_SESSION_ID: TAB, CLAUDE_PROJECT_DIR: '/work/app' }, cwd: '/work/app/src' });
    host.fileTime = 6;
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: AT });
    assert.equal(host.calls.length, 3);
  });

  it("asks at the meeting's time, and shows each notice the CLI sent as a toast", async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    host.answers = [run(SENT)];
    host.time = AT - 1;
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    host.time = AT;
    assert.deepEqual(await hand.tick(), { kind: 'notified', ids: ['M1'] });
    assert.deepEqual(host.toasts, [{ text: `${NOTICE.title}: ${NOTICE.text}`, stayMs: null }]);
    assert.deepEqual(await hand.tick(), { kind: 'quiet' }, 'with no time named, it waits for a change');
    host.time = AT + MEETING_RECHECK_MS;
    assert.deepEqual(await hand.tick(), { kind: 'notified', ids: ['M1'] }, 'or MEETING_RECHECK_MS on');
  });

  it("keeps a missed meeting's toast up for the time the CLI named, at most the engine's longest", async () => {
    const host = new FakeHost();
    const shortStay = { ...MISSED, id: 'M3', stayMs: 30_000 };
    host.answers = [run({ kind: 'due', notices: [MISSED, shortStay], clash: null, watch: [MEETINGS], recheckAt: null })];
    const hand = new MeetingHand(host);
    assert.deepEqual(await hand.tick(), { kind: 'notified', ids: ['M2', 'M3'] });
    const text = `${MISSED.title}: ${MISSED.text}`;
    assert.deepEqual(host.toasts, [{ text, stayMs: TOAST_MAX_MS }, { text, stayMs: 30_000 }]);
    assert.equal(TOAST_MAX_MS, 60_000);
  });

  it('looks every 30 s, and goes on while a turn runs: it tracks no turns', () => {
    assert.equal(MEETING_TICK_MS, 30_000);
    assert.equal('turnStarted' in MeetingHand.prototype, false);
  });

  it('reports a CLI that is off, fails or answers what it cannot read, and never rejects', async () => {
    const host = new FakeHost();
    host.answers = [run({ kind: 'off', why: 'this tab is not a team session' })];
    const hand = new MeetingHand(host);
    assert.deepEqual(await hand.tick(), { kind: 'off', why: 'this tab is not a team session' });
    host.answers = [{ exitCode: 1, stdout: 'boom' }];
    host.time += MEETING_RECHECK_MS;
    assert.deepEqual(await hand.tick(), { kind: 'failed', error: 'hook meeting-due exited 1: boom' });
    host.cli = async () => {
      throw new Error('node is missing');
    };
    host.time += MEETING_RECHECK_MS;
    assert.deepEqual(await hand.tick(), { kind: 'failed', error: 'node is missing' });
  });

  it('shows the clash the CLI names, redraws only on a change, and drops it once the CLI names none or is off (T6141)', async () => {
    const host = new FakeHost();
    host.answers = [run(CLASHING)];
    const hand = new MeetingHand(host);
    assert.equal(hand.view(), undefined);
    await hand.tick();
    assert.deepEqual(hand.view(), CLASH);
    assert.equal(host.redraws, 1);
    host.time += MEETING_RECHECK_MS;
    await hand.tick();
    assert.equal(host.redraws, 1, 'the same clash again draws nothing new');
    host.answers = [{ exitCode: 1, stdout: 'boom' }];
    host.time += MEETING_RECHECK_MS;
    await hand.tick();
    assert.deepEqual(hand.view(), CLASH, 'a failed ask keeps the band');
    host.answers = [run(WAIT)];
    host.time += MEETING_RECHECK_MS;
    await hand.tick();
    assert.equal(hand.view(), undefined);
    assert.equal(host.redraws, 2);
    host.answers = [run(CLASHING), run({ kind: 'off', why: 'this tab is not a team session' })];
    host.time += MEETING_RECHECK_MS;
    await hand.tick();
    host.time += MEETING_RECHECK_MS;
    await hand.tick();
    assert.equal(hand.view(), undefined);
  });

  it("runs a pressed button's line as the person's own, toasts what it printed and asks the CLI at the next look", async () => {
    const host = new FakeHost();
    host.answers = [run(CLASHING)];
    const hand = new MeetingHand(host);
    await hand.tick();
    await hand.tick();
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    const asked = host.calls.length;
    assert.deepEqual(await hand.press('meeting-remind-15'), { kind: 'ran', args: 'meeting move M2 --in 15 --session lead', text: 'teamrig meeting move: done' });
    assert.deepEqual(host.acted, ['meeting move M2 --in 15 --session lead']);
    assert.deepEqual(host.toasts.at(-1), { text: 'teamrig meeting move: done', stayMs: TOAST_MAX_MS });
    await hand.tick();
    assert.equal(host.calls.length, asked + 1, 'the press makes the next look ask');
  });

  it('does nothing for a button not on the band or while a press runs, and toasts a press that could not run', async () => {
    const host = new FakeHost();
    const hand = new MeetingHand(host);
    assert.deepEqual(await hand.press('meeting-switch'), { kind: 'idle' }, 'no clash shown');
    host.answers = [run({ ...WAIT, clash: { ...CLASH, switchable: false, held: 'the daily meeting: teamrig meeting end' } })];
    await hand.tick();
    assert.deepEqual(await hand.press('meeting-switch'), { kind: 'idle' }, 'no switch offered');
    let release: (() => void) | undefined;
    host.actAnswer = () =>
      new Promise((resolve) => {
        release = () => resolve('done');
      });
    const first = hand.press('meeting-remind-5');
    assert.deepEqual(await hand.press('meeting-remind-5'), { kind: 'idle' });
    while (release === undefined) {
      await Promise.resolve();
    }
    release();
    assert.equal((await first).kind, 'ran');
    host.actAnswer = async () => {
      throw new Error('node is missing');
    };
    assert.deepEqual(await hand.press('meeting-remind-5'), { kind: 'failed', error: 'node is missing' });
    assert.deepEqual(host.toasts.at(-1), { text: 'teamrig meeting move M2 --in 5 --session lead did not run: node is missing', stayMs: TOAST_MAX_MS });
  });

  it('skips a tick while the one before still runs', async () => {
    const host = new FakeHost();
    let release: (() => void) | undefined;
    host.cli = () =>
      new Promise((resolve) => {
        release = () => resolve(run(WAIT));
      });
    const hand = new MeetingHand(host);
    const first = hand.tick();
    await Promise.resolve();
    assert.deepEqual(await hand.tick(), { kind: 'overlap' });
    while (release === undefined) {
      await Promise.resolve();
    }
    release();
    assert.deepEqual(await first, { kind: 'waiting', recheckAt: AT });
  });
});
