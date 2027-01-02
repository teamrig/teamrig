import {
  HOOK_EVENTS,
  isRecord,
  observedPermission,
  recordField,
  refusalOf,
  stringField,
  type HookBridge,
  type HookEvent,
  type HookEventName,
  type HookHelper,
  type HookReply,
  type HookVerdict,
  type JsonRecord,
  type MappedPermissionMode,
  type ObservedPermission,
  type StartKind,
  type ToolAnswer,
  type ToolCall,
  type ToolCallShape,
} from '../../../plugin-api/index.ts';
import { TITLE_SWITCH } from './title-switch.ts';

/** Claude Code's name for each moment teamrig knows: the `hook_event_name` of its hook input and of a reply. */
const HOST_NAMES: Readonly<Record<HookEventName, string>> = {
  'session-start': 'SessionStart',
  'session-end': 'SessionEnd',
  prompt: 'UserPromptSubmit',
  'tool-start': 'PreToolUse',
  'permission-prompt': 'PermissionRequest',
  'tool-end': 'PostToolUse',
  'tool-failed': 'PostToolUseFailure',
  stop: 'Stop',
  'stop-failed': 'StopFailure',
  'helper-start': 'SubagentStart',
  'helper-stop': 'SubagentStop',
  'compact-start': 'PreCompact',
  'compact-end': 'PostCompact',
  'form-start': 'Elicitation',
  'form-end': 'ElicitationResult',
};

/** teamrig's name for each `source` word of Claude Code's SessionStart input. */
const START_KINDS_BY_WORD: ReadonlyMap<string, StartKind> = new Map<string, StartKind>([
  ['startup', 'new'],
  ['resume', 'resumed'],
  ['clear', 'cleared'],
  ['compact', 'compacted'],
  // A /branch: Claude Code writes the fork's own title (`<title> (Branch)`) before this start fires.
  ['fork', 'forked'],
]);

/** A Claude Code session id, as hook stdin carries it: any other text is no session. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The events whose reply Claude Code reads a top-level `decision: "block"` from. */
const BLOCKED_AT_TOP: ReadonlySet<HookEventName> = new Set<HookEventName>(['prompt', 'tool-end', 'stop', 'helper-stop', 'compact-start']);

/** The events whose `hookSpecificOutput` carries `additionalContext` to the model. */
const TAKES_CONTEXT: ReadonlySet<HookEventName> = new Set<HookEventName>(['session-start', 'prompt', 'tool-start', 'tool-end', 'tool-failed', 'helper-start']);

function eventNameOf(hostName: string | undefined): HookEventName | 'other' {
  return HOOK_EVENTS.find((name) => HOST_NAMES[name] === hostName) ?? 'other';
}

function sessionOf(payload: JsonRecord): string | undefined {
  const id = stringField(payload, 'session_id');
  return id !== undefined && SESSION_ID.test(id) ? id : undefined;
}

/** The title the human gave the session (`--name`, `/rename`); a blank one is none. */
function titleOf(payload: JsonRecord): string | undefined {
  const title = stringField(payload, 'session_title')?.trim();
  return title === undefined || title === '' ? undefined : title;
}

/** The effort level, which Claude Code 2.1.300 gives the Stop and PreToolUse hooks and not SessionStart. */
function effortOf(payload: JsonRecord): string | undefined {
  const effort = recordField(payload, 'effort');
  return effort === undefined ? undefined : stringField(effort, 'level');
}

/**
 * Claude Code's permission_mode words that a recording holds (src/testing/recorded/claude-code, 2.1.329): only these
 * are mapped, and any other word stays unmapped until a recording shows the hook input really carries it.
 */
const PERMISSION_WORDS: Readonly<Record<string, MappedPermissionMode>> = { default: 'ask' };

/** The permission mode, which Claude Code 2.1.329 gives its prompt, tool and stop hooks, and not SessionStart, SessionEnd, SubagentStart or a compaction. */
function permissionModeOf(payload: JsonRecord): ObservedPermission | undefined {
  const word = stringField(payload, 'permission_mode');
  return word === undefined ? undefined : observedPermission(word, PERMISSION_WORDS);
}

/** A hook that fires inside a helper carries `agent_id`; a session started as an agent carries its type alone. */
function helperOf(payload: JsonRecord): HookHelper | undefined {
  const helper = { id: stringField(payload, 'agent_id'), type: stringField(payload, 'agent_type'), transcript: stringField(payload, 'agent_transcript_path') };
  return helper.id === undefined && helper.type === undefined && helper.transcript === undefined ? undefined : helper;
}

/** The tools whose result shapes the probe saw replaced (T1369); any other tool's result stays as it is until probed. */
const REPLACEABLE_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell', 'Read', 'Grep']);

/** How Claude Code names an MCP server's tool: `mcp__<server>__<tool>`. */
const MCP_TOOL = /^mcp__/;

/**
 * The result a hook may replace: a probed tool's, and of a Read only a text file's, as an image's or a notebook's is
 * not probed; the replacement must keep its shape. A built-in tool's only as a result object, as the probe saw no
 * built-in tool hand its result as text. An MCP tool's as the list of its content blocks or as text (a structured
 * answer arrives as JSON text): the probe (T6252, Claude Code 2.1.334) saw both replaced, and no MCP result as an object.
 */
function replaceableOf(tool: string, response: unknown): ToolAnswer | undefined {
  if (MCP_TOOL.test(tool)) {
    return typeof response === 'string' || Array.isArray(response) ? response : undefined;
  }
  if (!REPLACEABLE_TOOLS.has(tool) || !isRecord(response)) {
    return undefined;
  }
  return tool === 'Read' && stringField(response, 'type') !== 'text' ? undefined : response;
}

/**
 * `notice` as the whole result of `call`, in the result shape of its tool: Claude Code ignores a replacement that does
 * not fit the tool's own schema and keeps the original, so a stand-in of another shape would let the result through.
 */
function withheldAnswerOf(call: ToolCall, notice: string): ToolAnswer {
  if (MCP_TOOL.test(call.name)) {
    return Array.isArray(call.replaceable) ? [{ type: 'text', text: notice }] : notice;
  }
  switch (call.name) {
    case 'Read':
      return { type: 'text', file: { filePath: call.kind === 'read' ? (call.path ?? '') : '', content: notice, numLines: 1, startLine: 1, totalLines: 1 } };
    case 'Grep':
      return { mode: 'content', numFiles: 0, filenames: [], content: notice, numLines: 1 };
    default:
      return { stdout: notice, stderr: '', interrupted: false, isImage: false };
  }
}

function callOf(payload: JsonRecord, shape: ToolCallShape): ToolCall | undefined {
  const tool = stringField(payload, 'tool_name');
  if (tool === undefined) {
    return undefined;
  }
  const id = stringField(payload, 'tool_use_id');
  const replaceable = replaceableOf(tool, payload['tool_response']);
  return {
    ...shape.normalize(tool, recordField(payload, 'tool_input') ?? {}),
    ...(id === undefined ? {} : { id }),
    ...(Object.hasOwn(payload, 'tool_response') ? { response: payload['tool_response'] } : {}),
    ...(replaceable === undefined ? {} : { replaceable }),
  };
}

/**
 * How Claude Code opens a prompt it submits itself: a background task's end (`<task-notification>`) or a message
 * another session sent (`<cross-session-message`). Only the start is read: a typed prompt may quote either further on.
 */
const HOST_PROMPT_STARTS: readonly string[] = ['<task-notification>', '<cross-session-message'];

function isHostPrompt(prompt: string | undefined): boolean {
  const head = prompt?.trimStart();
  return head !== undefined && HOST_PROMPT_STARTS.some((start) => head.startsWith(start));
}

/** Why the session started; undefined for no `source` or a word Claude Code may add later. */
function startOf(payload: JsonRecord): StartKind | undefined {
  const word = stringField(payload, 'source');
  return word === undefined ? undefined : START_KINDS_BY_WORD.get(word);
}

function eventOf(payload: JsonRecord, shape: ToolCallShape): HookEvent {
  const hostName = stringField(payload, 'hook_event_name');
  const name = eventNameOf(hostName);
  return {
    name,
    hostName,
    session: sessionOf(payload),
    cwd: stringField(payload, 'cwd'),
    transcript: stringField(payload, 'transcript_path'),
    title: titleOf(payload),
    helper: helperOf(payload),
    call: callOf(payload, shape),
    prompt: stringField(payload, 'prompt'),
    hostPrompt: name === 'prompt' && isHostPrompt(stringField(payload, 'prompt')),
    lastReply: stringField(payload, 'last_assistant_message'),
    stopActive: payload['stop_hook_active'] === true,
    start: startOf(payload),
    reason: stringField(payload, 'reason'),
    trigger: stringField(payload, 'trigger'),
    model: stringField(payload, 'model'),
    effort: effortOf(payload),
    permission: permissionModeOf(payload),
    // A form with no text of its own is named by the MCP server that asks.
    message: stringField(payload, 'message') ?? (name === 'form-start' ? stringField(payload, 'mcp_server_name') : undefined),
    error: stringField(payload, 'error'),
  };
}

function parsed(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The sequence a terminal reads as "set this tab's title", which Claude Code writes for a hook's `terminalSequence`. */
function tabTitleSequence(title: string): string {
  return `\u001b]0;${title}\u0007`;
}

/** A verdict on a tool call, where Claude Code reads it: its permission fields before the call, its decision on the prompt. */
function permissionOf(on: HookEventName, verdict: HookVerdict | undefined): JsonRecord {
  if (verdict === undefined) {
    return {};
  }
  const refusal = refusalOf(verdict);
  if (on === 'tool-start') {
    if (refusal !== undefined) {
      return { permissionDecision: 'deny', permissionDecisionReason: refusal.reason };
    }
    return {
      permissionDecision: 'allow',
      ...(verdict.reason === undefined ? {} : { permissionDecisionReason: verdict.reason }),
      ...(verdict.kind === 'rewrite' ? { updatedInput: verdict.input } : {}),
    };
  }
  if (on === 'permission-prompt') {
    if (refusal !== undefined) {
      return { decision: { behavior: 'deny', message: refusal.reason } };
    }
    return { decision: verdict.kind === 'rewrite' ? { behavior: 'allow', updatedInput: verdict.input } : { behavior: 'allow' } };
  }
  return {};
}

/** The `hookSpecificOutput` of a reply, less its event name; its keys in the one order Claude Code's docs give them. */
function specificOf(on: HookEventName, reply: HookReply): JsonRecord {
  const { verdict } = reply;
  return {
    ...permissionOf(on, verdict),
    ...(on === 'tool-end' && reply.toolOutput !== undefined ? { updatedToolOutput: reply.toolOutput } : {}),
    ...(TAKES_CONTEXT.has(on) && reply.context !== undefined ? { additionalContext: reply.context } : {}),
    // A prompt hook may title the session from Claude Code 2.1.94, older than the oldest teamrig runs on; a
    // SessionStart hook only from 2.1.152, and only at startup and resume, so the prompt's reply is the one that does.
    ...(on === 'prompt' && reply.sessionTitle !== undefined ? { sessionTitle: reply.sessionTitle } : {}),
    ...(on === 'prompt' && verdict?.kind === 'block' && verdict.hidePrompt === true ? { suppressOriginalPrompt: true } : {}),
  };
}

/** The top-level fields of a reply: a block where the event takes one, the human's notice, the tab's title. */
function topOf(on: HookEventName, reply: HookReply): JsonRecord {
  const refusal = refusalOf(reply.verdict);
  return {
    ...(refusal !== undefined && BLOCKED_AT_TOP.has(on) ? { decision: 'block', reason: refusal.reason } : {}),
    ...(reply.notice === undefined ? {} : { systemMessage: reply.notice }),
    ...(reply.tabTitle === undefined ? {} : { terminalSequence: tabTitleSequence(reply.tabTitle) }),
  };
}

/** Claude Code adds a prompt hook's plain standard output to the model's context, so context alone needs no JSON. */
function isPlainContext(on: HookEventName, reply: HookReply): boolean {
  return on === 'prompt' && reply.context !== undefined && reply.verdict === undefined && reply.notice === undefined && reply.tabTitle === undefined && reply.sessionTitle === undefined;
}

function replyText(on: HookEventName, reply: HookReply): string {
  if (isPlainContext(on, reply)) {
    return reply.context ?? '';
  }
  const top = topOf(on, reply);
  const specific = specificOf(on, reply);
  const output = Object.keys(specific).length === 0 ? top : { ...top, hookSpecificOutput: { hookEventName: HOST_NAMES[on], ...specific } };
  return Object.keys(output).length === 0 ? '' : JSON.stringify(output);
}

/**
 * The hook port of Claude Code: its hook input read into the event the core knows, and the core's reply written as
 * the JSON Claude Code reads on a hook's standard output. A part of a reply the event has no field for is dropped.
 */
export function hookBridge(shape: ToolCallShape): HookBridge {
  return {
    parse: (raw) => {
      const payload = parsed(raw);
      return isRecord(payload) ? eventOf(payload, shape) : undefined;
    },
    reply: replyText,
    titleSwitch: TITLE_SWITCH,
    // PreToolUse and PermissionRequest both take `updatedInput`, and run the call with it.
    inputRewrite: true,
    // Claude Code starts its hooks itself, exec form, no shell between.
    hookParent: 'session',
    withheldAnswer: withheldAnswerOf,
  };
}
