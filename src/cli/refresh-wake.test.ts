import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { RefreshState } from '../refresh/state.ts';
import { RefreshStore } from '../refresh/store.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM_HOME } from '../testing/cli-harness.ts';
import { NO_FILE_ROUTES_HOST } from '../testing/host.ts';
import { WAKE_POLL_MS, WAKE_WAIT_MS } from './commands/hook-refresh-wake.ts';
import { HOOK_TIMEOUT_MS } from './hook-timeouts.ts';
import { EXIT } from './runtime.ts';

// Each session's handover sits in a folder of its own (T6412).
const HANDOVER = join(TEAM_HOME, 'handover', 'alpha', 'alpha.md');
const AS_ALPHA = { env: { TEAMRIG_SESSION: 'alpha' } };
/** The shipped host's own line on reading a file before an edit, which the start note a late take never got would have held. */
const READ_FIRST = 'Read a file with the Read tool before you Edit or Write it: a read by cat or sed, or one before the refresh, does not count.';

function startPayload(source: string): string {
  return JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, source });
}

function storeOf(kit: CliHarness): RefreshStore {
  return new RefreshStore(kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
}

/** Alpha's refresh as the lead's request leaves it before the /clear, at the harness's now. */
function ready(kit: CliHarness): RefreshState {
  return { phase: 'ready', task: 'T3', at: new Date(kit.clock.now()).toISOString(), tokens: null, noticed: true, transcript: null, claudePid: null };
}

/** Alpha's refresh as SessionStart leaves it after the /clear took it, at the harness's now. */
function taken(kit: CliHarness): RefreshState {
  return { phase: 'refreshed', task: 'T3', at: new Date(kit.clock.now()).toISOString() };
}

describe('teamrig hook refresh-wake', () => {
  it("waits past the SessionStart hook's limit, so a take still running is never raced, and ends inside its own (#2999)", () => {
    // HOOK_TIMEOUT_MS holds hooks.json's limits (hook-timeouts.test.ts), so a changed limit there moves these too.
    assert.ok(WAKE_WAIT_MS > (HOOK_TIMEOUT_MS['session-start'] ?? Infinity), 'past session-start');
    assert.ok(WAKE_WAIT_MS < (HOOK_TIMEOUT_MS['refresh-wake'] ?? 0), 'inside refresh-wake');
  });

  it('wakes the session a /clear just started from its refresh, with exit 2 and its handover on stderr', async () => {
    const kit = new CliHarness();
    await storeOf(kit).setState('alpha', taken(kit));
    const woken = await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear') });
    assert.deepEqual(woken, {
      code: EXIT.wake,
      stdout: [],
      stderr: [`You were started fresh after your context refresh at T3: read your handover ${HANDOVER} now, take over what the SessionStart note lists, then carry on with its next steps.`],
    });
  });

  it('waits for the SessionStart hook beside it to take the refresh', async () => {
    const kit = new CliHarness();
    const store = storeOf(kit);
    await store.setState('alpha', ready(kit));
    let waits = 0;
    const sleep = async (ms: number): Promise<void> => {
      waits += 1;
      await kit.clock.sleep(ms);
      if (waits === 3) {
        await store.setState('alpha', taken(kit));
      }
    };
    assert.equal((await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear'), sleep })).code, EXIT.wake);
    assert.equal(waits, 3, 'it looked again until the refresh was taken');
  });

  it('takes a refresh still ready when its wait ends, which the SessionStart hook ran past its limit without taking, and wakes (#2999)', async () => {
    const kit = new CliHarness();
    const store = storeOf(kit);
    await store.setState('alpha', ready(kit));
    const woken = await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear') });
    assert.deepEqual(woken, {
      code: EXIT.wake,
      stdout: [],
      stderr: [`You were started fresh after your context refresh at T3: read your handover ${HANDOVER} now, take over what the SessionStart note lists, then carry on with its next steps. ${READ_FIRST}`],
    });
    assert.equal(kit.clock.sleeps.length, WAKE_WAIT_MS / WAKE_POLL_MS, 'it waited its whole limit first');
    const state = await store.state('alpha');
    assert.equal(state?.phase, 'refreshed');
    assert.equal(state.at, new Date(kit.clock.now()).toISOString());
  });

  it('says nothing on reading a file before an edit in a late wake on a host with no such rule (#2999)', async () => {
    const kit = new CliHarness();
    await storeOf(kit).setState('alpha', ready(kit));
    const woken = await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear'), host: NO_FILE_ROUTES_HOST });
    assert.equal(woken.code, EXIT.wake);
    assert.deepEqual(woken.stderr, [`You were started fresh after your context refresh at T3: read your handover ${HANDOVER} now, take over what the SessionStart note lists, then carry on with its next steps.`]);
  });

  it('gives a late take the rest of the start note in a file its wake names: here an inbox line read after the handover (#2999)', async () => {
    const kit = new CliHarness();
    const store = storeOf(kit);
    await store.setState('alpha', ready(kit));
    kit.clock.advance(60_000);
    assert.equal((await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'stop at the next step', '--session', 'lead'])).code, EXIT.ok);
    assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'])).code, EXIT.ok);
    const woken = await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear') });
    const note = join(TEAM_HOME, 'handover', 'alpha.start.md');
    assert.equal(woken.code, EXIT.wake);
    assert.deepEqual(woken.stderr, [
      `You were started fresh after your context refresh at T3: read your handover ${HANDOVER} now, take over what the SessionStart note lists, then carry on with its next steps. ${READ_FIRST} Your SessionStart hook ran out of time, so the rest of its note is in ${note}: read it after your handover.`,
    ]);
    const text = (await kit.files.read(note)) ?? '';
    assert.ok(text.startsWith('Your old session read 1 inbox line(s) after your handover was written'), text);
    assert.ok(text.includes('lead: stop at the next step'), text);
  });

  it('drafts and lists the case lines the handover names at a late take, and writes no second record for a line an earlier start captured (#2999)', async () => {
    const kit = new CliHarness();
    const store = storeOf(kit);
    const cases = join(TEAM_HOME, 'cases');
    const handover = (...lines: string[]): string => `## State\n\nx\n\n## Decisions and dead ends\n\n${lines.join('\n')}\n\n## Next steps\n\n1. y\n`;
    const parser = '- decision: Keep the old parser (T1)';
    // The earlier start: the SessionStart hook took its refresh in time and wrote the first line's record.
    await kit.files.write(HANDOVER, handover(parser));
    await store.setState('alpha', ready(kit));
    assert.equal((await kit.run(['hook', 'session-start'], { ...AS_ALPHA, stdin: startPayload('clear') })).code, EXIT.ok);
    const first = await kit.files.list(cases);
    assert.equal(first.filter((name) => name.endsWith('-keep-the-old-parser.md')).length, 1, first.join(', '));

    // The next refresh keeps that line and names one more; its SessionStart hook never took it.
    kit.clock.advance(60_000);
    await kit.files.write(HANDOVER, handover(parser, '- dead-end: Retrying hid the lock'));
    await store.setState('alpha', ready(kit));
    assert.equal((await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear') })).code, EXIT.wake);
    const text = (await kit.files.read(join(TEAM_HOME, 'handover', 'alpha.start.md'))) ?? '';
    assert.ok(text.includes('Your handover named 1 decision(s) and dead end(s); each is a draft case record now.'), text);
    assert.match(text, /^- C\d+ \(dead-end\) Retrying hid the lock$/m);
    assert.match(text, /^\(1 line\(s\) under ## Decisions and dead ends were captured at an earlier start already: C\d+\)$/m);
    const names = await kit.files.list(cases);
    assert.equal(names.filter((name) => name.endsWith('-keep-the-old-parser.md')).length, 1, names.join(', '));
    assert.equal(names.filter((name) => name.endsWith('-retrying-hid-the-lock.md')).length, 1, names.join(', '));
  });

  it("wakes nothing at the end of its wait when the restart's runner holds the late take", async () => {
    const kit = new CliHarness();
    const store = storeOf(kit);
    const state = ready(kit);
    await store.setState('alpha', state);
    assert.equal(await store.claimLateTake('alpha', state.at), true);
    assert.deepEqual(await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear') }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.equal((await store.state('alpha'))?.phase, 'ready');
  });

  it('wakes nothing at another start, or at a /clear that took no refresh, after waiting at most its limit', async () => {
    const kit = new CliHarness();
    await storeOf(kit).setState('alpha', taken(kit));
    for (const source of ['startup', 'resume', 'compact']) {
      assert.deepEqual(await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload(source) }), { code: EXIT.ok, stdout: [], stderr: [] }, source);
    }
    assert.deepEqual(kit.clock.sleeps, [], 'nothing waited for');

    kit.clock.advance(60_000);
    assert.deepEqual(await kit.run(['hook', 'refresh-wake'], { ...AS_ALPHA, stdin: startPayload('clear') }), { code: EXIT.ok, stdout: [], stderr: [] }, 'an earlier refresh');
    assert.equal(kit.clock.sleeps.length, WAKE_WAIT_MS / WAKE_POLL_MS);
    assert.deepEqual(await kit.run(['hook', 'refresh-wake'], { stdin: startPayload('clear') }), { code: EXIT.ok, stdout: [], stderr: [] }, 'a tab of no session');
  });
});
