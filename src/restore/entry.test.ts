import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, formatEntry, parseEntry, TOOL_END_WRITE_MS, type RestoreEntry, type TrackEvent, type TrackFacts } from './entry.ts';

const ID = '0123abcd-0000-4000-8000-00000000000a';
const T0 = Date.parse('2030-01-08T09:00:00Z');
const T1 = Date.parse('2030-01-08T10:00:00Z');
const MAIN_TOOL: TrackEvent = { kind: 'tool', mainThread: true };

function facts(overrides: Partial<TrackFacts> = {}): TrackFacts {
  return {
    hostSession: ID,
    at: T1,
    projectDir: '/work/app',
    transcriptPath: '/u/.claude/projects/app/x.jsonl',
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: 7000,
    team: undefined,
    session: undefined,
    ...overrides,
  };
}

const ENTRY: RestoreEntry = {
  hostSession: ID,
  projectDir: '/work/first',
  transcriptPath: '/u/.claude/projects/app/x.jsonl',
  entrypoint: 'cli',
  sessionKind: undefined,
  pid: 6000,
  team: 'app',
  session: 'alpha',
  state: 'working',
  createdAt: T0,
  updatedAt: T0,
  restoreAttempts: 1,
  restoredAt: T0,
  endedAt: undefined,
  endReason: undefined,
};

function written(change: ReturnType<typeof applyEvent>): RestoreEntry {
  assert.equal(change.kind, 'write');
  return change.kind === 'write' ? change.entry : ENTRY;
}

describe('applyEvent', () => {
  it('starts an entry at a first event, with the folder it names', () => {
    const entry = written(applyEvent(undefined, { kind: 'working' }, facts()));
    assert.equal(entry.projectDir, '/work/app');
    assert.equal(entry.state, 'working');
    assert.equal(entry.createdAt, T1);
    assert.equal(entry.restoreAttempts, 0);
  });

  it('writes nothing for a first event that names no folder', () => {
    assert.deepEqual(applyEvent(undefined, { kind: 'ready' }, facts({ projectDir: undefined })), { kind: 'none' });
  });

  it('keeps the first folder and fills the facts an event leaves out from the entry', () => {
    const entry = written(applyEvent(ENTRY, { kind: 'ready' }, facts({ pid: undefined, transcriptPath: undefined })));
    assert.equal(entry.projectDir, '/work/first');
    assert.equal(entry.pid, 6000);
    assert.equal(entry.team, 'app');
    assert.equal(entry.state, 'ready');
    assert.equal(entry.updatedAt, T1);
    assert.equal(entry.createdAt, T0);
  });

  it('records an API error as its state', () => {
    assert.equal(written(applyEvent(ENTRY, { kind: 'error', code: 'overloaded' }, facts())).state, 'error');
  });

  it("records a failed turn's error and keeps its retry count until a good turn end", () => {
    const failed = written(applyEvent(ENTRY, { kind: 'error', code: 'server_error' }, facts()));
    assert.deepEqual(failed.apiError, { code: 'server_error', failedAt: T1, retries: 0, retriedAt: undefined });
    const retried: RestoreEntry = { ...failed, apiError: { code: 'server_error', failedAt: T1, retries: 1, retriedAt: T1 + 60_000 } };
    const prompted = written(applyEvent(retried, { kind: 'working' }, facts({ at: T1 + 61_000 })));
    assert.deepEqual(prompted.apiError, retried.apiError, "a retry's own prompt keeps the count");
    const again = written(applyEvent(prompted, { kind: 'error', code: 'overloaded' }, facts({ at: T1 + 90_000 })));
    assert.deepEqual(again.apiError, { code: 'overloaded', failedAt: T1 + 90_000, retries: 1, retriedAt: T1 + 60_000 });
    assert.deepEqual(written(applyEvent(again, MAIN_TOOL, facts({ at: T1 + TOOL_END_WRITE_MS * 2 }))).apiError, again.apiError);
    assert.deepEqual(written(applyEvent(again, { kind: 'end', reason: 'other' }, facts())).apiError, again.apiError);
    assert.equal('apiError' in written(applyEvent(again, { kind: 'ready' }, facts())), false);
  });

  it('keeps a failed turn its retry still waits for through an end and the start that reopens the tab (T8061)', () => {
    const failed = written(applyEvent(ENTRY, { kind: 'error', code: 'server_error', failure: 'transient' }, facts()));
    const retried: RestoreEntry = { ...failed, apiError: { code: 'server_error', failure: 'transient', failedAt: T1, retries: 1, retriedAt: T1 } };
    const closed = written(applyEvent(retried, { kind: 'end', reason: 'other' }, facts({ at: T1 + 60_000 })));
    const reopened = written(applyEvent(closed, { kind: 'start' }, facts({ at: T1 + 120_000 })));
    assert.equal(reopened.state, 'error');
    assert.deepEqual(reopened.apiError, retried.apiError, 'the retries already sent still count');
    assert.equal(reopened.endedAt, undefined);
    assert.equal(reopened.restoredAt, undefined);
  });

  it('begins afresh at a start after a restore, whose continue prompt sends the failed turn on (T8061)', () => {
    const failed = written(applyEvent(ENTRY, { kind: 'error', code: 'server_error', failure: 'transient' }, facts()));
    const started = written(applyEvent({ ...failed, restoredAt: T1 + 60_000 }, { kind: 'start' }, facts({ at: T1 + 61_000 })));
    assert.equal(started.state, 'ready');
    assert.equal('apiError' in started, false);
  });

  it('marks an entry cut off from a failed turn to the next good turn end, through a fresh start after a restore too (T8061)', () => {
    const failed = written(applyEvent(ENTRY, { kind: 'error', code: 'server_error', failure: 'transient' }, facts()));
    assert.equal(failed.cutOff, true);
    const later: readonly TrackEvent[] = [{ kind: 'working' }, MAIN_TOOL, { kind: 'tool', mainThread: false }, { kind: 'end', reason: 'other' }, { kind: 'start' }, { kind: 'error', code: 'overloaded' }];
    for (const event of later) {
      assert.equal(written(applyEvent(failed, event, facts({ at: T1 + TOOL_END_WRITE_MS }))).cutOff, true, event.kind);
      assert.equal('cutOff' in written(applyEvent(ENTRY, event, facts())), event.kind === 'error', `${event.kind}: only a failed turn sets it`);
    }
    const started = written(applyEvent({ ...failed, restoredAt: T1 + 60_000 }, { kind: 'start' }, facts({ at: T1 + 61_000 })));
    assert.equal('apiError' in started, false);
    assert.equal(started.cutOff, true, 'the note outlives the error a fresh start drops');
    assert.equal('cutOff' in written(applyEvent(started, { kind: 'ready' }, facts({ at: T1 + 90_000 }))), false);
  });

  it('keeps a usage-limit stop no resume was sent for through an end and the start that reopens the tab (T6924)', () => {
    const stopped = written(applyEvent(ENTRY, { kind: 'error', code: 'rate_limit' }, facts()));
    const closed = written(applyEvent(stopped, { kind: 'end', reason: 'other' }, facts({ at: T1 + 60_000 })));
    const reopened = written(applyEvent(closed, { kind: 'start' }, facts({ at: T1 + 120_000 })));
    assert.equal(reopened.state, 'error');
    assert.deepEqual(reopened.apiError, stopped.apiError);
    assert.equal(reopened.endedAt, undefined);
    assert.equal(reopened.restoreAttempts, 0);
    assert.equal(reopened.restoredAt, undefined);
    const resumed: RestoreEntry = { ...stopped, apiError: { code: 'rate_limit', failedAt: T1, retries: 0, retriedAt: T1 + 60_000 } };
    const afterResume = written(applyEvent(resumed, { kind: 'start' }, facts({ at: T1 + 120_000 })));
    assert.equal(afterResume.state, 'ready', 'a stop already resumed starts afresh');
    assert.equal('apiError' in afterResume, false);
  });

  it('begins a start afresh: ready, with no restore pending', () => {
    const entry = written(applyEvent(ENTRY, { kind: 'start' }, facts()));
    assert.equal(entry.state, 'ready');
    assert.equal(entry.restoreAttempts, 0);
    assert.equal(entry.restoredAt, undefined);
  });

  it('removes the entry at an end the person or Claude Code chose', () => {
    for (const reason of ['clear', 'resume', 'logout', 'prompt_input_exit']) {
      assert.deepEqual(applyEvent(ENTRY, { kind: 'end', reason }, facts()), { kind: 'remove' });
    }
  });

  it('records any other end, and one with no reason as other', () => {
    const closed = written(applyEvent(ENTRY, { kind: 'end', reason: undefined }, facts()));
    assert.equal(closed.endedAt, T1);
    assert.equal(closed.endReason, 'other');
    assert.equal(written(applyEvent(ENTRY, { kind: 'end', reason: 'bypass_permissions_disabled' }, facts())).endReason, 'bypass_permissions_disabled');
  });

  it('clears an end once a later event shows the session runs again', () => {
    const ended = written(applyEvent(ENTRY, { kind: 'end', reason: 'other' }, facts()));
    const again = written(applyEvent(ended, { kind: 'working' }, facts({ at: T1 + 1000 })));
    assert.equal(again.endedAt, undefined);
    assert.equal(again.endReason, undefined);
  });

  it("marks a main-thread tool's end working, writing only once TOOL_END_WRITE_MS passed since the last write", () => {
    const ready: RestoreEntry = { ...ENTRY, state: 'ready', updatedAt: T1 };
    assert.deepEqual(applyEvent(ready, MAIN_TOOL, facts({ at: T1 + TOOL_END_WRITE_MS - 1 })), { kind: 'none' });
    const later = written(applyEvent(ready, MAIN_TOOL, facts({ at: T1 + TOOL_END_WRITE_MS })));
    assert.deepEqual([later.state, later.updatedAt], ['working', T1 + TOOL_END_WRITE_MS]);
  });

  it("keeps the state at a helper's tool end, which can come after its session's turn ended", () => {
    const ready: RestoreEntry = { ...ENTRY, state: 'ready', updatedAt: T1 };
    const later = written(applyEvent(ready, { kind: 'tool', mainThread: false }, facts({ at: T1 + TOOL_END_WRITE_MS })));
    assert.deepEqual([later.state, later.updatedAt], ['ready', T1 + TOOL_END_WRITE_MS]);
  });

  it("writes a tool's end at once for a session with no entry or an ended one", () => {
    assert.equal(written(applyEvent(undefined, MAIN_TOOL, facts())).state, 'working');
    const ended = written(applyEvent(ENTRY, { kind: 'end', reason: 'other' }, facts()));
    assert.equal(written(applyEvent(ended, MAIN_TOOL, facts({ at: T1 + 1000 }))).endedAt, undefined);
  });
});

describe('formatEntry and parseEntry', () => {
  it('round-trips an entry, its times as ISO instants', () => {
    const text = formatEntry(ENTRY);
    assert.match(text, /"createdAt": "2030-01-08T09:00:00.000Z"/);
    assert.doesNotMatch(text, /endedAt/);
    assert.deepEqual(parseEntry(text), ENTRY);
  });

  it('keeps the host the session runs in from its events, round-trips it, and refuses a damaged one (T5059)', () => {
    const started = written(applyEvent(undefined, { kind: 'start' }, facts({ host: 'codex-cli' })));
    assert.equal(started.host, 'codex-cli');
    assert.equal(written(applyEvent(started, { kind: 'ready' }, facts({ at: T1 + TOOL_END_WRITE_MS }))).host, 'codex-cli', 'an event naming none keeps it');
    assert.equal('host' in written(applyEvent(undefined, { kind: 'start' }, facts())), false, 'the default host is left out');
    const hosted: RestoreEntry = { ...ENTRY, host: 'codex-cli' };
    assert.match(formatEntry(hosted), /"host": "codex-cli"/);
    assert.deepEqual(parseEntry(formatEntry(hosted)), hosted);
    assert.equal(parseEntry(formatEntry(hosted).replace('"codex-cli"', '"not a host!"')), undefined);
  });

  it('keeps the modes the session runs in from its events, round-trips them, and reads a damaged set as none (T6048)', () => {
    const modes = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    const started = written(applyEvent(undefined, { kind: 'start' }, facts({ modes })));
    assert.deepEqual(started.modes, modes);
    assert.deepEqual(written(applyEvent(started, { kind: 'ready' }, facts({ at: T1 + TOOL_END_WRITE_MS }))).modes, modes, 'an event naming none keeps them');
    const kept = 'kept';
    assert.deepEqual(written(applyEvent(started, { kind: 'start' }, facts({ modes: {}, modesOnResume: kept }))).modes, modes, 'a resume keeps the ones it began with (T6500)');
    const plain = written(applyEvent(undefined, { kind: 'start' }, facts({ modes: {} })));
    assert.deepEqual(written(applyEvent(plain, { kind: 'start' }, facts({ modes, modesOnResume: kept }))).modes, {}, 'whatever the resuming environment sets (T6500)');
    const unknown = written(applyEvent(undefined, { kind: 'start' }, facts()));
    assert.equal('modes' in written(applyEvent(unknown, { kind: 'working' }, facts({ modes, modesOnResume: kept }))), false, 'an entry that knows none takes no later guess (T6500)');
    const firstSeen = written(applyEvent(undefined, { kind: 'working' }, facts({ modes, modesOnResume: kept })));
    assert.equal('modes' in firstSeen, false, 'a first event that is no start, of a session begun before teamrig saw it, records none (T6500)');
    assert.deepEqual(written(applyEvent(undefined, { kind: 'start' }, facts({ modes, modesOnResume: kept }))).modes, modes, "a first start records the modes its kind's hook read (T6500)");
    assert.equal('modes' in written(applyEvent(undefined, { kind: 'start' }, facts())), false, 'a host that declares none records none');
    const moded: RestoreEntry = { ...ENTRY, modes };
    assert.match(formatEntry(moded), /"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE": "1"/);
    assert.deepEqual(parseEntry(formatEntry(moded)), moded);
    assert.deepEqual(parseEntry(formatEntry(moded).replace('"1"', '7')), ENTRY, 'a damaged set costs only the modes');
  });

  it("records each event's modes on a host whose resumes run in the environment's, and keeps them for an event naming none (T6500)", () => {
    const modes = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' };
    for (const modesOnResume of ['environment', undefined] as const) {
      const plain = written(applyEvent(undefined, { kind: 'start' }, facts({ modes: {}, modesOnResume })));
      const resumed = written(applyEvent(plain, { kind: 'start' }, facts({ modes, modesOnResume })));
      assert.deepEqual(resumed.modes, modes, `${String(modesOnResume)}: a resume runs in its environment's modes`);
      assert.deepEqual(written(applyEvent(resumed, { kind: 'start' }, facts({ modes: {}, modesOnResume }))).modes, {}, String(modesOnResume));
      assert.deepEqual(written(applyEvent(resumed, { kind: 'ready' }, facts({ at: T1 + TOOL_END_WRITE_MS, modesOnResume }))).modes, modes, 'an event naming none keeps them');
      const unknown = written(applyEvent(undefined, { kind: 'start' }, facts({ modesOnResume })));
      assert.deepEqual(written(applyEvent(unknown, { kind: 'working' }, facts({ modes, modesOnResume }))).modes, modes, 'an entry that knows none takes them');
    }
  });

  it('writes an entry as the very text every installed teamrig reads (T4762)', () => {
    // The file names each field itself, so this text may change only in the commit that moves the written name.
    const lines = [
      `"claudeSession": "${ID}"`,
      '"projectDir": "/work/first"',
      '"transcriptPath": "/u/.claude/projects/app/x.jsonl"',
      '"entrypoint": "cli"',
      '"pid": 6000',
      '"team": "app"',
      '"session": "alpha"',
      '"state": "working"',
      '"createdAt": "2030-01-08T09:00:00.000Z"',
      '"updatedAt": "2030-01-08T09:00:00.000Z"',
      '"restoreAttempts": 1',
      '"restoredAt": "2030-01-08T09:00:00.000Z"',
    ];
    assert.equal(formatEntry(ENTRY), `{\n  ${lines.join(',\n  ')}\n}\n`);
  });

  it('reads an entry a later teamrig wrote, naming the session hostSession (T4762)', () => {
    const later = formatEntry(ENTRY).replace('"claudeSession"', '"hostSession"');
    assert.match(later, /"hostSession": "0123abcd/);
    assert.deepEqual(parseEntry(later), ENTRY);
    assert.equal(parseEntry(later.replace(ID, '../x')), undefined);
  });

  it('refuses a damaged entry or one of another shape', () => {
    const record = JSON.parse(formatEntry(ENTRY));
    assert.equal(parseEntry('{"claudeSe'), undefined);
    assert.equal(parseEntry(JSON.stringify({ ...record, claudeSession: '../x' })), undefined);
    assert.equal(parseEntry(JSON.stringify({ ...record, state: 'asleep' })), undefined);
    assert.equal(parseEntry(JSON.stringify({ ...record, updatedAt: 'soon' })), undefined);
    assert.equal(parseEntry(JSON.stringify({ ...record, pid: -1 })), undefined);
    assert.equal(parseEntry(JSON.stringify({ ...record, team: 'A Team; rm' })), undefined);
    assert.equal(parseEntry(JSON.stringify({ ...record, restoreAttempts: undefined })), undefined);
  });

  it("round-trips a failed turn's state, and reads an entry written before it as one with none", () => {
    const failed: RestoreEntry = { ...ENTRY, state: 'error', apiError: { code: 'server_error', failedAt: T0, retries: 2, retriedAt: T1 } };
    const text = formatEntry(failed);
    assert.match(text, /"failedAt": "2030-01-08T09:00:00.000Z"/);
    assert.deepEqual(parseEntry(text), failed);
    const unnamed: RestoreEntry = { ...ENTRY, apiError: { code: undefined, failedAt: T0, retries: 0, retriedAt: undefined } };
    assert.deepEqual(parseEntry(formatEntry(unnamed)), unnamed);
    assert.equal('apiError' in (parseEntry(formatEntry(ENTRY)) ?? failed), false);
  });

  it("keeps a failed turn's class, the latest failure's alone, and drops only a class it does not know", () => {
    const failed = written(applyEvent(ENTRY, { kind: 'error', code: 'server_error', failure: 'transient' }, facts()));
    assert.equal(failed.apiError?.failure, 'transient');
    assert.deepEqual(parseEntry(formatEntry(failed)), failed);
    const again = written(applyEvent(failed, { kind: 'error', code: 'odd' }, facts()));
    assert.equal(again.apiError !== undefined && 'failure' in again.apiError, false, 'the older class is not carried over');
    const apiError = { code: 'server_error', failure: 'a later class', failedAt: '2030-01-08T09:00:00Z', retries: 2 };
    const read = parseEntry(JSON.stringify({ ...JSON.parse(formatEntry(ENTRY)), apiError }));
    assert.deepEqual(read?.apiError, { code: 'server_error', failedAt: T0, retries: 2, retriedAt: undefined });
  });

  it('reads a code that is no plain word as none, keeping the retry count and the class (T8061)', () => {
    const record = JSON.parse(formatEntry(ENTRY));
    for (const code of ['server_error\nsecond line', 'x'.repeat(65)]) {
      const apiError = { code, failure: 'unnamed', failedAt: '2030-01-08T09:00:00Z', retries: 1 };
      const read = parseEntry(JSON.stringify({ ...record, apiError }));
      assert.deepEqual(read?.apiError, { code: undefined, failure: 'unnamed', failedAt: T0, retries: 1, retriedAt: undefined }, JSON.stringify(code));
    }
  });

  it("keeps an entry whose failed turn's state is damaged, losing only that state", () => {
    const record = JSON.parse(formatEntry(ENTRY));
    const damaged = [{ failedAt: 'soon', retries: 0 }, { failedAt: '2030-01-08T09:00:00Z', retries: -1 }, { failedAt: '2030-01-08T09:00:00Z', retries: 0, code: 7 }, { failedAt: '2030-01-08T09:00:00Z', retries: 0, retriedAt: 'later' }, 'x'];
    for (const apiError of damaged) {
      assert.deepEqual(parseEntry(JSON.stringify({ ...record, apiError })), ENTRY, JSON.stringify(apiError));
    }
  });

  it('round-trips the cut-off mark, and reads any other value as none (T8061)', () => {
    const marked: RestoreEntry = { ...ENTRY, cutOff: true };
    assert.deepEqual(parseEntry(formatEntry(marked)), marked);
    const record = JSON.parse(formatEntry(ENTRY));
    assert.equal('cutOff' in record, false);
    for (const cutOff of [false, 'true', 1, {}]) {
      assert.deepEqual(parseEntry(JSON.stringify({ ...record, cutOff })), ENTRY, JSON.stringify(cutOff));
    }
  });

  it('round-trips who prompted, and keeps an entry whose stamp is damaged, losing only the stamp (#921)', () => {
    const stamped: RestoreEntry = { ...ENTRY, ownerPromptAt: T0, lastPromptByKit: true };
    const text = formatEntry(stamped);
    assert.match(text, /"ownerPromptAt": "2030-01-08T09:00:00.000Z",\n {2}"lastPromptByKit": true/);
    assert.deepEqual(parseEntry(text), stamped);
    const record = JSON.parse(formatEntry(ENTRY));
    assert.deepEqual(parseEntry(JSON.stringify({ ...record, ownerPromptAt: 'soon', lastPromptByKit: 'yes' })), ENTRY);
  });
});

describe('applyEvent: who prompted (#921)', () => {
  it("moves ownerPromptAt at the owner's prompt only, says whether teamrig's started the turn, and keeps both through other events", () => {
    const owner = written(applyEvent(ENTRY, { kind: 'working', by: 'owner' }, facts({ at: T1 })));
    assert.deepEqual([owner.ownerPromptAt, owner.lastPromptByKit], [T1, false]);
    const kit = written(applyEvent(owner, { kind: 'working', by: 'teamrig' }, facts({ at: T1 + 1000 })));
    assert.deepEqual([kit.ownerPromptAt, kit.lastPromptByKit], [T1, true]);
    for (const event of [{ kind: 'ready' }, { kind: 'start' }, { kind: 'working' }, { kind: 'error', code: undefined }] as const) {
      const after = written(applyEvent(kit, event, facts({ at: T1 + 2000 })));
      assert.deepEqual([after.ownerPromptAt, after.lastPromptByKit], [T1, true], event.kind);
    }
    assert.equal('ownerPromptAt' in written(applyEvent(ENTRY, { kind: 'working' }, facts())), false, 'an unstamped prompt adds no field');
  });
});
