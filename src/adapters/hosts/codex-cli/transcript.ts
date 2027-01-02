import {
  instantField,
  isRecord,
  recordField,
  stringField,
  USAGE_LIMIT_ERROR,
  type CallUsage,
  type EntryKind,
  type InputEntry,
  type JsonRecord,
  type ReplyCall,
  type ReplyEntry,
  type ToolOutcome,
  type TranscriptEntry,
  type TranscriptReader,
  type UnreadLine,
} from '../../../plugin-api/index.ts';
import { tokenCountOfLine } from './token-count.ts';

/**
 * A Codex CLI rollout (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`) as the entries teamrig's readers share.
 * This file is the only place that names a field of a rollout's lines but the `token_count` and `turn_context`
 * readers beside it.
 *
 * Each line is `{"timestamp", "type", "payload"}`. Codex writes what the model was given and wrote as
 * `response_item` lines, and what its own interface showed as `event_msg` lines, so a prompt and a reply appear in
 * both: the `response_item` is read (it holds the tool calls and their outputs too) and the `event_msg` copy is read
 * as another kind. What a reply cost is a `token_count` event written once per model call, apart from the call's
 * items, so it is read as a reply of no text that carries the use. A rollout is one conversation: a helper writes
 * its own rollout, and no line marks its thread.
 *
 * The shapes are held to a rollout recorded on Codex CLI 0.171.0-alpha.13.2 (`testing/rollout-sample.jsonl`). That
 * build also writes `event_msg item_completed` copies of each message and call: they are read as another kind, so no
 * prompt, text or call is read twice.
 */

/**
 * Text that can only be on a line of the kind, tested before the line is parsed: Codex writes each line as compact
 * JSON, so a field of the line reads `"role":"user"`, while a copy quoted inside a text is escaped. A kind Codex
 * writes no line for has none, so no line can be one.
 */
const KIND_WORDS = {
  input: ['"role":"user"', '"role":"developer"', '_output"'],
  reply: ['"role":"assistant"', '_call"', '"token_count"'],
  compact: ['"type":"compacted"'],
  'turn-end': ['"task_complete"', '"turn_complete"', '"turn_aborted"'],
  continued: [],
  'hook-note': [],
  'scheduled-carry': [],
  'scheduled-fire': [],
  environment: [],
  'queued-prompt': [],
  'model-switch': [],
  title: [],
  other: undefined,
} as const satisfies Readonly<Record<EntryKind, readonly string[] | undefined>>;

/** The tool calls a reply can make: a function call, a freeform one, a local shell call and a web search. */
const CALL_TYPES: ReadonlySet<string> = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call']);

/** The outputs that answer a call: a function call's and a freeform one's. */
const OUTPUT_TYPES: ReadonlySet<string> = new Set(['function_call_output', 'custom_tool_call_output']);

/**
 * The events that say nothing more is coming: the turn ended (`task_complete`, renamed `turn_complete` in newer
 * source), or the person stopped it (`turn_aborted`).
 */
const TURN_END_EVENTS: ReadonlySet<string> = new Set(['task_complete', 'turn_complete', 'turn_aborted']);

/**
 * How the texts Codex itself puts in a `user` message start: the folder and sandbox it runs in, the project's
 * instructions, and the note it gives the model after the person stopped a turn. A person's prompt is never one of
 * them, so such a message is the host's own.
 */
const HOST_TEXT_STARTS: readonly string[] = ['<environment_context>', '<user_instructions>', '# AGENTS.md instructions', '<turn_aborted>'];

const DAMAGED: UnreadLine = { kind: 'unread', reason: 'damaged' };
const NOT_AN_OBJECT: UnreadLine = { kind: 'unread', reason: 'not-an-object' };

type Base = Pick<TranscriptEntry, 'at' | 'id' | 'parent' | 'session' | 'thread' | 'meta' | 'job'>;

function baseOf(line: JsonRecord, payload: JsonRecord | undefined): Base {
  return {
    at: instantField(line, 'timestamp'),
    id: payload === undefined ? undefined : stringField(payload, 'id'),
    parent: undefined,
    session: undefined,
    thread: undefined,
    meta: false,
    job: undefined,
  };
}

/** The texts of a message's parts, in order: `input_text` given to the model, `output_text` it wrote. */
function textsOf(payload: JsonRecord): readonly string[] {
  const content = payload['content'];
  if (!Array.isArray(content)) {
    return [];
  }
  return content.filter(isRecord).flatMap((part) => (part['type'] === 'input_text' || part['type'] === 'output_text' ? (stringField(part, 'text') ?? []) : []));
}

function inputBase(base: Base): Omit<InputEntry, 'parts' | 'results' | 'meta'> {
  return { ...base, kind: 'input', text: undefined, origin: undefined, turnOrigin: undefined, continuation: false, fromTool: false, background: undefined };
}

/** A message given to the model: a person's prompt, or Codex's own text (a `developer` message, or a context note). */
function promptOf(base: Base, payload: JsonRecord): InputEntry {
  const parts = textsOf(payload);
  const meta = payload['role'] === 'developer' || parts.some((text) => HOST_TEXT_STARTS.some((start) => text.startsWith(start)));
  return { ...inputBase(base), meta, parts, results: [] };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The header line of `exec_command`'s text output that holds the exit code, and the line its output follows. */
const EXIT_LINE = /^Process exited with code (-?\d+)$/m;
const OUTPUT_MARK = '\nOutput:\n';

/**
 * `exec_command`'s output as Codex 0.171 writes it: a text of header lines (`Wall time`, `Process exited with code N`,
 * `Original token count`), then `Output:` and the command's own output. A text with no exit line is no shell output.
 */
function execOutcome(call: string | undefined, text: string): ToolOutcome | undefined {
  const exit = EXIT_LINE.exec(text);
  const mark = text.indexOf(OUTPUT_MARK);
  if (exit === null || mark === -1 || exit.index > mark) {
    return undefined;
  }
  const exitCode = Number(exit[1]);
  return { call, isError: exitCode !== 0, text: text.slice(mark + OUTPUT_MARK.length), data: { exit_code: exitCode } };
}

/**
 * Shell's output: the JSON text of `output` and `metadata.exit_code` the older shell tool writes, or the header text
 * `exec_command` writes.
 */
function shellOutcome(call: string | undefined, text: string): ToolOutcome | undefined {
  const value = parsed(text);
  if (!isRecord(value)) {
    return execOutcome(call, text);
  }
  const output = stringField(value, 'output');
  const metadata = recordField(value, 'metadata');
  const exitCode = metadata?.['exit_code'];
  if (output === undefined || metadata === undefined || typeof exitCode !== 'number') {
    return undefined;
  }
  return { call, isError: exitCode !== 0, text: output, data: metadata };
}

/**
 * What answers a call: a plain text, a list of content parts, or the object form with `content` and a `success`
 * mark; a shell's text is unwrapped to its output and exit code. A text with no mark of failure is read as no failure.
 */
function outcomeOf(payload: JsonRecord): ToolOutcome {
  const call = stringField(payload, 'call_id');
  const output = payload['output'];
  if (typeof output === 'string') {
    return shellOutcome(call, output) ?? { call, isError: false, text: output, data: undefined };
  }
  if (Array.isArray(output)) {
    return { call, isError: false, text: textsOf({ content: output }).join('\n'), data: undefined };
  }
  if (isRecord(output)) {
    const content = stringField(output, 'content') ?? '';
    const outcome = shellOutcome(call, content) ?? { call, isError: false, text: content, data: undefined };
    return { ...outcome, isError: outcome.isError || output['success'] === false };
  }
  return { call, isError: false, text: '', data: undefined };
}

function resultOf(base: Base, payload: JsonRecord): InputEntry {
  return { ...inputBase(base), meta: false, parts: [], results: [outcomeOf(payload)], fromTool: true };
}

function replyBase(base: Base): ReplyEntry {
  return { ...base, kind: 'reply', key: base.id, model: undefined, effort: undefined, usage: undefined, texts: [], calls: [], synthetic: false, failed: false, error: undefined };
}

/** A call's input: a function call's JSON arguments, or the fields of a local shell call's action; none for a freeform call. */
function callInputOf(payload: JsonRecord): JsonRecord | undefined {
  const args = payload['arguments'];
  if (typeof args === 'string') {
    const value = parsed(args);
    return isRecord(value) ? value : undefined;
  }
  return recordField(payload, 'action');
}

function callOf(payload: JsonRecord): ReplyCall | undefined {
  const id = stringField(payload, 'call_id') ?? stringField(payload, 'id');
  const type = stringField(payload, 'type');
  const name = type === 'local_shell_call' ? 'local_shell' : type === 'web_search_call' ? 'web_search' : stringField(payload, 'name');
  return id === undefined || name === undefined ? undefined : { id, name, input: callInputOf(payload) };
}

function callReplyOf(base: Base, payload: JsonRecord): ReplyEntry {
  const call = callOf(payload);
  return { ...replyBase(base), calls: call === undefined ? [] : [call] };
}

function spendsNothing(usage: CallUsage): boolean {
  return usage.input === 0 && usage.cacheRead === 0 && usage.output === 0;
}

/**
 * What joins the `token_count`s of one model call: the session's running total after it. Codex writes the last
 * call's count again with the same total when a turn starts on a resumed thread, so that copy shares its key and the
 * meter counts it once. Two sessions whose totals match in all four counts would share a key too; a recorded total is
 * a real call's, so that takes identical runs. Undefined when the total is unreadable.
 */
function usageKeyOf(line: JsonRecord): string | undefined {
  const total = recordField(recordField(recordField(line, 'payload') ?? {}, 'info') ?? {}, 'total_token_usage');
  if (total === undefined) {
    return undefined;
  }
  const counts = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens'].map((field) => total[field]);
  return counts.every((count) => typeof count === 'number') ? `token_count:${counts.join(':')}` : undefined;
}

/**
 * A `token_count` as the use of its model call. One with no call's use is another kind: Codex writes one with only
 * the limits, and after a compaction one whose last use is all zero.
 */
function usageReplyOf(base: Base, line: JsonRecord): ReplyEntry | undefined {
  const count = tokenCountOfLine(line);
  if (count === undefined) {
    return undefined;
  }
  const usage: CallUsage | 'unreadable' | undefined = count.kind === 'refused' ? 'unreadable' : count.call;
  if (usage === undefined || (usage !== 'unreadable' && spendsNothing(usage))) {
    return undefined;
  }
  return { ...replyBase(base), id: undefined, key: usage === 'unreadable' ? undefined : usageKeyOf(line), usage };
}

function responseItemOf(base: Base, payload: JsonRecord): TranscriptEntry | undefined {
  const type = stringField(payload, 'type');
  if (type === 'message') {
    const role = payload['role'];
    if (role === 'assistant') {
      return { ...replyBase(base), texts: textsOf(payload) };
    }
    return role === 'user' || role === 'developer' ? promptOf(base, payload) : undefined;
  }
  if (type !== undefined && CALL_TYPES.has(type)) {
    return callReplyOf(base, payload);
  }
  return type !== undefined && OUTPUT_TYPES.has(type) ? resultOf(base, payload) : undefined;
}

/** Codex's name for the plan's usage limit. Its spend limits have names of their own, as no reset lifts them. */
const CODEX_USAGE_LIMIT = 'usage_limit_exceeded';

/**
 * The error a turn's end tells (`error.codex_error_info`): a bare name, or an object of one field named for it. Codex
 * runs no hook when a turn fails, so this line is the only word of it.
 */
function turnErrorOf(payload: JsonRecord): string | undefined {
  const info = recordField(payload, 'error')?.['codex_error_info'];
  const name = isRecord(info) ? Object.keys(info)[0] : info;
  if (typeof name !== 'string') {
    return undefined;
  }
  return name === CODEX_USAGE_LIMIT ? USAGE_LIMIT_ERROR : name;
}

function turnEndOf(base: Base, payload: JsonRecord): TranscriptEntry {
  const error = turnErrorOf(payload);
  return { ...base, kind: 'turn-end', ...(error === undefined ? {} : { error }) };
}

function eventOf(base: Base, line: JsonRecord, payload: JsonRecord): TranscriptEntry | undefined {
  const type = stringField(payload, 'type');
  if (type === 'token_count') {
    return usageReplyOf(base, line);
  }
  return type !== undefined && TURN_END_EVENTS.has(type) ? turnEndOf(base, payload) : undefined;
}

/** The type a line of no shared kind is counted under: its event's or item's own type, else the line's. */
function otherTypeOf(type: string | undefined, payload: JsonRecord | undefined): string | undefined {
  return (type === 'event_msg' || type === 'response_item') && payload !== undefined ? (stringField(payload, 'type') ?? type) : type;
}

function entryOf(line: JsonRecord): TranscriptEntry {
  const type = stringField(line, 'type');
  const payload = recordField(line, 'payload');
  const base = baseOf(line, payload);
  let found: TranscriptEntry | undefined;
  if (payload !== undefined && type === 'response_item') {
    found = responseItemOf(base, payload);
  } else if (payload !== undefined && type === 'event_msg') {
    found = eventOf(base, line, payload);
  } else if (type === 'compacted') {
    found = { ...base, kind: 'compact' };
  }
  return found ?? { ...base, kind: 'other', type: otherTypeOf(type, payload) };
}

function entryOfLine(line: string): TranscriptEntry | UnreadLine {
  const value = parsed(line);
  if (value === undefined) {
    return DAMAGED;
  }
  return isRecord(value) ? entryOf(value) : NOT_AN_OBJECT;
}

function canBe(line: string, only: readonly EntryKind[]): boolean {
  return only.some((kind) => {
    const words = KIND_WORDS[kind];
    return words === undefined || words.some((word) => line.includes(word));
  });
}

const NOT_BLANK = /\S/;

/** Codex CLI's rollout lines as teamrig's entries. */
export const transcriptReader: TranscriptReader = {
  entry(line, only) {
    if ((only !== undefined && !canBe(line, only)) || !NOT_BLANK.test(line)) {
      return undefined;
    }
    const found = entryOfLine(line);
    return found.kind === 'unread' || only === undefined || only.includes(found.kind) ? found : undefined;
  },
  // Codex files no plan under a name: its plan tool keeps the plan in the conversation.
  lastPlanSlug: () => undefined,
};
