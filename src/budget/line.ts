import { BLOCK_START_WORDS, isBlockStartLine } from '../core/work-block.ts';
import type { CallUsage, EntryKind, HookNoteEntry, InputEntry, ReplyEntry, ShellDialect, ToolCall, ToolCallShape, ToolKind as CallKind, TranscriptReader } from '../ports/host/index.ts';
import { isPushedPrompt, isStopFeedback } from './turn-origin.ts';

/**
 * A tool the model called in a reply, as the host's tool-call shape reads it: what it is for and the fields the budget,
 * the lead boundary and the scans read, never the tool's name or its input's keys, so each host's calls count alike.
 */
export interface ToolUse {
  readonly id: string;
  /** The tool as the host names it: for a line's text, never for a decision. */
  readonly name: string;
  /** What the call is for, whatever the host names the tool. */
  readonly kind: CallKind;
  /** The language of a shell call's command; set only on a shell call. */
  readonly dialect?: ShellDialect;
  /** A shell call's command line; undefined for any other call and for a shell call that names none. */
  readonly command: string | undefined;
  /** The file or folder the call works on: a read's file, a search's folder, an edit's first file, when it names one. */
  readonly path?: string;
  /** The skill a skill call loads. */
  readonly skill?: string;
  /** The agent type a helper runs: the one the call names, else the host's default. */
  readonly agent?: string;
  /** The address a web call reads; unset for a web search. */
  readonly url?: string;
  /** True for a call run in the background, whose end a task notification reports. */
  readonly background?: boolean;
  /** The files the call edits (one for a single-file edit, many for a patch); empty for a call that edits none. */
  readonly edits: readonly string[];
}

/** What came back for one tool call: its text, and whether Claude Code marked it an error. */
export interface ToolResult {
  readonly id: string;
  readonly isError: boolean;
  readonly text: string;
}

/**
 * One API call's transcript line. A reply with several content blocks is written as several lines
 * that share the message id and request id (`key`) and repeat the usage, so a reader joins them.
 */
export interface CallLine {
  readonly kind: 'call';
  /** `message.id|requestId`; undefined for a reply with no message id, which nothing can join or dedupe. */
  readonly key: string | undefined;
  /** Epoch ms of the line; undefined when it has no readable timestamp. */
  readonly at: number | undefined;
  /** False for a subagent's reply (a sidechain) and for a line that does not say. */
  readonly mainThread: boolean;
  readonly usage: CallUsage;
  readonly tools: readonly ToolUse[];
  /** The model that wrote the reply, when the line names it. */
  readonly model?: string;
  /** The reasoning effort the reply ran at, when the line names it. */
  readonly effort?: string;
}

/** A user line that carries tool results. */
export interface ResultsLine {
  readonly kind: 'results';
  readonly at: number | undefined;
  readonly results: readonly ToolResult[];
}

/**
 * What started a turn: the owner, a peer's message, a notification (a finished background task or a
 * helper's handback), a scheduled wake, a subagent's own prompt, or anything else.
 */
export const TURN_TRIGGERS = ['owner', 'peer', 'notification', 'scheduled', 'subagent', 'other'] as const;
export type TurnTrigger = (typeof TURN_TRIGGERS)[number];

/** A user line with no tool result: a prompt, a peer message or a notification, so a new turn starts. */
export interface PromptLine {
  readonly kind: 'prompt';
  readonly at: number | undefined;
  /** What started the turn; `continuation` for the summary that resumes a compacted session. */
  readonly trigger: TurnTrigger | 'continuation';
  /** The slash commands the prompt runs (`<command-name>/x</command-name>`), without the slash; a skill typed as `/name` loads it. */
  readonly commands: readonly string[];
  /** For a task notification, the id of the background tool call it reports on (its `<tool-use-id>`), when it names one. */
  readonly answers?: string;
  /** The task ids the prompt names (`T123`), each once in order; absent when it names none. */
  readonly tasks?: readonly string[];
  /** True when the team's own machinery started the turn (`turn-origin.ts`), not a person or a finished task. */
  readonly pushed?: true;
}

/** Claude Code compacted the session's context here. */
export interface CompactLine {
  readonly kind: 'compact';
  readonly at: number | undefined;
}

/**
 * A SessionStart hook's note that is the session's work-block start (core/work-block.ts, T1529): it holds what
 * `teamrig start` prints first, so the meter takes it as the block's `start`.
 */
export interface StartNoteLine {
  readonly kind: 'start-note';
  readonly at: number | undefined;
}

export type TranscriptLine = CallLine | ResultsLine | PromptLine | CompactLine | StartNoteLine;

/** The fields of a call that a ToolUse carries, by its kind. */
function fieldsOf(call: ToolCall): Omit<ToolUse, 'id' | 'name' | 'kind' | 'background'> {
  const plain = { command: undefined, edits: [] };
  switch (call.kind) {
    case 'shell':
      return { dialect: call.dialect, command: call.command, edits: [] };
    case 'read':
    case 'search':
      return { ...plain, ...(call.path === undefined ? {} : { path: call.path }) };
    case 'edit': {
      const edits = call.files.flatMap((file) => (file.path === undefined ? [] : [file.path]));
      return { command: undefined, edits, ...(edits[0] === undefined ? {} : { path: edits[0] }) };
    }
    case 'skill':
      return { ...plain, ...(call.skill === undefined ? {} : { skill: call.skill }) };
    case 'helper':
      return { ...plain, ...(call.type === undefined ? {} : { agent: call.type }) };
    case 'web':
      return { ...plain, ...(call.url === undefined ? {} : { url: call.url }) };
    case 'message':
    case 'ask':
    case 'schedule':
    case 'task-input':
    case 'other':
      return plain;
  }
}

/** A tool call as the budget reads it, from the host's id of the call and the call as the host's tool-call shape reads it. */
export function toolUseOf(id: string, call: ToolCall): ToolUse {
  return { id, name: call.name, kind: call.kind, ...fieldsOf(call), ...(call.background === true ? { background: true } : {}) };
}

const COMMAND_NAME = /<command-name>\/?([^<\s]+)<\/command-name>/g;
/** A register task id as a word: `T` and a number with no leading zero. */
const TASK_MENTION = /\bT[1-9]\d*\b/g;

/** The slash commands a prompt's text runs, without the slash, in order. */
export function commandsIn(text: string): string[] {
  return Array.from(text.matchAll(COMMAND_NAME), (match) => match[1] ?? '').filter((name) => name !== '');
}

/** The task ids a prompt's text names, each once, in order. */
export function tasksIn(text: string): string[] {
  return [...new Set(text.match(TASK_MENTION) ?? [])];
}

const TOOL_USE_ID = /<tool-use-id>([^<\s]+)<\/tool-use-id>/;

/** A reply entry as a call, each tool read with the host's tool-call shape; undefined for a reply without readable usage. */
export function callLineOf(entry: ReplyEntry, toolCall: ToolCallShape): CallLine | undefined {
  const { usage, model, effort } = entry;
  if (usage === undefined || usage === 'unreadable') {
    return undefined;
  }
  return {
    kind: 'call',
    key: entry.key,
    at: entry.at,
    mainThread: entry.thread === 'main',
    usage,
    tools: entry.calls.map((call) => toolUseOf(call.id, toolCall.normalize(call.name, call.input ?? {}))),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

/** An input's text: the plain content, else its text parts joined. */
function inputText(entry: InputEntry): string {
  return entry.text ?? entry.parts.join('');
}

/**
 * What started the turn an input begins, from the two origin marks the host writes, else from the text a peer
 * message or a notification starts with.
 */
function inputTrigger(entry: InputEntry, text: string): TurnTrigger | 'continuation' {
  if (entry.continuation) {
    return 'continuation';
  }
  if (entry.thread === 'helper') {
    return 'subagent';
  }
  const { origin, turnOrigin } = entry;
  if (turnOrigin === 'scheduled') {
    return 'scheduled';
  }
  if (origin === 'handback') {
    return 'notification';
  }
  if (origin === 'peer') {
    return 'peer';
  }
  if (origin === 'notification' || turnOrigin === 'notification' || text.includes('<task-notification')) {
    return 'notification';
  }
  if (origin === 'person' || turnOrigin === 'person') {
    return 'owner';
  }
  return turnOrigin === 'peer' || text.startsWith('<cross-session-message') ? 'peer' : 'other';
}

/** A prompt line; only a notification's own `<tool-use-id>` names the call it answers, never one a message quotes. */
function promptLineOf(entry: InputEntry): PromptLine {
  const text = inputText(entry);
  const trigger = inputTrigger(entry, text);
  const answers = trigger === 'notification' ? TOOL_USE_ID.exec(text)?.[1] : undefined;
  const tasks = tasksIn(text);
  return {
    kind: 'prompt',
    at: entry.at,
    trigger,
    commands: commandsIn(text),
    ...(answers === undefined ? {} : { answers }),
    ...(tasks.length === 0 ? {} : { tasks }),
    ...(isPushedPrompt(text) ? { pushed: true } : {}),
  };
}

/** An input as results or a prompt; undefined for text the host adds itself. A result naming no call is left out. */
function inputLineOf(entry: InputEntry): ResultsLine | PromptLine | undefined {
  if (entry.meta) {
    return undefined;
  }
  const results = entry.results.flatMap((result) => (result.call === undefined ? [] : [{ id: result.call, isError: result.isError, text: result.text }]));
  return results.length > 0 ? { kind: 'results', at: entry.at, results } : promptLineOf(entry);
}

/**
 * A hook's note written as the session started, whose text holds a work-block start line (core/work-block.ts);
 * undefined for any other note.
 */
function startNoteLineOf(entry: HookNoteEntry): StartNoteLine | undefined {
  return entry.atStart && entry.texts.some((text) => text.split('\n').some(isBlockStartLine)) ? { kind: 'start-note', at: entry.at } : undefined;
}

/** The entry kinds the meter counts; a hook's note is asked for only on a line that can hold a work-block start. */
const COUNTED_KINDS = ['reply', 'input', 'compact'] as const satisfies readonly EntryKind[];
const COUNTED_KINDS_AND_NOTES = [...COUNTED_KINDS, 'hook-note'] as const satisfies readonly EntryKind[];

/**
 * One transcript line as what the meter counts; undefined for the many lines it ignores (notes other than a
 * work-block start, a reply without readable usage, text the host adds itself, every other kind) and for a damaged
 * or torn line. The reader is asked for the few kinds counted, so most other lines are never parsed; each call is read
 * with the host's tool-call shape.
 */
export function transcriptLineOf(reader: TranscriptReader, raw: string, toolCall: ToolCallShape): TranscriptLine | undefined {
  const entry = reader.entry(raw, raw.includes(BLOCK_START_WORDS) ? COUNTED_KINDS_AND_NOTES : COUNTED_KINDS);
  switch (entry?.kind) {
    case 'reply':
      return callLineOf(entry, toolCall);
    case 'input':
      return inputLineOf(entry);
    case 'compact':
      return { kind: 'compact', at: entry.at };
    case 'hook-note':
      return startNoteLineOf(entry);
    default:
      return undefined;
  }
}

/**
 * A Stop hook's push, which the host writes as its own text. `transcriptLineOf` skips such lines and must go on
 * skipping them, or the meter's turn counts move: only the rollup, which needs to see the turn start, reads this.
 */
export function stopFeedbackOf(reader: TranscriptReader, raw: string): PromptLine | undefined {
  const entry = reader.entry(raw, ['input']);
  return entry?.kind === 'input' && entry.meta && isStopFeedback(inputText(entry)) ? promptLineOf(entry) : undefined;
}
