import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWakeAnswer, parseWakeLines, RECHECK_MS, WAKE_TICK_MS, WakeHand, wakeCliArgv, type WakeAnswer, type WakeCommand, type WakeHandHost, type WakeRun } from './wake-hand.ts';

const TAB = '0123abcd-0000-4000-8000-0000000000a1';
const EVENTS = '/kit/teams/app/state/events.jsonl';
const ASKS_ROOT = '/kit/teams/app/state/wake-asks';
const ASKS = `${ASKS_ROOT}/alpha`;
const WAIT: WakeAnswer = { kind: 'wait', watch: [EVENTS, ASKS], recheckAt: null };
const WAIT_ASKS: WakeAnswer = { kind: 'wait', watch: [EVENTS, ASKS], asks: ASKS, recheckAt: null };
const WAKE: WakeAnswer = { kind: 'wake', ids: ['T2'], text: 'New work was handed to you.', toast: 'teamrig woke this tab for T2' };

interface Call {
  readonly command: WakeCommand;
  readonly stdin: unknown;
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/**
 * Claude Code as the mod sees it: the tab, the CLI's answers in turn, the change times of the register file and of
 * alpha's asks folder (missing, as every other session's, until an ask is posted), and the prompt.
 */
class FakeHost implements WakeHandHost {
  time = 1_000_000;
  /** What each `hook wake-check` answers, in turn; the last one repeats. */
  answers: WakeRun[] = [];
  changed: number | undefined = 5;
  asksChanged: number | undefined;
  dropReason: string | undefined;
  submitFailure: Error | undefined;
  readonly calls: Call[] = [];
  readonly submitted: string[] = [];
  readonly toasts: string[] = [];

  async sessionId(): Promise<string> {
    return TAB;
  }

  async cwd(): Promise<string> {
    return '/work/app/src';
  }

  async root(): Promise<string> {
    return '/work/app';
  }

  /** When set, a `hook wake-lines` run answers only once this settles, as a slow run on a loaded host does. */
  linesGate: Promise<void> | undefined;

  async cli(command: WakeCommand, stdin: string, env: Readonly<Record<string, string>>, cwd: string): Promise<WakeRun> {
    this.calls.push({ command, stdin: JSON.parse(stdin), env, cwd });
    if (command === 'wake-lines' && this.linesGate !== undefined) {
      await this.linesGate;
    }
    if (command === 'wake-dropped') {
      return { exitCode: 0, stdout: '' };
    }
    const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
    assert.ok(next !== undefined, 'the test set an answer');
    return next;
  }

  async changedAt(path: string): Promise<number | undefined> {
    if (path === EVENTS) {
      return this.changed;
    }
    assert.ok(path.startsWith(`${ASKS_ROOT}/`), path);
    return path === ASKS ? this.asksChanged : undefined;
  }

  async submit(text: string): Promise<string | undefined> {
    if (this.submitFailure !== undefined) {
      throw this.submitFailure;
    }
    this.submitted.push(text);
    return this.dropReason;
  }

  toast(text: string): void {
    this.toasts.push(text);
  }

  now(): number {
    return this.time;
  }

  answer(...answers: WakeAnswer[]): void {
    this.answers = answers.map((answer) => ({ exitCode: 0, stdout: `${JSON.stringify(answer)}\n` }));
  }

  checks(): number {
    return this.calls.filter((call) => call.command === 'wake-check').length;
  }
}

/** A hand that has made its first two asks: the first names the file, the second takes its change time. */
async function settled(host: FakeHost): Promise<WakeHand> {
  const hand = new WakeHand(host);
  host.answer(WAIT);
  assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
  assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
  assert.equal(host.checks(), 2);
  return hand;
}

describe('WakeHand', () => {
  it("asks the CLI as the tab's session, in its folder, and stays quiet until the register changes", async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    assert.deepEqual(host.calls[0], {
      command: 'wake-check',
      stdin: { session_id: TAB, cwd: '/work/app/src' },
      env: { CLAUDE_CODE_SESSION_ID: TAB, CLAUDE_PROJECT_DIR: '/work/app' },
      cwd: '/work/app/src',
    });
    host.time += WAKE_TICK_MS;
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    host.changed = 6;
    host.answer(WAKE);
    assert.deepEqual(await hand.tick(), { kind: 'woke', ids: ['T2'] });
    assert.deepEqual(host.submitted, ['New work was handed to you.']);
    assert.deepEqual(host.toasts, ['teamrig woke this tab for T2']);
  });

  it('asks again when the time the CLI named falls due, and RECHECK_MS after its last ask', async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    host.changed = 6;
    host.answer({ kind: 'wait', watch: [EVENTS, ASKS], recheckAt: host.time + 120_000 });
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: host.time + 120_000 });
    host.time += 60_000;
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    host.time += 60_000;
    host.answer(WAIT);
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
    host.time += RECHECK_MS - 1;
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    host.time += 1;
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
    assert.equal(host.checks(), 5);
  });

  it('never asks while a turn runs, nor while the look before still runs', async () => {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer(WAIT);
    hand.turnStarted('turn-1');
    hand.turnStarted('agent-1');
    assert.deepEqual(await hand.tick(), { kind: 'busy' });
    hand.turnEnded('turn-1');
    assert.deepEqual(await hand.tick(), { kind: 'busy' });
    hand.turnEnded('agent-1');
    const [first, second] = await Promise.all([hand.tick(), hand.tick()]);
    assert.deepEqual([first, second], [{ kind: 'waiting', recheckAt: null }, { kind: 'overlap' }]);
  });

  it('logs a wake Claude Code dropped, with its reason, and shows no toast', async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    host.changed = 6;
    host.dropReason = 'blocked by a hook';
    host.answer(WAKE);
    assert.deepEqual(await hand.tick(), { kind: 'dropped', ids: ['T2'], reason: 'blocked by a hook' });
    assert.deepEqual(host.calls.at(-1), {
      command: 'wake-dropped',
      stdin: { session_id: TAB, cwd: '/work/app/src', reason: 'blocked by a hook' },
      env: { CLAUDE_CODE_SESSION_ID: TAB, CLAUDE_PROJECT_DIR: '/work/app' },
      cwd: '/work/app/src',
    });
    assert.deepEqual(host.toasts, []);
  });

  it("asks again at the next look when an ask is posted to the session's folder alone, the register unchanged", async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    host.time += WAKE_TICK_MS;
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    host.asksChanged = 9;
    host.answer(WAKE);
    assert.deepEqual(await hand.tick(), { kind: 'woke', ids: ['T2'] });
    assert.equal(host.checks(), 3);
    host.asksChanged = 10;
    host.answer(WAIT);
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null }, 'the wake took the ask, so its folder changed again');
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
  });

  it('takes the change times again when the CLI names other files (the tab is another session after a /clear)', async () => {
    const host = new FakeHost();
    const hand = await settled(host);
    host.answer({ kind: 'wait', watch: [EVENTS, `${ASKS_ROOT}/bravo`], recheckAt: null });
    host.changed = 6;
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    assert.equal(host.checks(), 4);
  });

  it('asks again at the next look after a wake that came before the CLI named its file', async () => {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer(WAKE, WAIT);
    assert.deepEqual(await hand.tick(), { kind: 'woke', ids: ['T2'] });
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
  });

  it('is off as the CLI says, asking again RECHECK_MS later, and reports a failed or unreadable run', async () => {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer({ kind: 'off', why: 'wake.enabled is false' });
    assert.deepEqual(await hand.tick(), { kind: 'off', why: 'wake.enabled is false' });
    host.time += RECHECK_MS - 1;
    assert.deepEqual(await hand.tick(), { kind: 'quiet' });
    host.time += 1;
    host.answers = [{ exitCode: 1, stdout: 'teamrig: broken\n' }];
    assert.deepEqual(await hand.tick(), { kind: 'failed', error: 'hook wake-check exited 1: teamrig: broken' });
    host.time += RECHECK_MS;
    host.answers = [{ exitCode: 0, stdout: 'not json' }];
    assert.deepEqual(await hand.tick(), { kind: 'failed', error: 'hook wake-check exited 0: not json' });
    host.time += RECHECK_MS;
    host.answer(WAKE);
    host.submitFailure = new Error('session gone');
    assert.deepEqual(await hand.tick(), { kind: 'failed', error: 'session gone' });
  });
});

describe('parseWakeAnswer', () => {
  it('reads each answer and refuses any other shape', () => {
    for (const answer of [WAKE, WAIT, { kind: 'wait', watch: [EVENTS], recheckAt: 7 }, { kind: 'off', why: 'x' }] as const) {
      assert.deepEqual(parseWakeAnswer(JSON.stringify(answer)), answer);
    }
    const refused = [
      '[]',
      '"wake"',
      '{"kind":"wake","ids":[1],"text":"t","toast":"t"}',
      '{"kind":"wait","watch":["w"],"recheckAt":"soon"}',
      '{"kind":"wait","watch":"w","recheckAt":null}',
      '{"kind":"wait","watch":["w",1],"recheckAt":null}',
      '{"kind":"off"}',
      '{"kind":"other"}',
    ];
    for (const text of refused) {
      assert.equal(parseWakeAnswer(text), undefined, text);
    }
  });

  it('runs the CLI from the plugin folder', () => {
    assert.deepEqual(wakeCliArgv('/plugins/teamrig', 'wake-check'), ['node', '/plugins/teamrig/dist/cli/main.js', 'hook', 'wake-check']);
  });
});

describe('WakeHand while a turn runs (#2768)', () => {
  const LINES = 'INBOX alpha: owner (telegram): ship it';
  const linesRun = (text: string): WakeRun => ({ exitCode: 0, stdout: `${JSON.stringify({ text })}\n` });

  /** A hand whose CLI named alpha's asks folder, in a turn, with one ask posted during it and its lines held. */
  async function heldHand(): Promise<{ host: FakeHost; hand: WakeHand }> {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer(WAIT_ASKS);
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
    hand.turnStarted('turn-1');
    assert.deepEqual(await hand.tick(), { kind: 'busy' }, 'no ask yet: one stat, no process');
    host.asksChanged = 10;
    host.answers = [linesRun(LINES)];
    assert.deepEqual(await hand.tick(), { kind: 'held' });
    return { host, hand };
  }

  it('hands the lines of an ask posted during a turn to the next tool call, once, with one CLI run', async () => {
    const { host, hand } = await heldHand();
    assert.deepEqual(host.calls.map((call) => call.command), ['wake-check', 'wake-lines']);
    assert.deepEqual(host.calls[1]?.stdin, { session_id: TAB, cwd: '/work/app/src' });
    assert.deepEqual(await hand.tick(), { kind: 'busy' }, 'the folder did not change again');
    assert.equal(host.calls.length, 2);
    assert.equal(hand.takeLines(), LINES);
    assert.equal(hand.takeLines(), undefined, 'each line goes once');
  });

  it('joins the lines of a second ask posted before a tool call took the first', async () => {
    const { host, hand } = await heldHand();
    host.asksChanged = 20;
    host.answers = [linesRun('INBOX alpha: owner (telegram): and the docs')];
    assert.deepEqual(await hand.tick(), { kind: 'held' });
    assert.equal(hand.takeLines(), `${LINES}\n\nINBOX alpha: owner (telegram): and the docs`);
  });

  it('submits the held lines once the turn ends with no tool call, and keeps them through a dropped prompt', async () => {
    const { host, hand } = await heldHand();
    assert.equal(hand.turnEnded('turn-1'), true);
    host.dropReason = 'a prompt hook refused it';
    assert.deepEqual(await hand.flush(), { kind: 'dropped', ids: [], reason: 'a prompt hook refused it' });
    host.dropReason = undefined;
    assert.deepEqual(await hand.flush(), { kind: 'woke', ids: [] });
    assert.deepEqual(host.submitted, [LINES, LINES]);
    assert.deepEqual(await hand.flush(), { kind: 'quiet' }, 'nothing left to submit');
  });

  it('submits lines a dropped prompt kept at the next look of the idle tab', async () => {
    const { host, hand } = await heldHand();
    assert.equal(hand.turnEnded('turn-1'), true);
    host.dropReason = 'a prompt hook refused it';
    assert.deepEqual(await hand.flush(), { kind: 'dropped', ids: [], reason: 'a prompt hook refused it' });
    host.dropReason = undefined;
    assert.deepEqual(await hand.tick(), { kind: 'woke', ids: [] });
    assert.deepEqual(host.submitted, [LINES, LINES]);
    assert.deepEqual(await hand.flush(), { kind: 'quiet' }, 'nothing left to submit');
  });

  it('submits lines a busy look handed after the turn ended at the next look of the idle tab', async () => {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer(WAIT_ASKS);
    assert.deepEqual(await hand.tick(), { kind: 'waiting', recheckAt: null });
    hand.turnStarted('turn-1');
    host.asksChanged = 10;
    host.answers = [linesRun(LINES)];
    let answer: () => void = () => undefined;
    host.linesGate = new Promise((settle) => {
      answer = settle;
    });
    const look = hand.tick();
    assert.equal(hand.turnEnded('turn-1'), true);
    assert.deepEqual(await hand.flush(), { kind: 'quiet' }, 'the turn ended before the lines came');
    answer();
    assert.deepEqual(await look, { kind: 'held' });
    assert.deepEqual(host.submitted, []);
    assert.deepEqual(await hand.tick(), { kind: 'woke', ids: [] });
    assert.deepEqual(host.submitted, [LINES]);
  });

  it('flushes nothing while a helper turn still runs', async () => {
    const { host, hand } = await heldHand();
    hand.turnStarted('helper-1');
    assert.equal(hand.turnEnded('turn-1'), false);
    assert.deepEqual(await hand.flush(), { kind: 'quiet' });
    assert.deepEqual(host.submitted, []);
  });

  it('starts no process during a turn when the CLI named no asks folder, as an older CLI does', async () => {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer(WAIT);
    await hand.tick();
    hand.turnStarted('turn-1');
    host.asksChanged = 10;
    assert.deepEqual(await hand.tick(), { kind: 'busy' });
    assert.deepEqual(host.calls.map((call) => call.command), ['wake-check']);
  });

  it('leaves an ask to the tool-end hook when the CLI run fails or hands nothing', async () => {
    const host = new FakeHost();
    const hand = new WakeHand(host);
    host.answer(WAIT_ASKS);
    await hand.tick();
    hand.turnStarted('turn-1');
    host.asksChanged = 10;
    host.answers = [{ exitCode: 1, stdout: 'boom' }];
    assert.deepEqual(await hand.tick(), { kind: 'failed', error: 'hook wake-lines exited 1: boom' });
    host.asksChanged = 20;
    host.answers = [{ exitCode: 0, stdout: '' }];
    assert.deepEqual(await hand.tick(), { kind: 'busy' });
    assert.equal(hand.takeLines(), undefined);
  });

  it('reads the asks folder of a wait answer, and the lines of a wake-lines answer', () => {
    assert.deepEqual(parseWakeAnswer(JSON.stringify(WAIT_ASKS)), WAIT_ASKS);
    assert.deepEqual(parseWakeAnswer(JSON.stringify(WAIT)), WAIT);
    assert.equal(parseWakeLines(JSON.stringify({ text: LINES })), LINES);
    assert.equal(parseWakeLines(''), undefined);
    assert.equal(parseWakeLines(JSON.stringify({ text: '' })), undefined);
    assert.equal(parseWakeLines('not json'), undefined);
  });
});
