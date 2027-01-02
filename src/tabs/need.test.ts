import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import type { HookEvent } from '../ports/host/index.ts';
import { hookEventOf } from '../testing/host.ts';
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { askOf, formatTabNeed, NEED_TEXT_MAX_CHARS, parseTabNeed, TabNeedStore, tabNeedOf, taskOf, type TabNeed } from './need.ts';

const PATHS = { tabs: join('/', 'team', 'state', 'tabs'), tabAsks: join('/', 'team', 'state', 'tab-asks.stamp') };
const SINCE = '2030-01-08T10:00:00.000Z';
const ALWAYS = (): boolean => true;
const WAITING: TabNeed = { session: 'alpha', state: 'waiting', kind: 'permission', text: 'Bash: npm test', task: null, pid: 6900, since: SINCE };

/** The hook event the shipped host's bridge reads from the host's event `name` with these payload `fields`. */
function event(name: string, fields: JsonRecord = {}): HookEvent {
  return hookEventOf({ hook_event_name: name, ...fields });
}

describe('askOf', () => {
  it('names a permission prompt by its tool and the input field that says most', () => {
    assert.deepEqual(askOf(event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'git push origin t1', description: 'Push' } })), { kind: 'permission', text: 'Bash: git push origin t1' });
    assert.deepEqual(askOf(event('PermissionRequest', { tool_name: 'Edit', tool_input: { file_path: 'src/a.ts' } })), { kind: 'permission', text: 'Edit: src/a.ts' });
    assert.deepEqual(askOf(event('PermissionRequest', { tool_name: 'mcp__x__y', tool_input: { count: 3 } })), { kind: 'permission', text: 'mcp__x__y' });
  });

  it('names a question by its first question, a plan by its plain words', () => {
    const questions = [{ question: 'Ship T12 now?', options: [] }, { question: 'Second?' }];
    assert.deepEqual(askOf(event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions } })), { kind: 'question', text: 'Ship T12 now?' });
    assert.deepEqual(askOf(event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: {} })), { kind: 'question', text: 'a question' });
    assert.deepEqual(askOf(event('PreToolUse', { tool_name: 'ExitPlanMode', tool_input: { plan: '...' } })), { kind: 'question', text: 'a plan to approve' });
  });

  it('asks nothing on a tool that does not stop the turn, nor on a prototype key as a tool name', () => {
    assert.equal(askOf(event('PreToolUse', { tool_name: 'Bash' })), undefined);
    assert.equal(askOf(event('PreToolUse', { tool_name: 'toString' })), undefined);
    assert.equal(askOf(event('PostToolUse', { tool_name: 'AskUserQuestion' })), undefined);
    assert.equal(askOf(event('UserPromptSubmit', { prompt: 'hi' })), undefined);
  });

  it('names an MCP form by its message, else its server', () => {
    assert.deepEqual(askOf(event('Elicitation', { message: 'Sign in to Acme', mcp_server_name: 'acme' })), { kind: 'elicitation', text: 'Sign in to Acme' });
    assert.deepEqual(askOf(event('Elicitation', { mcp_server_name: 'acme' })), { kind: 'elicitation', text: 'acme' });
  });

  it('names a decision by its line without markup, and a plain end asks nothing', () => {
    const message = 'Done.\n```\nDecision needed: shown, not asked\n```\n**Decision needed: merge T7 today?**\nMore.';
    assert.deepEqual(askOf(event('Stop', { last_assistant_message: message })), { kind: 'decision', text: 'Decision needed: merge T7 today?' });
    assert.deepEqual(askOf(event('Stop', { last_assistant_message: '## Decision needed: pick A' })), { kind: 'decision', text: 'Decision needed: pick A' });
    assert.equal(askOf(event('Stop', { last_assistant_message: 'All done.' })), undefined);
  });

  it('names an API error by its code', () => {
    assert.deepEqual(askOf(event('StopFailure', { error: 'overloaded' })), { kind: 'error', text: 'overloaded' });
    assert.deepEqual(askOf(event('StopFailure')), { kind: 'error', text: 'an API error' });
  });

  it('strips controls, folds white space and cuts a long text with an ellipsis', () => {
    const long = 'x'.repeat(NEED_TEXT_MAX_CHARS + 20);
    const asked = askOf(event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: `a\u001b[31m  b\n${long}` } }));
    assert.equal(asked?.text.startsWith('Bash: a [31m b x'), true);
    assert.equal(Array.from(asked?.text ?? '').length, NEED_TEXT_MAX_CHARS);
    assert.equal(asked?.text.endsWith('…'), true);
  });
});

describe('taskOf', () => {
  it('takes the first task id of the first text that names one', () => {
    assert.equal(taskOf('merge T12 and T13'), 'T12');
    assert.equal(taskOf('no id here', undefined, 'for T9'), 'T9');
    assert.equal(taskOf('BT12 or T12x'), null);
    assert.equal(taskOf(undefined), null);
  });
});

describe('tabNeedOf', () => {
  it('records the ask, its task from the text or the whole message, and nothing for an event that asks nothing', () => {
    assert.deepEqual(tabNeedOf('alpha', 'waiting', event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } }), 6900, SINCE), WAITING);
    const decided = tabNeedOf('alpha', 'decision', event('Stop', { last_assistant_message: 'T44 is ready.\nDecision needed: ship it?' }), 6900, SINCE);
    assert.deepEqual(decided, { ...WAITING, state: 'decision', kind: 'decision', text: 'Decision needed: ship it?', task: 'T44' });
    assert.deepEqual(tabNeedOf('alpha', 'working', event('PostToolUse'), null, SINCE), { session: 'alpha', state: 'working', kind: null, text: null, task: null, pid: null, since: SINCE });
  });
});

describe('parseTabNeed', () => {
  it('reads what formatTabNeed wrote, an ask or none', () => {
    assert.deepEqual(parseTabNeed(formatTabNeed(WAITING)), WAITING);
    const clear: TabNeed = { ...WAITING, state: 'ready', kind: null, text: null, pid: null };
    assert.deepEqual(parseTabNeed(formatTabNeed(clear)), clear);
  });

  it('reads a damaged file, another format or a bad field as absent', () => {
    const line = (fields: JsonRecord): string => JSON.stringify({ v: 1, ...WAITING, ...fields });
    const bad = ['{not json', JSON.stringify({ ...WAITING, v: 2 }), line({ session: 3 }), line({ state: 'asleep' }), line({ kind: 'other' }), line({ kind: undefined })];
    for (const text of [...bad, line({ text: 4 }), line({ task: 5 }), line({ pid: 0 }), line({ pid: '6900' }), line({ since: 'today' })]) {
      assert.equal(parseTabNeed(text), undefined, text);
    }
  });
});

describe('TabNeedStore', () => {
  it('writes a change, skips a rewrite that changes only the time, reads all and removes', async () => {
    const files = new MemoryFiles();
    const store = new TabNeedStore(files, PATHS);
    assert.deepEqual(await store.readAll(), []);
    assert.equal(await store.record(WAITING, ALWAYS), true);
    assert.equal(await store.record({ ...WAITING, since: '2030-01-08T10:05:00.000Z' }, ALWAYS), false);
    assert.deepEqual(await store.read('alpha'), WAITING);
    const bravo: TabNeed = { ...WAITING, session: 'bravo', state: 'working', kind: null, text: null };
    assert.equal(await store.record(bravo, ALWAYS), true);
    await files.write(join(PATHS.tabs, 'damaged.json'), '{not json');
    await files.write(join(PATHS.tabs, 'notes.txt'), 'x');
    assert.deepEqual(await store.readAll(), [WAITING, bravo]);
    assert.equal(await store.remove('alpha', ALWAYS), true);
    assert.equal(await store.remove('alpha', ALWAYS), false);
    const left = [PATHS.tabAsks, join(PATHS.tabs, 'bravo.json'), join(PATHS.tabs, 'damaged.json'), join(PATHS.tabs, 'notes.txt')];
    assert.deepEqual(files.paths().sort(), left.map(normalisePath).sort());
  });

  it('stamps an ask that begins, changes or ends, after the tab file, and no plain change of state (#4017)', async () => {
    const files = new MemoryFiles();
    const store = new TabNeedStore(files, PATHS);
    const stamps = async (change: () => Promise<boolean>): Promise<boolean> => {
      const before = await files.stamp(PATHS.tabAsks);
      assert.equal(await change(), true, 'the tab file changed');
      return (await files.stamp(PATHS.tabAsks)) !== before;
    };
    const working: TabNeed = { ...WAITING, state: 'working', kind: null, text: null };
    assert.equal(await stamps(() => store.record(working, ALWAYS)), false, 'a turn starts');
    assert.equal(await stamps(() => store.record({ ...working, state: 'ready' }, ALWAYS)), false, 'a turn ends');
    assert.equal(await stamps(() => store.record(WAITING, ALWAYS)), true, 'an ask begins');
    assert.equal(await stamps(() => store.record({ ...WAITING, task: 'T1' }, ALWAYS)), true, 'an ask changes');
    assert.equal(await stamps(() => store.record({ ...WAITING, task: 'T1', pid: 6901 }, ALWAYS)), true, 'its process changes, so an ask read as ended lives');
    assert.equal(await stamps(() => store.record(working, ALWAYS)), true, 'an ask ends');
    assert.equal(await stamps(() => store.remove('alpha', ALWAYS)), false, 'a session that asks nothing ends');
    assert.equal(await stamps(() => store.record(WAITING, ALWAYS)), true);
    const changeOf = async (path: string): Promise<number> => Number((await files.stamp(path))?.split(':')[1]);
    assert.ok((await changeOf(store.pathOf('alpha'))) < (await changeOf(PATHS.tabAsks)), 'the stamp comes after the tab file');
    assert.equal(await stamps(() => store.remove('alpha', ALWAYS)), true, 'an asking session ends');
    assert.equal(await stamps(() => store.record({ ...WAITING, pid: 6901 }, ALWAYS)), true);
    assert.equal(await stamps(() => store.removeOf('alpha', 6901)), true, 'an asking session is closed');
  });

  it('changes neither the tab file nor the ask stamp once its caller may not write, and removes none then (T8481)', async () => {
    const files = new MemoryFiles();
    const store = new TabNeedStore(files, PATHS);
    const never = (): boolean => false;
    assert.equal(await store.record(WAITING, never), false);
    assert.deepEqual(files.paths(), []);
    await store.record(WAITING, ALWAYS);
    const stamp = await files.stamp(PATHS.tabAsks);
    assert.equal(await store.record({ ...WAITING, state: 'working', kind: null, text: null }, never), false);
    assert.equal(await store.remove('alpha', never), false);
    assert.deepEqual([await store.read('alpha'), await files.stamp(PATHS.tabAsks)], [WAITING, stamp]);
  });
});
