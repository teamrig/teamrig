import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { TabNeedStore, type TabNeed } from '../tabs/need.ts';
import { APP, CLAUDE_SESSION, CliHarness, TEAM, TEAM_HOME, USER_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { normalisePath } from '../testing/memory-files.ts';
import { OvertakenFiles } from '../testing/overtaken-files.ts';
import { EXIT } from './runtime.ts';

const TABS = join(TEAM_HOME, 'state', 'tabs');
const TAB_ASKS = join(TEAM_HOME, 'state', 'tab-asks.stamp');
const TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${CLAUDE_SESSION}.jsonl`);
const ALPHA = { TEAMRIG_SESSION: 'alpha' };
const SINCE = '2030-01-08T10:00:00.000Z';
const CLAUDE_PID = 7000;

function payload(event: string, fields: JsonRecord = {}): string {
  return JSON.stringify({ hook_event_name: event, session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT, ...fields });
}

function tabOf(kit: CliHarness): Promise<TabNeed | undefined> {
  return new TabNeedStore(kit.files, { tabs: TABS, tabAsks: TAB_ASKS }).read('alpha');
}

/** Runs tab-status on `stdin` in a resident teamrig whose client leaves and runs `later` itself once the run has read the tab file. */
async function overtaken(kit: CliHarness, stdin: string, later: string): Promise<void> {
  let waits = true;
  const files = new OvertakenFiles(kit.files, join(TABS, 'alpha.json'), async () => {
    waits = false;
    assert.equal((await kit.run(['hook', 'tab-status'], { stdin: later, env: ALPHA })).code, EXIT.ok);
  });
  await kit.run(['hook', 'tab-status'], { stdin, env: ALPHA, files, mayActOnce: () => false, mayWriteState: () => waits });
  assert.equal(files.overtaken, true, 'the run read the tab file');
  assert.equal(files.written().includes(normalisePath(join(TABS, 'alpha.json'))), false, 'the late run left the tab file');
}

const WORKING: TabNeed = { session: 'alpha', state: 'working', kind: null, text: null, task: null, pid: CLAUDE_PID, since: SINCE };

describe('hooks: the tab file', () => {
  it('records a permission prompt with tab status off, then clears it at the tool end, and the session end removes it', async () => {
    const kit = new CliHarness(TEAM);
    const asked = payload('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'teamrig merge T12' } });
    assert.equal((await kit.run(['hook', 'tab-status'], { stdin: asked, env: ALPHA })).code, EXIT.ok);
    assert.deepEqual(await tabOf(kit), { ...WORKING, state: 'waiting', kind: 'permission', text: 'Bash: teamrig merge T12', task: 'T12' });
    kit.clock.advance(60_000);
    await kit.run(['hook', 'tool-end'], { stdin: payload('PostToolUse', { tool_name: 'Bash' }), env: ALPHA });
    assert.deepEqual(await tabOf(kit), { ...WORKING, since: '2030-01-08T10:01:00.000Z' });
    await kit.run(['hook', 'tab-status'], { stdin: payload('SessionEnd'), env: ALPHA });
    assert.equal(await tabOf(kit), undefined);
    assert.deepEqual(kit.files.paths().filter((path) => path.includes('tabs')), []);
  });

  it('records a question and a decision at the turn end, and a plain end as ready', async () => {
    const kit = new CliHarness(TEAM);
    const question = payload('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Friday or Monday?' }] } });
    await kit.run(['hook', 'tab-status'], { stdin: question, env: ALPHA });
    assert.deepEqual(await tabOf(kit), { ...WORKING, state: 'waiting', kind: 'question', text: 'Friday or Monday?' });
    const decision = payload('Stop', { stop_hook_active: false, last_assistant_message: 'T4 is ready.\n\nDecision needed: ship it?' });
    await kit.run(['hook', 'stop'], { stdin: decision, env: ALPHA });
    assert.deepEqual(await tabOf(kit), { ...WORKING, state: 'decision', kind: 'decision', text: 'Decision needed: ship it?', task: 'T4' });
    await kit.run(['hook', 'stop'], { stdin: payload('Stop', { stop_hook_active: false, last_assistant_message: 'Shipped.' }), env: ALPHA });
    assert.deepEqual(await tabOf(kit), { ...WORKING, state: 'ready' });
  });

  it('records ready after an automatic compaction that started on an empty prompt, and working after one inside a turn (#1065)', async () => {
    const kit = new CliHarness(TEAM);
    const compact = async (): Promise<void> => {
      await kit.run(['hook', 'tab-status'], { stdin: payload('PreCompact', { trigger: 'auto' }), env: ALPHA });
      assert.equal((await tabOf(kit))?.state, 'compacting');
      await kit.run(['hook', 'tab-status'], { stdin: payload('PostCompact', { trigger: 'auto' }), env: ALPHA });
    };
    await kit.run(['hook', 'stop'], { stdin: payload('Stop', { stop_hook_active: false }), env: ALPHA });
    await compact();
    assert.equal((await tabOf(kit))?.state, 'ready');
    await kit.run(['hook', 'tab-status'], { stdin: payload('UserPromptSubmit', { prompt: 'go' }), env: ALPHA });
    await compact();
    assert.equal((await tabOf(kit))?.state, 'working');
  });

  it('records a decision again, with its ask, after an automatic compaction that started while the tab put it to the user (#1065)', async () => {
    const kit = new CliHarness(TEAM);
    const decision = payload('Stop', { stop_hook_active: false, last_assistant_message: 'T4 is ready.\n\nDecision needed: ship it?' });
    await kit.run(['hook', 'stop'], { stdin: decision, env: ALPHA });
    const asked = { ...WORKING, state: 'decision', kind: 'decision', text: 'Decision needed: ship it?', task: 'T4' } as const;
    assert.deepEqual(await tabOf(kit), asked);
    await kit.run(['hook', 'tab-status'], { stdin: payload('PreCompact', { trigger: 'auto' }), env: ALPHA });
    assert.deepEqual(await tabOf(kit), { ...WORKING, state: 'compacting' }, "the compaction's start rewrites the ask away");
    kit.clock.advance(60_000);
    await kit.run(['hook', 'tab-status'], { stdin: payload('PostCompact', { trigger: 'auto' }), env: ALPHA });
    assert.deepEqual(await tabOf(kit), { ...asked, since: '2030-01-08T10:01:00.000Z' });
  });

  it("writes nothing at a compaction's start or end in a run that may not act once, so the run that may keeps the ask (T7732)", async () => {
    const kit = new CliHarness(TEAM);
    const decision = payload('Stop', { stop_hook_active: false, last_assistant_message: 'T4 is ready.\n\nDecision needed: ship it?' });
    await kit.run(['hook', 'stop'], { stdin: decision, env: ALPHA });
    const asked = await tabOf(kit);
    assert.equal(asked?.state, 'decision');
    let asks = 0;
    const mayActOnce = (): boolean => {
      asks += 1;
      return false;
    };
    const tabFiles = (): (readonly [string, string | undefined])[] => kit.files.paths().filter((path) => path.includes('tabs')).map((path) => [path, kit.files.get(path)] as const);
    for (const event of ['PreCompact', 'PostCompact']) {
      const stdin = payload(event, { trigger: 'auto' });
      const before = tabFiles();
      const served = await kit.run(['hook', 'tab-status'], { stdin, env: ALPHA, mayActOnce });
      assert.deepEqual([served.code, served.stdout], [EXIT.ok, []]);
      assert.deepEqual(tabFiles(), before, event);
      await kit.run(['hook', 'tab-status'], { stdin, env: ALPHA });
    }
    assert.equal(asks, 2);
    assert.deepEqual(await tabOf(kit), asked);
    await kit.run(['hook', 'tab-status'], { stdin: payload('UserPromptSubmit', { prompt: 'go' }), env: ALPHA, mayActOnce });
    assert.equal(asks, 2, 'every other event asks nothing, so its run stays served');
  });

  it("keeps what a later event's own run left when a served run goes on after its client left (T8481)", async () => {
    const prompt = payload('UserPromptSubmit', { prompt: 'go' });
    const asked = payload('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    const wrote = new CliHarness(TEAM);
    await overtaken(wrote, prompt, asked);
    assert.equal((await tabOf(wrote))?.state, 'waiting', 'the later event wrote its state');
    const same = new CliHarness(TEAM);
    await same.run(['hook', 'tab-status'], { stdin: prompt, env: ALPHA });
    await overtaken(same, asked, prompt);
    assert.deepEqual(await tabOf(same), WORKING, 'the later event found its state there already');
    const ended = new CliHarness(TEAM);
    await ended.run(['hook', 'tab-status'], { stdin: prompt, env: ALPHA });
    await overtaken(ended, asked, payload('SessionEnd'));
    assert.equal(await tabOf(ended), undefined, 'the later event removed the file');
  });

  it('keeps the file a resumed session wrote when the served run of its earlier end goes on (T8481)', async () => {
    const kit = new CliHarness(TEAM);
    await overtaken(kit, payload('SessionEnd'), payload('UserPromptSubmit', { prompt: 'go' }));
    assert.deepEqual(await tabOf(kit), WORKING);
  });

  it('keeps the file for an event that changes nothing, and writes none for a tab that is no session or on an error', async () => {
    const kit = new CliHarness(TEAM);
    await kit.run(['hook', 'tab-status'], { stdin: payload('UserPromptSubmit', { prompt: 'go' }), env: ALPHA });
    await kit.run(['hook', 'tab-status'], { stdin: payload('PreToolUse', { tool_name: 'Bash' }), env: ALPHA });
    assert.deepEqual(await tabOf(kit), WORKING);
    const stranger = new CliHarness(TEAM);
    await stranger.run(['hook', 'tab-status'], { stdin: payload('PermissionRequest', { tool_name: 'Bash' }) });
    assert.deepEqual(stranger.files.paths().filter((path) => path.includes('tabs')), []);
    const broken = new CliHarness(TEAM);
    const faulty = new FaultyFiles(broken.files).fail('write', join(TABS, 'alpha.json'), systemError('EACCES'));
    const result = await broken.run(['hook', 'tab-status'], { stdin: payload('PermissionRequest', { tool_name: 'Bash' }), env: ALPHA, files: faulty });
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, []]);
  });

  it('lets the tool end and the turn end answer as ever when the tab file cannot be written', async () => {
    const kit = new CliHarness(TEAM);
    const faulty = new FaultyFiles(kit.files).fail('write', join(TABS, 'alpha.json'), systemError('EACCES'));
    const toolEnd = await kit.run(['hook', 'tool-end'], { stdin: payload('PostToolUse', { tool_name: 'Bash' }), env: ALPHA, files: faulty });
    assert.deepEqual([toolEnd.code, toolEnd.stderr], [EXIT.ok, []]);
    const stop = await kit.run(['hook', 'stop'], { stdin: payload('Stop', { stop_hook_active: false, last_assistant_message: 'Shipped.' }), env: ALPHA, files: faulty });
    assert.deepEqual([stop.code, stop.stderr], [EXIT.ok, []]);
    assert.equal(await tabOf(kit), undefined);
  });
});
