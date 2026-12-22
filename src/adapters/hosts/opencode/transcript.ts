import {
  errorMessage,
  INPUT_ORIGINS,
  isRecord,
  recordField,
  stringField,
  type CallUsage,
  type EntryKind,
  type EntryThread,
  type InputEntry,
  type InputOrigin,
  type JsonRecord,
  type ProgramRequest,
  type ProgramRunner,
  type ReplyCall,
  type ReplyEntry,
  type ToolOutcome,
  type TranscriptEntry,
  type TranscriptReader,
  type UnreadLine,
} from '../../../plugin-api/index.ts';
import { PROGRAM } from './launch-args.ts';

/**
 * OpenCode 2.5.1 keeps its sessions in one SQLite database, which teamrig never opens. This reader takes only the
 * CLI's `session export` JSON and its event lines (`run --format json` or the plugin event stream), and refuses a
 * message shape it does not know rather than reading it as nothing.
 */

const NOT_BLANK = /\S/;
const DAMAGED: UnreadLine = { kind: 'unread', reason: 'damaged' };
const NOT_AN_OBJECT: UnreadLine = { kind: 'unread', reason: 'not-an-object' };

/** The export or its event lines did not have the shape this reader knows. */
export class OpenCodeExportError extends Error {
  override readonly name = 'OpenCodeExportError';
}

/** The parsed session export: its id, where it ran, who it helps and its entries in order. */
export interface OpenCodeExport {
  readonly session: string;
  readonly parent: string | undefined;
  readonly title: string | undefined;
  readonly directory: string | undefined;
  readonly updatedAt: number | undefined;
  readonly entries: readonly TranscriptEntry[];
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function epochOf(record: JsonRecord): number | undefined {
  const time = recordField(record, 'time');
  return time === undefined ? undefined : nonNegativeNumber(time['created']);
}

function usageOf(record: JsonRecord): CallUsage | 'unreadable' | undefined {
  const tokens = record['tokens'];
  if (tokens === undefined) {
    return undefined;
  }
  if (!isRecord(tokens)) {
    return 'unreadable';
  }
  const input = nonNegativeNumber(tokens['input']);
  const output = nonNegativeNumber(tokens['output']);
  const reasoning = tokens['reasoning'] === undefined ? 0 : nonNegativeNumber(tokens['reasoning']);
  let cacheRead = 0;
  let cacheWrite = 0;
  const cache = tokens['cache'];
  if (cache !== undefined) {
    if (!isRecord(cache)) {
      return 'unreadable';
    }
    if (cache['read'] !== undefined) {
      const read = nonNegativeNumber(cache['read']);
      if (read === undefined) {
        return 'unreadable';
      }
      cacheRead = read;
    }
    if (cache['write'] !== undefined) {
      const write = nonNegativeNumber(cache['write']);
      if (write === undefined) {
        return 'unreadable';
      }
      cacheWrite = write;
    }
  }
  if (input === undefined || output === undefined || reasoning === undefined) {
    return 'unreadable';
  }
  // OpenCode reports reasoning beside output; teamrig's CallUsage has one output count, so reasoning is included in it.
  return { input, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: cacheWrite, cacheRead, output: output + reasoning };
}

function modelOf(record: JsonRecord): string | undefined {
  const model = record['model'];
  if (typeof model === 'string') {
    return model;
  }
  if (!isRecord(model)) {
    return undefined;
  }
  const id = stringField(model, 'id') ?? stringField(model, 'modelID');
  if (id === undefined) {
    return undefined;
  }
  const provider = stringField(model, 'providerID');
  const variant = stringField(model, 'variant');
  const name = provider === undefined ? id : `${provider}/${id}`;
  return variant === undefined ? name : `${name}#${variant}`;
}

function effortOf(record: JsonRecord): string | undefined {
  const model = recordField(record, 'model');
  const variant = model === undefined ? undefined : stringField(model, 'variant');
  return variant === 'default' ? undefined : variant;
}

function errorText(record: JsonRecord): string | undefined {
  const direct = stringField(record, 'error');
  if (direct !== undefined) {
    return direct;
  }
  const error = recordField(record, 'error');
  return error === undefined ? undefined : stringField(error, 'message');
}

function baseOf(
  record: JsonRecord,
  session: string | undefined,
  thread: EntryThread,
  id?: string,
): Pick<TranscriptEntry, 'at' | 'id' | 'parent' | 'session' | 'thread' | 'meta' | 'job'> {
  return {
    at: epochOf(record),
    id: stringField(record, 'id') ?? id,
    parent: undefined,
    session,
    thread,
    meta: false,
    job: undefined,
  };
}

function textPartsOf(content: unknown, where: string): readonly { readonly text: string }[] {
  if (content === undefined) {
    return [];
  }
  if (!Array.isArray(content)) {
    throw new OpenCodeExportError(`${where}: the tool content is not a list of parts`);
  }
  const texts: { readonly text: string }[] = [];
  for (const part of content) {
    if (!isRecord(part) || stringField(part, 'type') !== 'text') {
      throw new OpenCodeExportError(`${where}: the tool content holds a part that is not text`);
    }
    const text = stringField(part, 'text');
    if (text === undefined) {
      throw new OpenCodeExportError(`${where}: the tool content text part holds no text`);
    }
    texts.push({ text });
  }
  return texts;
}

function toolInputOf(part: JsonRecord, state: JsonRecord | undefined): JsonRecord | undefined {
  return (state === undefined ? undefined : recordField(state, 'input')) ?? recordField(part, 'input');
}

function outcomeOfTool(part: JsonRecord, state: JsonRecord, call: string, where: string): ToolOutcome | undefined {
  const status = stringField(state, 'status');
  if (status === 'pending' || status === 'running') {
    return undefined;
  }
  if (status === 'completed') {
    const fromContent = textPartsOf(state['content'], where).map((part) => part.text).join('\n');
    const output = stringField(state, 'output');
    const metadata = recordField(state, 'metadata');
    return { call, isError: false, text: output ?? fromContent, data: metadata };
  }
  if (status === 'error') {
    const error = recordField(state, 'error');
    const message = (error === undefined ? undefined : stringField(error, 'message')) ?? stringField(state, 'error') ?? '';
    const metadata = recordField(state, 'metadata');
    return { call, isError: true, text: message, data: metadata };
  }
  throw new OpenCodeExportError(`${where}: the tool state has status ${JSON.stringify(status)} this reader does not know`);
}

function toolResultEntry(
  base: Pick<TranscriptEntry, 'at' | 'id' | 'parent' | 'session' | 'thread' | 'meta' | 'job'>,
  outcome: ToolOutcome,
): InputEntry {
  return {
    ...base,
    kind: 'input',
    text: undefined,
    parts: [],
    results: [outcome],
    origin: undefined,
    turnOrigin: undefined,
    continuation: false,
    fromTool: true,
    background: undefined,
  };
}

function assistantEntries(
  record: JsonRecord,
  session: string | undefined,
  thread: EntryThread,
  where: string,
): readonly TranscriptEntry[] {
  const id = stringField(record, 'id');
  if (id === undefined || id === '') {
    throw new OpenCodeExportError(`${where}: an assistant message names no id`);
  }
  const content = record['content'];
  if (!Array.isArray(content)) {
    throw new OpenCodeExportError(`${where}: an assistant message has no content list`);
  }
  const base = baseOf(record, session, thread);
  const texts: string[] = [];
  const calls: ReplyCall[] = [];
  const results: InputEntry[] = [];
  for (const [index, part] of content.entries()) {
    const partWhere = `${where} content ${index}`;
    if (!isRecord(part)) {
      throw new OpenCodeExportError(`${partWhere}: content part is not an object`);
    }
    const type = stringField(part, 'type');
    if (type === 'text') {
      const text = stringField(part, 'text');
      if (text === undefined) {
        throw new OpenCodeExportError(`${partWhere}: a text part holds no text`);
      }
      texts.push(text);
    } else if (type === 'reasoning') {
      if (stringField(part, 'text') === undefined) {
        throw new OpenCodeExportError(`${partWhere}: a reasoning part holds no text`);
      }
    } else if (type === 'tool') {
      const callId = stringField(part, 'id');
      const name = stringField(part, 'name') ?? stringField(part, 'tool');
      if (callId === undefined || callId === '' || name === undefined || name === '') {
        throw new OpenCodeExportError(`${partWhere}: a tool part names no call id or tool`);
      }
      const state = recordField(part, 'state');
      if (state === undefined) {
        throw new OpenCodeExportError(`${partWhere}: a tool part has no state`);
      }
      calls.push({ id: callId, name, input: toolInputOf(part, state) });
      const outcome = outcomeOfTool(part, state, callId, partWhere);
      if (outcome !== undefined) {
        const toolTime = recordField(part, 'time');
        const at = (toolTime === undefined ? undefined : nonNegativeNumber(toolTime['completed'])) ?? base.at;
        results.push(toolResultEntry({ ...base, at, id: `${id}:${callId}`, parent: id }, outcome));
      }
    } else {
      throw new OpenCodeExportError(`${partWhere}: an assistant content part has type ${JSON.stringify(type)} this reader does not know`);
    }
  }
  const finish = stringField(record, 'finish') ?? stringField(record, 'rawFinish');
  const error = errorText(record);
  const reply: ReplyEntry = {
    ...base,
    kind: 'reply',
    key: id,
    model: modelOf(record),
    effort: effortOf(record),
    usage: usageOf(record),
    texts,
    calls,
    synthetic: false,
    failed: finish === 'error' || finish === 'failed' || error !== undefined,
    error,
  };
  return [reply, ...results];
}

function messageEntries(record: JsonRecord, session: string | undefined, thread: EntryThread, where: string): readonly TranscriptEntry[] {
  const type = stringField(record, 'type');
  if (type === undefined) {
    throw new OpenCodeExportError(`${where}: a message has no type`);
  }
  if (type === 'user') {
    const text = stringField(record, 'text');
    if (text === undefined) {
      throw new OpenCodeExportError(`${where}: a user message has no text`);
    }
    const files = record['files'];
    if (files !== undefined && !Array.isArray(files)) {
      throw new OpenCodeExportError(`${where}: a user message's files is not a list`);
    }
    const base = baseOf(record, session, thread);
    const entry: InputEntry = {
      ...base,
      kind: 'input',
      text,
      parts: [],
      results: [],
      origin: 'person',
      turnOrigin: 'person',
      continuation: false,
      fromTool: false,
      background: undefined,
    };
    return [entry];
  }
  if (type === 'assistant') {
    return assistantEntries(record, session, thread, where);
  }
  if (type === 'idle') {
    const outcome = stringField(record, 'outcome');
    if (outcome !== 'succeeded') {
      throw new OpenCodeExportError(`${where}: an idle message has outcome ${JSON.stringify(outcome)} this reader does not know`);
    }
    return [{ ...baseOf(record, session, thread), kind: 'turn-end' }];
  }
  throw new OpenCodeExportError(`${where}: a message has type ${JSON.stringify(type)} this reader does not know`);
}

/**
 * Reads the JSON `opencode session export <id>` prints: its `info.id`, `info.parentID` when it is a helper session,
 * and each message mapped to teamrig's entries. A message or content part of another shape throws, never reads as
 * zero messages. It reads the CLI's output only and never opens OpenCode's database file.
 */
export function parseExport(text: string): OpenCodeExport {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new OpenCodeExportError(`the OpenCode session export is not JSON: ${errorMessage(error)}`);
  }
  if (!isRecord(value)) {
    throw new OpenCodeExportError('the OpenCode session export is not a JSON object');
  }
  const info = recordField(value, 'info');
  const messages = value['messages'];
  if (info === undefined || !Array.isArray(messages)) {
    throw new OpenCodeExportError('the OpenCode session export holds no info object and messages list');
  }
  const session = stringField(info, 'id');
  if (session === undefined || session === '') {
    throw new OpenCodeExportError('the OpenCode session export info names no session id');
  }
  const parent = stringField(info, 'parentID');
  const thread: EntryThread = parent === undefined || parent === '' ? 'main' : 'helper';
  const location = recordField(info, 'location');
  const time = recordField(info, 'time');
  const entries: TranscriptEntry[] = [];
  for (const [index, message] of messages.entries()) {
    if (!isRecord(message)) {
      throw new OpenCodeExportError(`the OpenCode session export message ${index} is not an object`);
    }
    entries.push(...messageEntries(message, session, thread, `the OpenCode session export message ${index}`));
  }
  return {
    session,
    parent: parent === undefined || parent === '' ? undefined : parent,
    title: stringField(info, 'title'),
    directory: location === undefined ? undefined : stringField(location, 'directory'),
    updatedAt: time === undefined ? undefined : nonNegativeNumber(time['updated']),
    entries,
  };
}

function eventBase(value: JsonRecord, id?: string): Pick<TranscriptEntry, 'at' | 'id' | 'parent' | 'session' | 'thread' | 'meta' | 'job'> {
  const stamp = nonNegativeNumber(value['timestamp']);
  return {
    at: stamp,
    id,
    parent: undefined,
    session: stringField(value, 'sessionID'),
    thread: value['thread'] === 'helper' ? 'helper' : 'main',
    meta: value['meta'] === true,
    job: undefined,
  };
}

function originOf(value: unknown): InputOrigin | undefined {
  return typeof value === 'string' ? INPUT_ORIGINS.find((origin) => origin === value) : undefined;
}

function callsOfPart(part: JsonRecord): readonly ReplyCall[] {
  const value = part['calls'];
  if (!Array.isArray(value)) {
    return [];
  }
  const calls: ReplyCall[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const id = stringField(item, 'id');
    const name = stringField(item, 'name');
    if (id === undefined || id === '' || name === undefined || name === '') {
      continue;
    }
    const input = recordField(item, 'input');
    calls.push({ id, name, input });
  }
  return calls;
}

function eventEntry(value: JsonRecord): TranscriptEntry {
  const type = stringField(value, 'type') ?? 'unknown';
  const part = recordField(value, 'part');
  if (type === 'prompt') {
    const text = stringField(value, 'text');
    if (text !== undefined) {
      const input: InputEntry = {
        ...eventBase(value, stringField(value, 'id')),
        kind: 'input',
        text,
        parts: [],
        results: [],
        origin: originOf(value['origin']),
        turnOrigin: originOf(value['turnOrigin']),
        continuation: value['continuation'] === true,
        fromTool: false,
        background: undefined,
      };
      return input;
    }
  }
  if (type === 'text' && part !== undefined && part['type'] === 'text') {
    const text = stringField(part, 'text');
    if (text !== undefined) {
      const reply: ReplyEntry = {
        ...eventBase(value, stringField(part, 'id')),
        kind: 'reply',
        key: undefined,
        model: undefined,
        effort: undefined,
        usage: undefined,
        texts: [text],
        calls: [],
        synthetic: false,
        failed: false,
        error: undefined,
      };
      return reply;
    }
  }
  if (type === 'tool_use' && part !== undefined && part['type'] === 'tool') {
    const callId = stringField(part, 'id');
    const state = recordField(part, 'state');
    if (callId !== undefined && state !== undefined) {
      const outcome = outcomeOfTool(part, state, callId, 'the OpenCode tool_use event');
      if (outcome !== undefined) {
        return { ...toolResultEntry(eventBase(value, callId), outcome) };
      }
    }
  }
  if (type === 'step_finish' && part !== undefined) {
    const reply: ReplyEntry = {
      ...eventBase(value, stringField(part, 'id')),
      kind: 'reply',
      key: stringField(part, 'messageID') ?? stringField(part, 'id'),
      model: modelOf(part),
      effort: effortOf(part) ?? stringField(part, 'effort'),
      usage: usageOf(part),
      texts: [],
      calls: callsOfPart(part),
      synthetic: false,
      failed: false,
      error: undefined,
    };
    return reply;
  }
  return { ...eventBase(value), kind: 'other', type };
}

function tokensOfUsage(usage: CallUsage | 'unreadable' | undefined): JsonRecord | null | undefined {
  if (usage === undefined) {
    return undefined;
  }
  if (usage === 'unreadable') {
    return null;
  }
  return {
    input: usage.input,
    output: usage.output,
    reasoning: 0,
    cache: {
      read: usage.cacheRead,
      write: usage.cacheWrite5m + usage.cacheWrite1h + usage.cacheWriteUnsplit,
    },
  };
}

function toolLineOf(outcome: ToolOutcome, where: string): JsonRecord {
  const state = outcome.isError
    ? { status: 'error', input: {}, error: { message: outcome.text } }
    : { status: 'completed', input: {}, content: [{ type: 'text', text: outcome.text }] };
  return {
    type: 'tool_use',
    sessionID: where,
    part: { type: 'tool', id: outcome.call ?? '', tool: 'tool', state },
  };
}

/**
 * A parsed session export as a stable append-only transcript stream: one event line per message part in order, built
 * from `parseExport`'s entries, so an earlier message keeps its bytes as the session grows. `entry()` reads these
 * lines like the CLI's event lines.
 */
export function exportTranscript(exported: OpenCodeExport): string {
  const lines: string[] = [];
  for (const entry of exported.entries) {
    if (entry.kind === 'input') {
      if (entry.results.length > 0) {
        for (const result of entry.results) {
          lines.push(JSON.stringify(toolLineOf(result, exported.session)));
        }
      } else if (entry.text !== undefined && !entry.meta) {
        lines.push(
          JSON.stringify({
            type: 'prompt',
            sessionID: entry.session ?? exported.session,
            timestamp: entry.at,
            id: entry.id,
            thread: entry.thread,
            meta: entry.meta,
            text: entry.text,
            ...(entry.origin === undefined ? {} : { origin: entry.origin }),
            ...(entry.turnOrigin === undefined ? {} : { turnOrigin: entry.turnOrigin }),
            ...(entry.continuation ? { continuation: true } : {}),
          }),
        );
      }
    } else if (entry.kind === 'reply') {
      const tokens = tokensOfUsage(entry.usage);
      const part: JsonRecord = {
        id: entry.key ?? entry.id ?? '',
        messageID: entry.key,
        ...(entry.model === undefined ? {} : { model: entry.model }),
        ...(entry.effort === undefined ? {} : { effort: entry.effort }),
        ...(tokens === undefined ? {} : { tokens }),
        ...(entry.calls.length === 0
          ? {}
          : { calls: entry.calls.map((call) => ({ id: call.id, name: call.name, ...(call.input === undefined ? {} : { input: call.input }) })) }),
      };
      lines.push(
        JSON.stringify({
          type: 'step_finish',
          sessionID: entry.session ?? exported.session,
          timestamp: entry.at,
          thread: entry.thread,
          meta: entry.meta,
          part,
        }),
      );
    }
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

function entryOfValue(value: JsonRecord): TranscriptEntry | UnreadLine {
  const type = stringField(value, 'type');
  // An export is one JSON document read by parseExport; its message lines are never events and must not be read as other.
  if (type === 'user' || type === 'assistant' || type === 'idle') {
    return DAMAGED;
  }
  return eventEntry(value);
}

/** OpenCode's event lines as teamrig's entries; export messages are left to `parseExport`. */
export const opencodeTranscriptReader: TranscriptReader = {
  entry(line: string, only?: readonly EntryKind[]) {
    if (!NOT_BLANK.test(line)) {
      return undefined;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return DAMAGED;
    }
    if (!isRecord(value)) {
      return NOT_AN_OBJECT;
    }
    let found: TranscriptEntry | UnreadLine;
    try {
      found = entryOfValue(value);
    } catch (error) {
      if (error instanceof OpenCodeExportError) {
        return DAMAGED;
      }
      throw error;
    }
    if (found.kind === 'unread' || only === undefined || only.includes(found.kind)) {
      return found;
    }
    return undefined;
  },
  // OpenCode files no plan under a name: its plan stays in the conversation.
  lastPlanSlug: () => undefined,
};

/** The shape of an OpenCode 2.5.1 session id, as recorded on the live proof page and read by slice 4. */
const SESSION_ID = /^ses_[A-Za-z0-9]+$/u;
/**
 * A word cmd.exe reads as itself: letters, digits and `_./:=+-` only. `%`, `^`, `!`, `"`, `&`, `|`, `<`, `>`, spaces
 * and line breaks stay out, so no word can expand a variable, close a quote or start another command.
 */
const CMD_SAFE_WORD = /^[A-Za-z0-9_./:=+-]+$/u;

/** The arguments that read one session's export through OpenCode's own CLI, which needs no database driver. */
export function exportArgs(session: string): readonly string[] {
  if (!SESSION_ID.test(session)) {
    throw new OpenCodeExportError(`the OpenCode session id to export, ${JSON.stringify(session)}, is not a ses_<id> session id`);
  }
  return ['session', 'export', session, '--standalone'];
}

/**
 * One OpenCode command line as the runner starts it: direct on POSIX, through cmd.exe for Windows' npm shim. Every
 * word must match the safe set or the request is refused, never quoted: cmd.exe reads `\"` as a literal backslash
 * and does not let it escape a `"`. With only safe words the line holds no quote, so Node quotes the whole line as one
 * command line argument for cmd.exe and `/d /s /c` strips that outer pair, leaving the plain line.
 */
export function opencodeRequest(platform: NodeJS.Platform, args: readonly string[]): ProgramRequest {
  if (platform !== 'win32') {
    return { program: PROGRAM, args };
  }
  const words = [PROGRAM, ...args];
  for (const word of words) {
    if (!CMD_SAFE_WORD.test(word)) {
      throw new OpenCodeExportError(`the OpenCode command word ${JSON.stringify(word)} is not a safe cmd.exe word`);
    }
  }
  return { program: 'cmd.exe', args: ['/d', '/s', '/c', words.join(' ')] };
}

/**
 * Reads session `session`'s export by running `opencode session export <id> --standalone` through the runner teamrig
 * hands its adapter, and parses its JSON. It touches no database file and opens no package of its own.
 */
export async function readSessionExport(run: ProgramRunner, session: string, platform: NodeJS.Platform = 'linux'): Promise<OpenCodeExport> {
  const result = await run(opencodeRequest(platform, exportArgs(session)));
  if (result.end.kind !== 'exited' || result.end.code !== 0) {
    const detail = result.stderr.trim() === '' ? '' : `: ${result.stderr.trim()}`;
    throw new OpenCodeExportError(`opencode session export ${session} failed (${result.end.kind})${detail}`);
  }
  return parseExport(result.stdout);
}
