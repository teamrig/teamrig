import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRecord, stringField } from '../core/guards.ts';
import { SessionLog } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';

const LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
const SESSIONS = join(TEAM_HOME, 'state', 'sessions');
const HINTS = join(TEAM_HOME, 'state', 'bind-hints.jsonl');
const AS_ALPHA = { TEAMRIG_SESSION: 'alpha' };
const MISSED = "this tab's start hook did not run";

/** The prompt hook, started by Claude Code (6900) itself. */
function prompt(kit: CliHarness, text: string): Promise<CliResult> {
  return kit.run(['hook', 'inbox-reminder'], { env: AS_ALPHA, stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, prompt: text }), sessionProcesses: new FakeSessionProcesses(6900) });
}

/** The prompt hook's context, or '' when its reply holds none (no reply, or only a tab title). */
function promptContext(result: CliResult): string {
  const parsed: unknown = result.stdout.length === 0 ? undefined : JSON.parse(result.stdout.join('\n'));
  const output = isRecord(parsed) ? parsed['hookSpecificOutput'] : undefined;
  return isRecord(output) ? (stringField(output, 'additionalContext') ?? '') : '';
}

/** A harness whose session alpha the idle pass closed at 09:00 and reopened at 09:59, resuming this tab's host session. */
async function reopened(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  const log = new SessionLog(kit.files, LOG);
  await log.append({ kind: 'close', session: 'alpha', by: 'idle-pass', at: '2030-01-08T09:00:00.000Z', hostSession: CLAUDE_SESSION, idleMinutes: 75, freedMb: 1300 });
  await log.append({ kind: 'reopen', session: 'alpha', at: '2030-01-08T09:59:00.000Z', resumed: CLAUDE_SESSION });
  return kit;
}

describe('a prompt in a reopened tab whose start hook did not run (T7644)', () => {
  it('gives the start once, first, and records the session on the tab that runs it', async () => {
    const kit = await reopened();
    const first = await prompt(kit, 'carry on');
    assert.equal(first.code, 0, first.stderr.join('\n'));
    const context = promptContext(first);
    assert.ok(context.startsWith(`teamrig: ${MISSED}`), context);
    assert.ok(context.includes('You are the `alpha` session'), context);
    const record = await new SessionRecordStore(kit.files, { sessions: SESSIONS }).read('alpha');
    assert.equal(record?.claudePid, 6900);
    assert.equal(record?.hostSession, CLAUDE_SESSION);
    kit.clock.advance(60_000);
    assert.ok(!promptContext(await prompt(kit, 'and again')).includes(MISSED), 'the second prompt gives no start');
  });

  it('records the session on its tab though an earlier prompt, cut at its timeout, marked the start given (T7807)', async () => {
    const kit = await reopened();
    // The first prompt's hook marked its once-only hint, then was cut before the start it was building wrote a record.
    await kit.files.write(HINTS, `${JSON.stringify({ v: 1, claudeSession: CLAUDE_SESSION, reason: 'missed-start 2030-01-08T09:59:00.000Z', at: '2030-01-08T09:59:40.000Z' })}\n`);
    const result = await prompt(kit, 'carry on');
    assert.equal(result.code, 0, result.stderr.join('\n'));
    const record = await new SessionRecordStore(kit.files, { sessions: SESSIONS }).read('alpha');
    assert.equal(record?.claudePid, 6900);
    assert.equal(record?.hostSession, CLAUDE_SESSION);
    assert.ok(!promptContext(result).includes(MISSED), 'the start the hint gave is not given twice');
  });

  it('gives none when the tab recorded a start after the close', async () => {
    const kit = await reopened();
    await new SessionRecordStore(kit.files, { sessions: SESSIONS }).write('alpha', { claudePid: 6900, hostSession: CLAUDE_SESSION, at: '2030-01-08T09:59:30.000Z', modes: {} });
    assert.ok(!promptContext(await prompt(kit, 'carry on')).includes(MISSED));
  });

  it('gives none to a session never closed', async () => {
    const kit = new CliHarness(TEAM);
    assert.ok(!promptContext(await prompt(kit, 'carry on')).includes(MISSED));
  });
});
