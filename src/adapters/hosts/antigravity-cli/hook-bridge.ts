import {
  isRecord,
  isStringArray,
  recordField,
  refusalOf,
  stringField,
  type HookBridge,
  type HookEvent,
  type HookEventName,
  type HookReply,
  type JsonRecord,
  type ToolCall,
  type ToolCallShape,
} from '../../../plugin-api/index.ts';
import { checkHookInput } from './hook-input.ts';

/** Antigravity's hook event names paired with teamrig's event names (built without type casts). */
const EVENT_PAIRS: readonly (readonly [HookEventName, string])[] = [
  ['session-start', 'SessionStart'],
  ['prompt', 'PreInvocation'],
  ['tool-start', 'PreToolUse'],
  ['tool-end', 'PostToolUse'],
  ['stop', 'Stop'],
];

const REVERSE_HOST_NAMES: ReadonlyMap<string, HookEventName> = new Map(
  EVENT_PAIRS.map(([core, host]) => [host, core]),
);

function eventNameOf(hostName: string | undefined, error: string | undefined): HookEventName | 'other' {
  if (hostName === 'PostToolUse' && error !== undefined && error !== '') {
    return 'tool-failed';
  }
  return hostName === undefined ? 'other' : (REVERSE_HOST_NAMES.get(hostName) ?? 'other');
}

function sessionOf(payload: JsonRecord): string | undefined {
  const id = stringField(payload, 'conversationId')?.trim();
  return id === undefined || id === '' ? undefined : id;
}

function cwdOf(payload: JsonRecord): string | undefined {
  const cwd = stringField(payload, 'cwd')?.trim();
  if (cwd !== undefined && cwd !== '') {
    return cwd;
  }
  const workspaces = payload['workspacePaths'];
  return isStringArray(workspaces) && workspaces.length > 0 ? workspaces[0] : undefined;
}

/**
 * The call of a tool hook, with its answer after the call: from agy 1.5.22 a PostToolUse carries `result`, the text
 * the model reads of the answer, and a reply's `overwriteResult` replaces that text whole, for any tool (T6334 probe:
 * read_file and run_command seen replaced; T6554: an MCP tool's, through call_mcp_tool). An older agy sends no
 * `result`, so nothing is replaceable there.
 */
function callOf(payload: JsonRecord, shape: ToolCallShape): ToolCall | undefined {
  const toolCall = recordField(payload, 'toolCall');
  if (toolCall === undefined) {
    return undefined;
  }
  const name = stringField(toolCall, 'name');
  if (name === undefined) {
    return undefined;
  }
  const id = stringField(toolCall, 'id');
  const args = recordField(toolCall, 'args') ?? {};
  const result = stringField(payload, 'result');
  return {
    ...shape.normalize(name, args),
    ...(id === undefined ? {} : { id }),
    ...(result === undefined ? {} : { response: result, replaceable: result }),
  };
}

function eventOf(payload: JsonRecord, shape: ToolCallShape, hostName: string | undefined): HookEvent {
  const error = stringField(payload, 'error');
  const name = eventNameOf(hostName, error);
  return {
    name,
    hostName,
    session: sessionOf(payload),
    cwd: cwdOf(payload),
    transcript: stringField(payload, 'transcriptPath'),
    title: undefined,
    helper: undefined,
    call: callOf(payload, shape),
    prompt: stringField(payload, 'lastUserInput'),
    // No prompt antigravity-cli submits of its own is known to reach the prompt hook.
    hostPrompt: false,
    lastReply: undefined,
    // agy's hooks page gives every Stop `fullyIdle`; one that is not fully idle may be one a hook continued, so it
    // counts as active and a second block cannot loop. `continuationActive` comes from Antigravity 2.0's docs. Both
    // unproven until a live agy run; a wrong reading here costs one missed block, never a loop.
    stopActive: payload['continuationActive'] === true || payload['fullyIdle'] === false,
    start: undefined,
    reason: stringField(payload, 'terminationReason'),
    trigger: undefined,
    model: stringField(payload, 'modelName'),
    effort: undefined,
    // Antigravity's hook input carries no permission mode.
    permission: undefined,
    message: undefined,
    error,
  };
}

function parsed(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function systemStep(text: string, userMarkdown?: string): JsonRecord {
  const metadata = userMarkdown === undefined ? undefined : { user_markdown: userMarkdown };
  return {
    systemMessage: {
      systemMessage: text,
      ...(metadata === undefined ? {} : { metadata }),
    },
  };
}

function injectStepsOf(reply: HookReply): readonly JsonRecord[] {
  const steps: JsonRecord[] = [];
  if (reply.context !== undefined && reply.context !== '') {
    steps.push(systemStep(reply.context, reply.notice));
  } else if (reply.notice !== undefined && reply.notice !== '') {
    steps.push(systemStep('', reply.notice));
  }
  return steps;
}

/**
 * Antigravity's PreToolUse reply has no field for a new tool input, so the bridge declares no `inputRewrite`; a
 * rewrite reaching it anyway is refused, never run as the model's unchanged call (T6012).
 */
const NO_REWRITE = 'This AI CLI cannot run teamrig\'s rewritten call, so the call is refused.';

function preToolReply(reply: HookReply): string {
  const { verdict } = reply;
  if (verdict === undefined) {
    return '';
  }
  if (verdict.kind === 'rewrite') {
    return JSON.stringify({ decision: 'deny', reason: NO_REWRITE });
  }
  const decision = verdict.kind === 'allow' ? 'allow' : 'deny';
  return JSON.stringify({
    decision,
    ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
  });
}

function invocationReply(reply: HookReply): string {
  const refusal = refusalOf(reply.verdict);
  if (refusal !== undefined) {
    return JSON.stringify({
      injectSteps: [{ errorMessage: { userMessage: refusal.reason } }],
      terminationBehavior: 'terminate',
    });
  }
  const injectSteps = injectStepsOf(reply);
  return injectSteps.length === 0 ? '' : JSON.stringify({ injectSteps });
}

function sessionStartReply(reply: HookReply): string {
  const injectSteps = injectStepsOf(reply);
  return injectSteps.length === 0 ? '' : JSON.stringify({ injectSteps });
}

function stopReply(reply: HookReply): string {
  const refusal = refusalOf(reply.verdict);
  if (refusal === undefined) {
    return JSON.stringify({});
  }
  return JSON.stringify({
    decision: 'continue',
    reason: refusal.reason,
  });
}

/**
 * agy's PostToolUse reply has one field, `overwriteResult`, the text the model reads in place of the call's result;
 * an answer that is no text cannot go there, so it is left as it was.
 */
function toolEndReply(reply: HookReply): string {
  return JSON.stringify(typeof reply.toolOutput === 'string' ? { overwriteResult: reply.toolOutput } : {});
}

function replyText(on: HookEventName, reply: HookReply): string {
  switch (on) {
    case 'tool-start':
      return preToolReply(reply);
    case 'tool-end':
      return toolEndReply(reply);
    case 'tool-failed':
      return JSON.stringify({});
    case 'session-start':
      return sessionStartReply(reply);
    case 'prompt':
      return invocationReply(reply);
    case 'stop':
      return stopReply(reply);
    default:
      return '';
  }
}

/**
 * The hook port of Antigravity: reads Antigravity's camelCase hook payloads into {@link HookEvent} and serializes
 * {@link HookReply} into Antigravity's `hooks.json` stdout JSON contracts.
 *
 * agy's input does not name its event, so the hook's command line does (`--host-event`, written by the hooks file):
 * that event wins, and the input must then fit the shape agy's hooks page gives it, or the bridge reads no event, as
 * it does for text that is no JSON object, rather than act on a misread input; `unreadable` names why, so a guard
 * hook refuses that call rather than pass it (hook-input-gate.ts, T5574). A line with no `--host-event` falls
 * back to a `hookEventName` field in the input, unchecked, until a live agy run shows whether any build sends one.
 */
export function hookBridge(shape: ToolCallShape): HookBridge {
  return {
    parse: (raw, hostEvent) => {
      const value = parsed(raw);
      if (!isRecord(value)) {
        return undefined;
      }
      if (hostEvent === undefined) {
        return eventOf(value, shape, stringField(value, 'hookEventName'));
      }
      return checkHookInput(hostEvent, value).ok ? eventOf(value, shape, hostEvent) : undefined;
    },
    unreadable: (raw, hostEvent) => {
      const value = parsed(raw);
      if (!isRecord(value)) {
        return `the ${hostEvent} hook input is no JSON object`;
      }
      const check = checkHookInput(hostEvent, value);
      return check.ok ? undefined : check.reason;
    },
    reply: replyText,
    titleSwitch: undefined,
    // A handler line runs under `sh -c`, or `cmd /c` on Windows (hooks-file.ts).
    hookParent: 'shell',
    // agy reads a PostToolUse reply as a strict proto: a field it does not know drops the whole reply, and it has none
    // for text the model or the human reads, so that text goes with the next PreInvocation reply (T5583).
    toolEndText: 'next-prompt',
    // PreInvocation stays out: it comes before every model call, and its refusal ends the whole turn.
    blocksByReply: { PreToolUse: 'tool-start' },
  };
}
