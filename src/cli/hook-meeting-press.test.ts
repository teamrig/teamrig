import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MS_PER_MINUTE } from '../core/time.ts';
import { PromptMarks, promptMarksDir } from '../restore/prompt-marks.ts';
import { TEST_OWNER_CARD_FLAGS } from '../testing/card.ts';
import { APP, CliHarness, KIT, type CliResult } from '../testing/cli-harness.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { pressOf } from './commands/hook-meeting-press.ts';
import { EXIT } from './runtime.ts';

const LEAD_TAB = '0123abcd-0000-4000-8000-0000000000c1';
const ALPHA_TAB = '0123abcd-0000-4000-8000-0000000000a1';
const STARTED = '2030-01-08T10:00:00.000Z';

function ok(result: CliResult): void {
  assert.equal(result.code, EXIT.ok, `${result.stdout.join('\n')}\n${result.stderr.join('\n')}`);
}

/** A meeting open in the lead's tab on alpha's T1 and bravo's T2, each waiting on the owner's decision. */
async function openMeeting(): Promise<CliHarness> {
  const kit = new CliHarness();
  ok(await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: LEAD_TAB } }));
  ok(await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } }));
  ok(await kit.run(['add', '--title', 'Pick the pricing tier', '--description', 'which tier ships first', '--priority', 'p1', '--session', 'alpha']));
  ok(await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'two options', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']));
  ok(await kit.run(['add', '--title', 'Pick the launch day', '--description', 'which day ships', '--priority', 'p2', '--session', 'bravo']));
  ok(await kit.run(['set', 'T2', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'two days', ...TEST_OWNER_CARD_FLAGS, '--session', 'bravo']));
  ok(await kit.run(['meeting', 'start', '--session', 'lead']));
  kit.clock.advance(25 * 60_000);
  ok(await kit.run(['update', 'T1', '--decided', '--note', 'owner decided: the middle tier', '--session', 'lead']));
  return kit;
}

async function press(kit: CliHarness, value: unknown, options: { tab?: string; startedAt?: string } = {}): Promise<unknown> {
  const stdin = JSON.stringify({ session_id: options.tab ?? LEAD_TAB, cwd: APP, startedAt: options.startedAt ?? STARTED, press: value });
  const result = await kit.run(['hook', 'meeting-press'], { stdin });
  ok(result);
  assert.equal(result.stdout.length, 1);
  return JSON.parse(result.stdout[0] ?? '');
}

const WAKE = 'New work was handed to you while this tab was idle.';

/** A prompt submitted in the lead's tab, as Claude Code's prompt hook reports it to `hook restore-track`. */
async function promptIn(kit: CliHarness, text: string): Promise<void> {
  const stdin = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: LEAD_TAB, cwd: APP, prompt: text });
  const env = { CLAUDE_PROJECT_DIR: APP, CLAUDE_CODE_ENTRYPOINT: 'cli', TEAMRIG_TEAM: 'app', TEAMRIG_SESSION: 'lead' };
  ok(await kit.run(['hook', 'restore-track'], { stdin, env, sessionProcesses: new FakeSessionProcesses(7000) }));
}

async function leadInbox(kit: CliHarness): Promise<readonly string[]> {
  const read = await kit.run(['inbox', 'read', '--session', 'lead']);
  ok(read);
  return read.stdout;
}

async function panelOf(kit: CliHarness): Promise<unknown> {
  const result = await kit.run(['hook', 'meeting-panel'], { stdin: JSON.stringify({ session_id: LEAD_TAB, cwd: APP }) });
  ok(result);
  return JSON.parse(result.stdout[0] ?? '');
}

describe('pressOf', () => {
  it('reads each press the pane sends', () => {
    assert.deepEqual(pressOf({ kind: 'end' }), { kind: 'end' });
    assert.deepEqual(pressOf({ kind: 'postpone', to: { kind: 'in-hour' } }), { kind: 'postpone', to: { kind: 'in-hour' } });
    assert.deepEqual(pressOf({ kind: 'postpone', to: { kind: 'tomorrow' } }), { kind: 'postpone', to: { kind: 'tomorrow' } });
    assert.deepEqual(pressOf({ kind: 'postpone', to: { kind: 'at', at: STARTED } }), { kind: 'postpone', to: { kind: 'at', at: STARTED } });
    assert.deepEqual(pressOf({ kind: 'next-meeting', card: 'T2' }), { kind: 'next-meeting', card: 'T2' });
  });

  it('reads anything else as no press', () => {
    for (const value of [null, 'end', { kind: 'stop' }, { kind: 'postpone' }, { kind: 'postpone', to: { kind: 'at' } }, { kind: 'next-meeting' }, { kind: 'next-meeting', card: 2 }]) {
      assert.equal(pressOf(value), undefined, JSON.stringify(value));
    }
  });
});

describe('runCli: hook meeting-press', () => {
  it('ends the meeting as meeting end does, and tells the lead in one inbox line', async () => {
    const kit = await openMeeting();
    const done = await press(kit, { kind: 'end' });
    assert.ok(typeof done === 'object' && done !== null && 'kind' in done && done.kind === 'done', JSON.stringify(done));
    assert.ok('summary' in done && done.summary === 'Ended 10:25 · 1 decided · 1 carried', JSON.stringify(done));
    assert.ok('lines' in done && Array.isArray(done.lines) && done.lines.some((line) => /^MEETING ended /.test(String(line))));
    assert.ok((await leadInbox(kit)).some((line) => line.includes('The owner pressed End in the agenda pane: Ended 10:25 · 1 decided · 1 carried | MEETING ended')));
    assert.equal((await kit.run(['meeting', 'end', '--session', 'lead'])).code, EXIT.refused, 'the meeting is over');
  });

  it('postpones the rest in an hour, to tomorrow, or to a Later today slot the panel offers', async () => {
    const inHour = await openMeeting();
    const hour = await press(inHour, { kind: 'postpone', to: { kind: 'in-hour' } });
    assert.ok(typeof hour === 'object' && hour !== null && 'summary' in hour);
    assert.equal(hour.summary, 'Postponed 10:25 · 1 decided · 1 carried · the rest in 1 h');
    assert.ok((await leadInbox(inHour)).some((line) => line.includes('The owner pressed Postpone in the agenda pane: Postponed 10:25')));

    const tomorrow = await openMeeting();
    const next = await press(tomorrow, { kind: 'postpone', to: { kind: 'tomorrow' } });
    assert.ok(typeof next === 'object' && next !== null && 'lines' in next && Array.isArray(next.lines));
    assert.ok(next.lines.includes('POSTPONED to the next daily meeting: it asks the 1 open card(s) first'));

    const slot = await openMeeting();
    const at = await press(slot, { kind: 'postpone', to: { kind: 'at', at: '2030-01-08T14:00:00.000Z' } });
    assert.ok(typeof at === 'object' && at !== null && 'summary' in at);
    assert.equal(at.summary, 'Postponed 10:25 · 1 decided · 1 carried · the rest at 14:00');
  });

  it("ends or postpones the meeting while a turn teamrig started holds the lead's tab: the press is the owner's own (#921)", async () => {
    for (const value of [{ kind: 'end' }, { kind: 'postpone', to: { kind: 'tomorrow' } }]) {
      const kit = await openMeeting();
      await promptIn(kit, 'next card');
      kit.clock.advance(MS_PER_MINUTE);
      await new PromptMarks(kit.files, promptMarksDir(KIT)).mark({ tab: LEAD_TAB }, WAKE, kit.clock.now());
      await promptIn(kit, WAKE);
      const stdin = JSON.stringify({ session_id: LEAD_TAB, cwd: APP, startedAt: STARTED, press: value });
      const result = await kit.run(['hook', 'meeting-press'], { stdin, env: { CLAUDE_CODE_SESSION_ID: LEAD_TAB } });
      ok(result);
      const done: unknown = JSON.parse(result.stdout[0] ?? '');
      assert.ok(typeof done === 'object' && done !== null && 'kind' in done && done.kind === 'done', JSON.stringify(done));
      const byHand = await kit.run(['meeting', 'end', '--session', 'lead']);
      assert.equal(byHand.code, EXIT.refused, 'the meeting is over');
    }
  });

  it('refuses a slot the panel no longer offers, and keeps the meeting open', async () => {
    const kit = await openMeeting();
    assert.deepEqual(await press(kit, { kind: 'postpone', to: { kind: 'at', at: '2030-01-08T11:00:00.000Z' } }), {
      kind: 'refused',
      why: '2030-01-08T11:00:00.000Z is no Later today slot now',
    });
    const panel = await panelOf(kit);
    assert.ok(typeof panel === 'object' && panel !== null && 'kind' in panel && panel.kind === 'open');
  });

  it('moves an open card to the next meeting, off the table, and tells the lead', async () => {
    const kit = await openMeeting();
    assert.deepEqual(await press(kit, { kind: 'next-meeting', card: 'T2' }), { kind: 'done', summary: 'T2 moves to the next meeting', lines: [] });
    const panel = await panelOf(kit);
    assert.ok(typeof panel === 'object' && panel !== null && 'current' in panel && 'left' in panel);
    assert.equal(panel.current, null);
    assert.equal(panel.left, 0);
    assert.ok((await leadInbox(kit)).some((line) => line.includes('T2 moves to the next meeting, asked there again')));
  });

  it('refuses to move a decided card or one not on the panel', async () => {
    const kit = await openMeeting();
    assert.deepEqual(await press(kit, { kind: 'next-meeting', card: 'T1' }), { kind: 'refused', why: 'T1 is no open card of this meeting' });
    assert.deepEqual(await press(kit, { kind: 'next-meeting', card: 'T9' }), { kind: 'refused', why: 'T9 is no open card of this meeting' });
  });

  it('refuses a press on a meeting the pane showed that is over, in a tab that is not the lead, or with no press', async () => {
    const kit = await openMeeting();
    assert.deepEqual(await press(kit, { kind: 'end' }, { startedAt: '2030-01-07T10:00:00.000Z' }), { kind: 'refused', why: 'the meeting the pane showed is over' });
    assert.deepEqual(await press(kit, { kind: 'end' }, { tab: ALPHA_TAB }), { kind: 'refused', why: 'no meeting of yours is started' });
    assert.deepEqual(await press(kit, { kind: 'stop' }), { kind: 'refused', why: 'a meeting press names the meeting (startedAt) and the press' });
    ok(await kit.run(['meeting', 'end', '--session', 'lead']));
    assert.deepEqual(await press(kit, { kind: 'end' }), { kind: 'refused', why: 'no meeting is open' });
  });
});
