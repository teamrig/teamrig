import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostSource } from '../composition/host-ports.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { RefreshStore } from '../refresh/store.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM, TEAM_HOME, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { HOOKS_ONLY_HOST } from '../testing/host.ts';
import { EXIT } from './runtime.ts';

const STATE = join(TEAM_HOME, 'state', 'refresh', 'alpha.json');
// Each session's handover sits in a folder of its own (T6412).
const HANDOVER = join(TEAM_HOME, 'handover', 'alpha', 'alpha.md');
/** Filed under a folder that is not the project's slug, so the hook finds it by its session id. */
const TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'app', `${CLAUDE_SESSION}.jsonl`);
/** Another tab of the same session: a host session of its own. */
const OTHER_TAB = '0123abcd-0000-4000-8000-00000000000b';
const AS_ALPHA: Readonly<Record<string, string>> = { TEAMRIG_SESSION: 'alpha' };
const OFF = { kind: 'wait', nextAt: null };
const GO = { kind: 'go' };
/** The ask at a tool's result with the context at 130k and no ask before. */
const ASK_130K =
  'teamrig: your context is 130k (refresh at 120k), so refresh within this turn: finish the step you are on and start no other. ' +
  `Write your handover to ${HANDOVER}, replacing the whole file (your fresh start reads all of it), with only the state the register lacks (a how-to goes in a skill, a code map in a reference file it names), not task statuses, ` +
  'which your fresh start reads live from the register: a `## State` section (where things are; the scratchpad files, plan file and scheduled jobs the next session ' +
  'still needs; questions still open with the user) and a `## Next steps` section (the next step of each task in progress; what to check later, and when). ' +
  'If the work block decided something or gave up an approach, add a `## Decisions and dead ends` section too, a line each ' +
  '(`- decision: <what> (T<id>)`, `- dead-end: <what was tried and why it failed> (T<id>)`): your fresh start drafts each as a case record. ' +
  'Then end your turn: the turn end takes the handover as ready and the fresh start follows it.';

/** The lines of a background command the main thread started at 09:30, before the harness's 10:00. */
const BACKGROUND_START = [
  { type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: {} }] } },
  {
    type: 'user',
    timestamp: '2030-01-08T09:30:00.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Command running in background with ID: b1' }] },
    toolUseResult: { stdout: '', backgroundTaskId: 'b1' },
  },
]
  .map((entry) => `${JSON.stringify(entry)}\n`)
  .join('');
const BACKGROUND_END = `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n</task-notification>' })}\n`;

/** A tab of session alpha: its transcript, readable and listed where Claude Code keeps transcripts. */
class Tab {
  readonly kit: CliHarness;
  private readonly transcripts = new MemoryTranscripts();

  constructor(config: JsonRecord | null = { ...TEAM, refresh: { tabTitle: false } }) {
    this.kit = new CliHarness(config);
  }

  async transcript(text: string): Promise<void> {
    await this.kit.files.write(TRANSCRIPT, text);
    this.transcripts.set(TRANSCRIPT, text, this.kit.clock.now());
  }

  run(command: string, input: JsonRecord | string, env: Readonly<Record<string, string>> = AS_ALPHA, host?: HostSource): Promise<CliResult> {
    const stdin = typeof input === 'string' ? input : JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, ...input });
    return this.kit.run(['hook', command], { env, stdin, transcripts: this.transcripts, ...(host === undefined ? {} : { host }) });
  }

  async mid(tokens: unknown): Promise<unknown> {
    return answerOf(await this.run('refresh-mid', { tokens }));
  }

  async compact(tokens: unknown, window: unknown): Promise<unknown> {
    return answerOf(await this.run('compact-check', { tokens, window }));
  }

  /** The classic PreCompact hook's answer: its JSON line, or undefined when it printed nothing (the compaction goes). */
  async preCompact(input: JsonRecord | string = { transcript_path: TRANSCRIPT, trigger: 'auto' }, env: Readonly<Record<string, string>> = AS_ALPHA): Promise<unknown> {
    const result = await this.run('pre-compact', input, env);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    return result.stdout.length === 0 ? undefined : answerOf(result);
  }

  state(): Promise<string | undefined> {
    return this.kit.files.read(STATE);
  }
}

/** Adds a task owned by alpha and marks it done, the task end `set --status done` records; its id. */
async function finishTask(kit: CliHarness): Promise<string> {
  const added = await kit.run(['add', '--title', 'Ship it', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
  assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
  const id = /^ADDED (T\d+) /.exec(added.stdout[0] ?? '')?.[1] ?? '';
  const done = await kit.run(['set', id, '--status', 'done', '--note', 'shipped', '--evidence', 'abc1234', '--skill', 'none', '--followups', 'none', '--session', 'alpha']);
  assert.equal(done.code, EXIT.ok, done.stdout.join('\n'));
  return id;
}

/** The hook's one JSON line. */
/** A transcript whose last reply read a context of `tokens`. */
function contextOf(tokens: number): string {
  const reply = { type: 'assistant', isSidechain: false, message: { usage: { input_tokens: 2, cache_read_input_tokens: tokens - 2, output_tokens: 9 } } };
  return `${JSON.stringify({ type: 'user', isSidechain: false, message: { content: 'go' } })}\n${JSON.stringify(reply)}\n`;
}

function answerOf(result: CliResult): unknown {
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  assert.equal(result.stdout.length, 1, result.stdout.join('\n'));
  return JSON.parse(result.stdout[0] ?? '');
}

/** The kind an answer names, or undefined for one that names none. */
function kindOf(answer: unknown): unknown {
  return isRecord(answer) ? answer['kind'] : undefined;
}

describe('runCli: hook refresh-mid', () => {
  it("records a fresh start's first size as its baseline and asks only past real growth", async () => {
    const tab = new Tab({ ...TEAM, refresh: { tabTitle: false } });
    await tab.transcript('{}\n');
    const store = new RefreshStore(tab.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'refreshed', task: 'T1', at: '2030-01-08T09:59:00.000Z', baseline: null });
    assert.deepEqual(await tab.mid(130_000), { kind: 'wait', nextAt: 154_000 }, 'a fresh start over the threshold is not asked');
    assert.match((await tab.state()) ?? '', /"baseline":130000/);
    assert.deepEqual(await tab.mid(153_000), { kind: 'wait', nextAt: 154_000 });
    assert.equal(kindOf(await tab.mid(154_000)), 'ask');
  });

  it('asks a session on a 1M window at 120k, as a plain one: one threshold for every window', async () => {
    for (const model of ['opus[1m]', 'opus']) {
      const tab = new Tab({ ...TEAM, refresh: { tabTitle: false }, launch: { alpha: { model } } });
      await tab.transcript('{}\n');
      assert.deepEqual(await tab.mid(119_000), { kind: 'wait', nextAt: 120_000 }, model);
      assert.equal(kindOf(await tab.mid(120_000)), 'ask', model);
    }
  });

  it('asks a plain opus session that starts fresh past 120k once it grew 24k, never at 250k', async () => {
    const tab = new Tab({ ...TEAM, refresh: { tabTitle: false }, launch: { alpha: { model: 'opus' } } });
    await tab.transcript('{}\n');
    const store = new RefreshStore(tab.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    await store.setState('alpha', { phase: 'refreshed', task: 'T1', at: '2030-01-08T09:59:00.000Z', baseline: null });
    assert.deepEqual(await tab.mid(122_000), { kind: 'wait', nextAt: 146_000 }, 'its first measure is its baseline, no ask');
    assert.doesNotMatch((await tab.state()) ?? '', /largeWindow/);
    assert.equal(kindOf(await tab.mid(146_000)), 'ask');
  });

  it('asks at the team threshold whatever window the mod reports: a 1M one asks at 120k as a 200k one does', async () => {
    for (const window of [1_000_000, 200_000]) {
      const tab = new Tab();
      await tab.transcript('{}\n');
      assert.equal(kindOf(answerOf(await tab.run('refresh-mid', { tokens: 130_000, window }))), 'ask', String(window));
      assert.doesNotMatch((await tab.state()) ?? '', /largeWindow/);
    }
  });

  it("caps a session's own limit at 80% of the window the mod reports, or of 200k before one is (#1543)", async () => {
    const team = { ...TEAM, refresh: { tabTitle: false, sessionContextTokens: { alpha: 500_000 } } };
    const large = new Tab(team);
    await large.transcript('{}\n');
    assert.deepEqual(answerOf(await large.run('refresh-mid', { tokens: 300_000, window: 1_000_000 })), { kind: 'wait', nextAt: 500_000 });
    assert.deepEqual(await large.mid(400_000), { kind: 'wait', nextAt: 500_000 }, 'on the window kept when the mod sends none');
    assert.match(JSON.stringify(await large.mid(500_000)), /^\{"kind":"ask"/);
    const small = new Tab(team);
    await small.transcript('{}\n');
    assert.deepEqual(answerOf(await small.run('refresh-mid', { tokens: 100_000, window: 200_000 })), { kind: 'wait', nextAt: 160_000 });
    const unreported = new Tab(team);
    await unreported.transcript('{}\n');
    assert.deepEqual(await unreported.mid(100_000), { kind: 'wait', nextAt: 160_000 });
  });

  it("counts a window as unreported for another tab of the session, at its turn end and within a turn (#1543)", async () => {
    const tab = new Tab({ ...TEAM, refresh: { tabTitle: false, sessionContextTokens: { alpha: 900_000 } } });
    await tab.transcript(contextOf(160_000));
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { tokens: 100_000, window: 1_000_000 })), { kind: 'wait', nextAt: 800_000 });
    const stop = async (session: string): Promise<string> => {
      const result = await tab.kit.run(['hook', 'stop'], { env: AS_ALPHA, stdin: JSON.stringify({ session_id: session, cwd: APP, transcript_path: TRANSCRIPT, stop_hook_active: false }) });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      return result.stdout.join('\n');
    };
    assert.doesNotMatch(await stop(CLAUDE_SESSION), /refresh at/, 'the tab that reported 1M');
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { session_id: OTHER_TAB, tokens: 100_000 })), { kind: 'wait', nextAt: 160_000 });
    assert.match(await stop(OTHER_TAB), /your context is 160k \(refresh at 160k\)/);
  });

  it('leaves the window unrecorded in a state file a newer teamrig wrote, and decides by the one reported (#1543)', async () => {
    const tab = new Tab({ ...TEAM, refresh: { tabTitle: false, sessionContextTokens: { alpha: 500_000 } } });
    await tab.transcript('{}\n');
    const newer = '{"v":4,"phase":"boundary","task":"T3","at":"x","finished":1,"ask":null,"later":true}\n';
    await tab.kit.files.write(STATE, newer);
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { tokens: 100_000, window: 1_000_000 })), { kind: 'wait', nextAt: 500_000 });
    assert.equal(tab.kit.files.get(STATE), newer);
  });

  it('records the window the mod reports, before any phase too, and keeps it when a mod sends none (#1543)', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    const store = new RefreshStore(tab.kit.files, { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') });
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { tokens: 40_000, window: 1_000_000 })), { kind: 'wait', nextAt: 120_000 });
    assert.deepEqual([await store.state('alpha'), await store.window('alpha', CLAUDE_SESSION)], [undefined, { window: 1_000_000, windowHostSession: CLAUDE_SESSION }]);
    assert.deepEqual(await tab.mid(50_000), { kind: 'wait', nextAt: 120_000 });
    assert.deepEqual(await store.window('alpha', CLAUDE_SESSION), { window: 1_000_000, windowHostSession: CLAUDE_SESSION }, 'a mod that sends none leaves it');
    assert.match(JSON.stringify(answerOf(await tab.run('refresh-mid', { tokens: 130_000, window: 200_000 }))), /^\{"kind":"ask"/);
    assert.deepEqual(await store.window('alpha', CLAUDE_SESSION), { window: 200_000, windowHostSession: CLAUDE_SESSION }, 'a new window replaces it');
    assert.equal((await store.state('alpha'))?.phase, 'asked', 'beside the ask');
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { tokens: 131_000, window: 'large' })), { kind: 'wait', nextAt: 154_000 });
    assert.deepEqual(await store.window('alpha', CLAUDE_SESSION), { window: 200_000, windowHostSession: CLAUDE_SESSION }, 'a window it cannot read is none');
  });

  it('asks within the turn once the context reaches the threshold, and the turn end asks once more until the handover is written', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    assert.deepEqual(await tab.mid(100_000), { kind: 'wait', nextAt: 120_000 });
    assert.equal(await tab.state(), undefined, 'nothing recorded under the threshold');

    const asked = await tab.mid(130_000);
    assert.deepEqual(asked, {
      kind: 'ask',
      text: ASK_130K,
      nextAt: 154_000,
    });
    assert.match((await tab.state()) ?? '', /"phase":"asked","task":null,.*"tokens":130000,.*"midTurn":true/);
    assert.deepEqual(await tab.mid(140_000), { kind: 'wait', nextAt: 154_000 }, 'not at every tool');

    const stop = await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: false });
    assert.match(JSON.stringify(answerOf(stop)), /"decision":"block","reason":"teamrig: the refresh asked within this turn at 130k is still due, so refresh now/);
    assert.match((await tab.state()) ?? '', /"midTurn":false/);

    await tab.kit.files.write(HANDOVER, '# In progress\n');
    assert.equal((await tab.kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(answerOf(await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: true })), {
      systemMessage: 'teamrig: app-alpha wrote its handover; type /clear for a fresh start',
    });
  });

  it('takes the handover of a refresh asked within the turn after a task ended since, and announces it (T1666)', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    assert.deepEqual(await tab.mid(130_000), { kind: 'ask', text: ASK_130K, nextAt: 154_000 });
    const id = await finishTask(tab.kit);
    await tab.kit.files.write(HANDOVER, '# In progress\n');
    const ready = await tab.kit.run(['refresh', '--ready', '--session', 'alpha']);
    assert.equal(ready.code, EXIT.ok, ready.stdout.join('\n'));
    assert.deepEqual(answerOf(await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: true })), {
      systemMessage: `teamrig: app-alpha finished ${id} and wrote its handover; type /clear for a fresh start`,
    });
  });

  it('keeps a handover marked ready when the tool result of the refresh --ready call is past the ask, and the turn end announces it (T2425)', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    await tab.mid(130_000);
    await tab.kit.files.write(HANDOVER, '# In progress\n');
    assert.equal((await tab.kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(await tab.mid(160_000), OFF, 'past the re-ask size of 154k, yet no ask');
    assert.match((await tab.state()) ?? '', /"phase":"ready",.*"noticed":false/);
    assert.deepEqual(answerOf(await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: true })), {
      systemMessage: 'teamrig: app-alpha wrote its handover; type /clear for a fresh start',
    });
  });

  it('announces a handover marked ready before a task ended, at the turn end after it (T1666)', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    await tab.mid(130_000);
    await tab.kit.files.write(HANDOVER, '# In progress\n');
    assert.equal((await tab.kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    await finishTask(tab.kit);
    assert.deepEqual(answerOf(await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: true })), {
      systemMessage: 'teamrig: app-alpha wrote its handover; type /clear for a fresh start',
    });
  });

  it('asks while background work the session started still runs, naming it, and plainly once it reported back', async () => {
    const running = new Tab();
    await running.transcript(BACKGROUND_START);
    const line = 'A background task you started still runs: say in the handover what its result still needs; the fresh start waits until it reports back. ';
    assert.deepEqual(await running.mid(130_000), { kind: 'ask', text: ASK_130K.replace('Then end your turn', `${line}Then end your turn`), nextAt: 154_000 });
    const ended = new Tab();
    await ended.transcript(BACKGROUND_START + BACKGROUND_END);
    assert.deepEqual(await ended.mid(130_000), { kind: 'ask', text: ASK_130K, nextAt: 154_000 });
  });

  it('asks plainly on a host that keeps no transcript it can read, whose background work it cannot see', async () => {
    const tab = new Tab();
    await tab.transcript(BACKGROUND_START);
    const bare: HostSource = HOOKS_ONLY_HOST;
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { tokens: 130_000 }, AS_ALPHA, bare)), { kind: 'ask', text: ASK_130K, nextAt: 154_000 });
  });

  it('asks for nothing outside a team session, with refresh off, or on input it cannot read', async () => {
    const tab = new Tab();
    assert.deepEqual(answerOf(await tab.run('refresh-mid', { tokens: 130_000 }, {})), OFF, 'no team session');
    assert.deepEqual(await tab.mid('130k'), OFF);
    assert.deepEqual(answerOf(await tab.run('refresh-mid', 'not json')), OFF);
    assert.deepEqual(await new Tab({ ...TEAM, refresh: { enabled: false } }).mid(130_000), OFF);
    assert.deepEqual(await new Tab(null).mid(130_000), OFF, 'no config');
    assert.equal(await tab.state(), undefined);
  });
});

/** The hold of an automatic compaction once for the refresh (T4119), at `size` ('170k'). */
function heldOnce(size: string): string {
  return `teamrig: compaction is held back once for a context refresh (now ${size}): the turn end asks for the handover and the fresh start follows it`;
}

/** A tab whose handover, asked at 130k within a turn, was written and announced, and whose restart never came. */
async function announcedTab(): Promise<Tab> {
  const tab = new Tab();
  await tab.transcript('{}\n');
  await tab.mid(130_000);
  await tab.kit.files.write(HANDOVER, '## State\n\n## Next steps\n');
  assert.deepEqual(answerOf(await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: true })), {
    systemMessage: 'teamrig: app-alpha wrote its handover; type /clear for a fresh start',
  });
  return tab;
}

describe('runCli: hook compact-check', () => {
  it('holds the first compaction back once for the refresh with none pending, and the turn end asks for the handover (T4119)', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    assert.deepEqual(await tab.compact(170_000, 200_000), { kind: 'skip', reason: heldOnce('170k') });
    const held = (await tab.state()) ?? '';
    assert.match(held, /"phase":"asked",.*"tokens":170000,.*"midTurn":true/);
    assert.match(held, /"compactHeld":true/);
    const stop = await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: false });
    assert.match(JSON.stringify(answerOf(stop)), /"decision":"block","reason":"teamrig: the refresh asked within this turn at 170k is still due/);
    assert.deepEqual(await tab.compact(185_000, 200_000), GO, 'never held back twice: at the ceiling it goes');
  });

  it('holds it back once past the ceiling when an announced restart never came, and lets the next one go (T4117)', async () => {
    const tab = await announcedTab();
    assert.deepEqual(await tab.compact(190_000, 200_000), { kind: 'skip', reason: heldOnce('190k') });
    assert.match((await tab.state()) ?? '', /"compactHeld":true/);
    await tab.kit.files.write(HANDOVER, '## State\n\nnewer\n\n## Next steps\n');
    assert.equal(((await tab.run('stop', { transcript_path: TRANSCRIPT, stop_hook_active: true })).stdout[0] ?? '').includes('wrote its handover'), true);
    assert.match((await tab.state()) ?? '', /"phase":"ready",.*"noticed":true,.*"compactHeld":true/);
    assert.deepEqual(await tab.compact(190_000, 200_000), GO, 'the restart still did not come');
  });

  it('holds the compaction until the ceiling while the handover is asked for or written, and lets it go otherwise', async () => {
    const tab = new Tab();
    await tab.transcript('{}\n');
    await tab.mid(130_000);
    assert.deepEqual(await tab.compact(170_000, 200_000), {
      kind: 'skip',
      reason: 'teamrig: the handover is asked for and the fresh start follows this turn, so compaction waits until 185k (now 170k)',
    });
    assert.deepEqual(await tab.compact(185_000, 200_000), GO, 'at the ceiling');
    assert.deepEqual(await tab.compact(170_000, 180_000), GO, 'a window no larger than the ceiling');

    await tab.kit.files.write(HANDOVER, '# In progress\n');
    assert.equal((await tab.kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.match(JSON.stringify(await tab.compact(170_000, 200_000)), /"kind":"skip","reason":"teamrig: the handover is written and/);
  });

  it('lets the compaction go outside a team session, with refresh off, or on input it cannot read', async () => {
    const tab = new Tab();
    await tab.mid(130_000);
    assert.deepEqual(answerOf(await tab.run('compact-check', { tokens: 170_000, window: 200_000 }, {})), GO, 'no team session');
    assert.deepEqual(await tab.compact(170_000, undefined), GO);
    assert.deepEqual(answerOf(await tab.run('compact-check', 'not json')), GO);
    assert.deepEqual(await new Tab({ ...TEAM, refresh: { enabled: false } }).compact(170_000, 200_000), GO);
  });
});

/** A main-thread reply whose context was `tokens`, as Claude Code writes it to the transcript. */
function replyLine(tokens: number): string {
  const usage = { input_tokens: 1, cache_read_input_tokens: tokens - 1, output_tokens: 50 };
  return `${JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', usage } })}\n`;
}

/** A tool result line of about `bytes` bytes. */
function resultLine(bytes: number): string {
  return `${JSON.stringify({ type: 'user', isSidechain: false, message: { content: 'x'.repeat(bytes) } })}\n`;
}

describe('runCli: hook pre-compact', () => {
  it("holds Claude Code's first own compaction back once for the refresh, recording the ask, and never twice (T4119)", async () => {
    const tab = new Tab();
    await tab.transcript(replyLine(170_000));
    assert.deepEqual(await tab.preCompact(), { decision: 'block', reason: heldOnce('170k') });
    assert.match((await tab.state()) ?? '', /"compactHeld":true/);
    assert.match(JSON.stringify(await tab.preCompact()), /"reason":"teamrig: the handover is asked for and/, 'the ask it recorded holds under the ceiling');
    assert.equal(await tab.preCompact({ transcript_path: TRANSCRIPT, trigger: 'manual' }), undefined, 'a /compact the user typed');
    await tab.transcript(replyLine(170_000) + resultLine(45_000));
    assert.equal(await tab.preCompact(), undefined, 'at the ceiling, not held back again');
  });

  it("holds Claude Code's own compaction under the ceiling while the handover is asked for or written, on the transcript's estimate", async () => {
    const tab = new Tab();
    await tab.transcript(replyLine(170_000));
    await tab.mid(130_000);
    assert.deepEqual(await tab.preCompact(), {
      decision: 'block',
      reason: 'teamrig: the handover is asked for and the fresh start follows this turn, so compaction waits until 185k (now 170k)',
    });
    assert.equal(await tab.preCompact({ transcript_path: TRANSCRIPT, trigger: 'manual' }), undefined, 'a /compact the user typed');

    await tab.kit.files.write(HANDOVER, '# In progress\n');
    assert.equal((await tab.kit.run(['refresh', '--ready', '--session', 'alpha'])).code, EXIT.ok);
    assert.match(JSON.stringify(await tab.preCompact()), /"decision":"block","reason":"teamrig: the handover is written and/);

    // 45,000 bytes since the reply read at least 15,000 tokens more: 185k, the ceiling.
    await tab.transcript(replyLine(170_000) + resultLine(45_000));
    assert.equal(await tab.preCompact(), undefined, 'at the ceiling');
  });

  it('holds it while the handover is asked for to 80% of the window the mod is told, and the classic hook to the ceiling', async () => {
    const tab = new Tab();
    await tab.transcript(replyLine(400_000));
    assert.equal(kindOf(answerOf(await tab.run('refresh-mid', { tokens: 130_000, window: 1_000_000 }))), 'ask');
    const held = 'teamrig: the handover is asked for and the fresh start follows this turn, so compaction waits until 800k (now 400k)';
    assert.deepEqual(await tab.compact(400_000, 1_000_000), { kind: 'skip', reason: held }, 'the mod, told the window');
    // A /model switch keeps the host session, so a stored 1M window may be stale: held to 800k on a 200k window, nothing would compact.
    assert.equal(await tab.preCompact(), undefined, 'the classic hook, with a stored 1M window and no current report: the ceiling');
  });

  it('lets the compaction go on a host that keeps no transcript it can read, never by a refusal', async () => {
    const tab = new Tab();
    await tab.transcript(replyLine(170_000));
    await tab.mid(130_000);
    assert.notEqual(await tab.preCompact(), undefined, 'held on the shipped host');
    // Its hooks still run: every other port is missing.
    const bare: HostSource = HOOKS_ONLY_HOST;
    const result = await tab.run('pre-compact', { transcript_path: TRANSCRIPT, trigger: 'auto' }, AS_ALPHA, bare);
    assert.deepEqual({ code: result.code, stdout: result.stdout }, { code: EXIT.ok, stdout: [] });
  });

  it('lets the compaction go outside a team session, with refresh off, without a reply in the transcript, or on input it cannot read', async () => {
    const tab = new Tab();
    await tab.transcript(replyLine(170_000));
    await tab.mid(130_000);
    assert.equal(await tab.preCompact(undefined, {}), undefined, 'no team session');
    assert.equal(await tab.preCompact({ trigger: 'auto' }), undefined, 'no transcript path');
    assert.equal(await tab.preCompact({ transcript_path: join(USER_HOME, 'missing.jsonl'), trigger: 'auto' }), undefined, 'no transcript');
    assert.equal(await tab.preCompact('not json'), undefined);
    await tab.transcript('{}\n');
    assert.equal(await tab.preCompact(), undefined, 'no reply with usage');

    const off = new Tab({ ...TEAM, refresh: { enabled: false } });
    await off.transcript(replyLine(170_000));
    await off.kit.files.write(STATE, (await tab.state()) ?? '');
    assert.equal(await off.preCompact(), undefined, 'refresh off, with the ask still on record');
  });
});
