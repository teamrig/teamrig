import {
  isRecord,
  isStringArray,
  recordField,
  stringField,
  type HookBridge,
  type HookEvent,
  type HookEventName,
  type HookHelper,
  type HookReply,
  type JsonRecord,
  type StartKind,
  type ToolCall,
  type ToolCallShape,
} from '../../../plugin-api/index.ts';
import { readApplyPatch } from './patch-text.ts';

/** The OpenCode hook names the bridge maps, and the teamrig event each one reaches. */
export const OPENCODE_EVENT_OF: Readonly<Record<string, HookEventName>> = {
  'session.context': 'session-start',
  'session.prompt': 'prompt',
  'permission.evaluate': 'permission-prompt',
  'tool.execute.before': 'tool-start',
  'tool.execute.after': 'tool-end',
  'experimental.idle': 'stop',
};

/** The teamrig events a hook's command line may name, as the shim writes `--host-event`. */
const CORE_EVENTS: readonly HookEventName[] = [
  'session-start',
  'helper-start',
  'prompt',
  'permission-prompt',
  'tool-start',
  'tool-end',
  'tool-failed',
  'stop',
  'stop-failed',
];

function parsed(raw: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function sessionOf(payload: JsonRecord): string | undefined {
  const id = stringField(payload, 'sessionID')?.trim();
  return id === undefined || id === '' ? undefined : id;
}

/** The directory the shim adds beside the host's payload; the hook input itself names none. */
function cwdOf(payload: JsonRecord): string | undefined {
  const cwd = stringField(payload, '__teamrig_cwd')?.trim();
  return cwd === undefined || cwd === '' ? undefined : cwd;
}

function modelOf(payload: JsonRecord): string | undefined {
  const model = payload['model'];
  if (typeof model === 'string') {
    return model;
  }
  const fields = isRecord(model) ? model : undefined;
  if (fields === undefined) {
    return undefined;
  }
  const provider = stringField(fields, 'providerID');
  const id = stringField(fields, 'modelID');
  return provider === undefined || id === undefined ? undefined : `${provider}/${id}`;
}

function helperOf(payload: JsonRecord): HookHelper | undefined {
  const parent = stringField(payload, '__teamrig_parent') ?? stringField(payload, 'parentID');
  if (parent === undefined || parent === '') {
    return undefined;
  }
  return { id: parent, type: stringField(payload, 'agent'), transcript: undefined };
}

function errorOf(payload: JsonRecord): string | undefined {
  const direct = stringField(payload, 'error');
  if (direct !== undefined) {
    return direct;
  }
  const error = recordField(payload, 'error');
  return error === undefined ? undefined : stringField(error, 'message');
}

function answerOf(value: unknown): ToolCall['replaceable'] {
  return typeof value === 'string' || Array.isArray(value) || isRecord(value) ? value : undefined;
}

function callOf(payload: JsonRecord, shape: ToolCallShape, after: boolean): ToolCall | undefined {
  const name = stringField(payload, 'tool');
  if (name === undefined || name === '') {
    return undefined;
  }
  const input = recordField(payload, 'input') ?? {};
  const id = stringField(payload, 'id');
  const read = shape.normalize(name, input);
  if (!after) {
    return id === undefined ? read : { ...read, id };
  }
  const result = payload['result'];
  const replaceable = answerOf(result);
  return {
    ...read,
    ...(id === undefined ? {} : { id }),
    ...(result === undefined ? {} : { response: result }),
    ...(replaceable === undefined ? {} : { replaceable }),
  };
}

function permissionInputOf(action: string, payload: JsonRecord): JsonRecord {
  const metadata = recordField(payload, 'metadata');
  const input: JsonRecord = metadata === undefined ? {} : { ...metadata };
  const resources: unknown = payload['resources'];
  const first = Array.isArray(resources) ? resources.find((one): one is string => typeof one === 'string' && one !== '') : undefined;
  if (first === undefined || stringField(input, 'command') !== undefined || stringField(input, 'filePath') !== undefined || stringField(input, 'path') !== undefined || stringField(input, 'url') !== undefined) {
    return input;
  }
  switch (action) {
    case 'bash':
    case 'shell':
      return { ...input, command: first };
    case 'read':
    case 'write':
    case 'edit':
    case 'patch':
      return { ...input, filePath: first };
    case 'webfetch':
      return { ...input, url: first };
    case 'websearch':
      return { ...input, query: first };
    case 'grep':
    case 'glob':
      return { ...input, path: first };
    default:
      return input;
  }
}

function permissionCallOf(payload: JsonRecord, shape: ToolCallShape): ToolCall | undefined {
  const action = stringField(payload, 'action')?.trim();
  if (action === undefined || action === '') {
    return undefined;
  }
  const source = recordField(payload, 'source');
  const id = (source === undefined ? undefined : stringField(source, 'id')) ?? stringField(payload, 'id');
  const read = shape.normalize(action, permissionInputOf(action, payload));
  return id === undefined ? read : { ...read, id };
}

function promptOf(payload: JsonRecord): string | undefined {
  const prompt = recordField(payload, 'prompt');
  return prompt === undefined ? stringField(payload, 'prompt') : stringField(prompt, 'text');
}

function startOf(name: HookEventName): StartKind | undefined {
  return name === 'session-start' ? 'new' : undefined;
}

function eventOf(payload: JsonRecord, shape: ToolCallShape, name: HookEventName, hostName: string | undefined): HookEvent {
  return {
    name,
    hostName,
    session: sessionOf(payload),
    cwd: cwdOf(payload),
    transcript: undefined,
    title: undefined,
    helper: helperOf(payload),
    call:
      name === 'tool-start' || name === 'tool-end' || name === 'tool-failed'
        ? callOf(payload, shape, name !== 'tool-start')
        : name === 'permission-prompt'
          ? permissionCallOf(payload, shape)
          : undefined,
    prompt: name === 'prompt' ? promptOf(payload) : undefined,
    // OpenCode names a prompt the host itself delivered in `delivery`; a person's typed one is not hostPrompt.
    hostPrompt: payload['delivery'] !== undefined && payload['delivery'] !== 'person',
    lastReply: undefined,
    // experimental.idle is the turn end the host name is; a second turn can continue, so no block is active here.
    stopActive: false,
    start: startOf(name),
    reason: undefined,
    trigger: undefined,
    model: modelOf(payload),
    effort: undefined,
    permission: undefined,
    message: undefined,
    error: name === 'tool-failed' ? errorOf(payload) : undefined,
  };
}

function coreEvent(value: string | undefined): HookEventName | undefined {
  return value === undefined ? undefined : CORE_EVENTS.find((name) => name === value);
}

/**
 * OpenCode's hook port. The shim tells the launcher which teamrig event this call is (`--host-event`), and the input
 * carries the host's own payload plus the shim's `__teamrig_cwd` and `__teamrig_parent`; nothing of teamrig's own
 * shape reaches OpenCode.
 *
 * A guard's refusal is a `deny` in the reply, which the shim throws or turns into `effect: "deny"`; the reply is the
 * whole {@link HookReply} as JSON, which the shim maps back.
 */
function patchProblemOf(input: JsonRecord): string | undefined {
  const patchText = stringField(input, 'patchText');
  if (patchText === undefined) {
    const path = stringField(input, 'filePath') ?? stringField(input, 'path') ?? stringField(input, 'file');
    return path === undefined ? 'the patch names no patch text or file path this bridge can read' : undefined;
  }
  const reading = readApplyPatch(patchText);
  if (!reading.ok) {
    return `the patch text cannot be read: ${reading.reason}`;
  }
  if (reading.operations.length === 0) {
    return 'the patch names no file this bridge can read';
  }
  return undefined;
}

export function hookBridge(shape: ToolCallShape): HookBridge {
  return {
    parse: (raw, hostEvent) => {
      const payload = parsed(raw);
      if (payload === undefined) {
        return undefined;
      }
      const named = coreEvent(hostEvent);
      const hostName = stringField(payload, '__teamrig_host');
      const base = named ?? (hostName === undefined ? undefined : OPENCODE_EVENT_OF[hostName]);
      // A child session's first context is a helper start, never a second session start.
      const name = base === 'session-start' && helperOf(payload) !== undefined ? 'helper-start' : base;
      if (name === undefined) {
        return undefined;
      }
      return eventOf(payload, shape, name, hostName);
    },
    unreadable: (raw, hostEvent) => {
      const payload = parsed(raw);
      if (payload === undefined) {
        return `the ${hostEvent} hook input is no JSON object`;
      }
      const hostName = stringField(payload, '__teamrig_host');
      const named = coreEvent(hostEvent) ?? (hostName === undefined ? undefined : OPENCODE_EVENT_OF[hostName]);
      if (named === undefined) {
        return `${hostEvent ?? 'the hook'} is no event this bridge knows`;
      }
      if (named === 'tool-start' && stringField(payload, 'tool') === 'patch') {
        const input = recordField(payload, 'input');
        if (input !== undefined) {
          const problem = patchProblemOf(input);
          if (problem !== undefined) {
            return problem;
          }
        }
      }
      return undefined;
    },
    reply: (_on, reply) => JSON.stringify(reply),
    titleSwitch: undefined,
    // The shim starts the launcher from OpenCode's server process, never through a shell.
    hookParent: 'session',
    // The shim reads the reply's toolOutput itself and puts it in the call's result.
    toolEndText: 'reply',
    // The shim puts only a text toolOutput in the result, whatever the tool.
    withheldAnswer: (_call, notice) => notice,
  };
}

/** The text a failed launcher leaves on a guard, so a refusal names the cause and the fix. */
export const GUARD_DID_NOT_ANSWER =
  "teamrig's hook did not answer, so this call is refused. If teamrig was just moved, run setup again and restart OpenCode.";
