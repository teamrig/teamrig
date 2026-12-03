import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import type { HookEvent } from '../ports/host/index.ts';
import { hookEventOf } from '../testing/host.ts';
import { shippedTranscripts } from '../testing/shipped-transcripts.ts';
import {
  asksDecision,
  DECISION_MARKER,
  firstPromptOf,
  helpersRun,
  readyWaitsOnHelpers,
  TAB_CIRCLES,
  tabChangeOf,
  tabTitle,
  TITLE_MAX_CHARS,
  titleText,
  topicOf,
  type TabChange,
  type TabEvent,
} from './status.ts';

const reader = shippedTranscripts();
/** The host's name, the topic when nothing better names the session. */
const HOST = 'Codex CLI';

/** The hook event the shipped host's bridge reads from the host's event `name` with these payload `fields`. */
function event(name: string, fields: JsonRecord = {}): HookEvent {
  return hookEventOf({ hook_event_name: name, ...fields });
}

function entries(...lines: readonly object[]): string {
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
}

function typed(content: unknown, extra: JsonRecord = {}): JsonRecord {
  return { type: 'user', message: { role: 'user', content }, ...extra };
}

describe('asksDecision', () => {
  it('finds the marker at the start of any line, bare, bold or as a heading', () => {
    for (const message of [
      `${DECISION_MARKER} keep logs 30 days or 90?`,
      `Two options, a and b.\n${DECISION_MARKER} a or b?\n\nThe rest of the summary.`,
      `Two options.\r\n**${DECISION_MARKER}** a or b?`,
      `## ${DECISION_MARKER} a or b?`,
    ]) {
      assert.equal(asksDecision(message), true, message);
    }
  });

  it('ignores ordinary turn ends, the marker inside a line, quoted, listed, indented or in a code block, and other casing', () => {
    for (const message of [
      undefined,
      '',
      'Done: T4 shipped, verified on the live tab.',
      `The lead's card says ${DECISION_MARKER} a or b?`,
      `> ${DECISION_MARKER} a or b?`,
      `- ${DECISION_MARKER} a or b?`,
      `    ${DECISION_MARKER} a or b?`,
      `\`\`\`\n${DECISION_MARKER} a or b?\n\`\`\``,
      `~~~md\n${DECISION_MARKER} a or b?\n~~~`,
      'decision needed: a or b?',
      'Decision needed a or b?',
      'Reply needed: a or b?',
    ]) {
      assert.equal(asksDecision(message), false, String(message));
    }
  });

  it('reads the line after a closed code block again', () => {
    assert.equal(asksDecision(`\`\`\`\nnpm test\n\`\`\`\n${DECISION_MARKER} merge now?`), true);
  });

  it('gives the decision circle its own color, apart from every other state', () => {
    assert.equal(new Set(Object.values(TAB_CIRCLES)).size, Object.keys(TAB_CIRCLES).length);
    assert.equal(TAB_CIRCLES.decision, '🔵');
  });
});

describe('tabChangeOf', () => {
  it('maps each event the plugin wires to the state it shows', () => {
    const cases: readonly [HookEvent, TabChange][] = [
      [event('SessionStart', { source: 'startup' }), 'ready'],
      [event('SessionStart', { source: 'resume' }), 'ready'],
      [event('SessionStart', { source: 'clear' }), 'ready'],
      [event('UserPromptSubmit', { prompt: 'fix the build' }), 'working'],
      [event('PreToolUse', { tool_name: 'AskUserQuestion' }), 'waiting'],
      [event('PreToolUse', { tool_name: 'ExitPlanMode' }), 'waiting'],
      [event('PermissionRequest'), 'waiting'],
      [event('Elicitation'), 'waiting'],
      [event('PostToolUse'), 'working'],
      [event('PostToolUseFailure'), 'working'],
      [event('ElicitationResult'), 'working'],
      [event('SubagentStart'), 'working'],
      [event('Stop'), 'ready'],
      [event('Stop', { last_assistant_message: 'Done: T4 shipped.' }), 'ready'],
      [event('Stop', { last_assistant_message: 'T4 waits on you.\n\nDecision needed: ship on Friday or Monday?' }), 'decision'],
      [event('StopFailure'), 'error'],
      [event('StopFailure', { last_assistant_message: 'Decision needed: retry?' }), 'error'],
      [event('PreCompact'), 'compacting'],
      [event('PostCompact', { trigger: 'manual' }), 'ready'],
      [event('PostCompact', { trigger: 'auto' }), 'working'],
      [event('SessionEnd'), 'reset'],
    ];
    for (const [given, change] of cases) {
      assert.equal(tabChangeOf(given), change, `${given.hostName} ${JSON.stringify(given)}`);
    }
  });

  it('shows a forked session as ready, since a fork opens on an empty prompt', () => {
    const forked: TabEvent = { name: 'session-start', start: 'forked', prompt: undefined, call: undefined, lastReply: undefined, trigger: undefined };
    assert.equal(tabChangeOf(forked), 'ready');
  });

  it('ends a compaction that started on an empty prompt as the tab showed then, since no turn end follows it (#1065)', () => {
    assert.equal(tabChangeOf(event('PostCompact', { trigger: 'auto' }), 'ready'), 'ready');
    assert.equal(tabChangeOf(event('PostCompact', { trigger: 'auto' }), 'decision'), 'decision');
    assert.equal(tabChangeOf(event('PostCompact', { trigger: 'auto' }), 'error'), 'error');
    assert.equal(tabChangeOf(event('PostCompact', { trigger: 'manual' }), 'decision'), 'decision');
    assert.equal(tabChangeOf(event('PostCompact', { trigger: 'auto' })), 'working');
    assert.equal(tabChangeOf(event('PostCompact', { trigger: 'manual' })), 'ready');
    assert.equal(tabChangeOf(event('PreCompact'), 'decision'), 'compacting');
    assert.equal(tabChangeOf(event('Stop'), 'decision'), 'ready');
  });

  it('shows a slash command as ready, since most run with no turn to end', () => {
    assert.equal(tabChangeOf(event('UserPromptSubmit', { prompt: '/reload-plugins' })), 'ready');
    assert.equal(tabChangeOf(event('UserPromptSubmit', { prompt: '/teamrig:guide how' })), 'ready');
    assert.equal(tabChangeOf(event('UserPromptSubmit', { prompt: '/ is a path' })), 'working');
  });

  it("leaves the tab alone for a compaction's start, other tools, other events and no event", () => {
    assert.equal(tabChangeOf(event('SessionStart', { source: 'compact' })), undefined);
    assert.equal(tabChangeOf(event('PreToolUse', { tool_name: 'Bash' })), undefined);
    assert.equal(tabChangeOf(event('Notification')), undefined);
    assert.equal(tabChangeOf(hookEventOf({})), undefined);
  });
});

describe('readyWaitsOnHelpers', () => {
  it('looks for helpers at a ready past a session start only', () => {
    assert.equal(readyWaitsOnHelpers(event('Stop'), 'ready'), true);
    assert.equal(readyWaitsOnHelpers(event('PostCompact'), 'ready'), true);
    assert.equal(readyWaitsOnHelpers(event('SessionStart'), 'ready'), false);
    assert.equal(readyWaitsOnHelpers(event('PostToolUse'), 'working'), false);
  });
});

describe('helpersRun', () => {
  it('counts helpers and workflows, never background commands or monitors', () => {
    assert.equal(helpersRun(['command', 'monitor']), false);
    assert.equal(helpersRun(['command', 'helper']), true);
    assert.equal(helpersRun(['workflow']), true);
    assert.equal(helpersRun([]), false);
  });
});

describe('titleText', () => {
  it('turns control characters and runs of white space into one space', () => {
    assert.equal(titleText(' fix\u0007 the\u001b]0;x\n\tbuild\u009c '), 'fix the ]0;x build');
  });

  it('cuts a long text at its last allowed character with an ellipsis, counting characters, not UTF-16 units', () => {
    const long = 'a'.repeat(TITLE_MAX_CHARS + 5);
    assert.equal(titleText(long), `${'a'.repeat(TITLE_MAX_CHARS - 1)}…`);
    assert.equal(Array.from(titleText(long)).length, TITLE_MAX_CHARS);
    const astral = '𝄞'.repeat(TITLE_MAX_CHARS);
    assert.equal(titleText(astral), astral);
  });
});

describe('tabTitle', () => {
  it("puts the state's circle before the text", () => {
    assert.equal(tabTitle('ready', 'scout'), `${TAB_CIRCLES.ready} scout`);
    assert.equal(tabTitle('waiting', ' line\none '), `${TAB_CIRCLES.waiting} line one`);
  });

  it('gives every state its own circle', () => {
    assert.equal(new Set(Object.values(TAB_CIRCLES)).size, Object.keys(TAB_CIRCLES).length);
  });
});

describe('firstPromptOf', () => {
  it("takes the first message the user typed, past Claude Code's own and helpers' messages", () => {
    const text = entries(
      { type: 'summary', summary: 'x' },
      typed('/reload-plugins'),
      typed('<command-name>/clear</command-name>'),
      typed('Caveat: generated', { isMeta: true }),
      typed('a helper brief', { isSidechain: true }),
      typed('This session is being continued', { isCompactSummary: true }),
      typed([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
      typed([{ type: 'image' }, { type: 'text', text: 'Fix the  login\npage' }]),
      typed('later prompt'),
    );
    assert.equal(firstPromptOf(reader, text), 'Fix the login page');
  });

  it('finds none in a transcript without a typed prompt, or with damaged lines only', () => {
    assert.equal(firstPromptOf(reader, entries(typed('/model'), { type: 'assistant', message: { content: 'hi' } })), undefined);
    assert.equal(firstPromptOf(reader, '{"type":"user","message"\n'), undefined);
  });
});

describe('topicOf', () => {
  const titled = entries({ type: 'ai-title', aiTitle: 'Fixing the build' }, { type: 'custom-title', customTitle: 'scout' });

  it("takes the event's session title first", () => {
    assert.equal(topicOf(reader, hookEventOf({ session_title: ' ranger ' }), { text: titled, whole: true }, HOST), 'ranger');
  });

  it("takes the user's title before the host's in the transcript", () => {
    assert.equal(topicOf(reader, hookEventOf({}), { text: titled, whole: true }, HOST), 'scout');
    assert.equal(topicOf(reader, hookEventOf({}), { text: entries({ type: 'ai-title', aiTitle: 'Fixing the build' }), whole: false }, HOST), 'Fixing the build');
  });

  it('skips the transcript on a host that keeps none it can read', () => {
    assert.equal(topicOf(undefined, hookEventOf({ prompt: 'third ask' }), { text: `${titled}${entries(typed('first ask'))}`, whole: true }, HOST), 'third ask');
    assert.equal(topicOf(undefined, hookEventOf({ session_title: 'ranger' }), { text: titled, whole: true }, HOST), 'ranger');
  });

  it("takes the first prompt from a whole transcript only, else this event's prompt", () => {
    const prompts = entries(typed('first ask'), typed('second ask'));
    assert.equal(topicOf(reader, hookEventOf({ prompt: 'third ask' }), { text: prompts, whole: true }, HOST), 'first ask');
    assert.equal(topicOf(reader, hookEventOf({ prompt: 'third ask' }), { text: prompts, whole: false }, HOST), 'third ask');
    assert.equal(topicOf(reader, hookEventOf({ prompt: '/compact' }), undefined, HOST), HOST);
  });

  it("falls back to the folder's name, by either separator, then to the fallback", () => {
    assert.equal(topicOf(reader, hookEventOf({ cwd: 'D:\\work\\app' }), undefined, HOST), 'app');
    assert.equal(topicOf(reader, hookEventOf({ cwd: '/srv/work/app/' }), undefined, HOST), 'app');
    assert.equal(topicOf(reader, hookEventOf({ cwd: '/' }), undefined, HOST), HOST);
    assert.equal(topicOf(reader, hookEventOf({ session_title: '\u0007 ' }), undefined, HOST), HOST);
  });
});
