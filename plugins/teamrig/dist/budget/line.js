import { BLOCK_START_WORDS, isBlockStartLine } from "../core/work-block.js";
import { isPushedPrompt, isStopFeedback } from "./turn-origin.js";
/**
 * What started a turn: the owner, a peer's message, a notification (a finished background task or a
 * helper's handback), a scheduled wake, a subagent's own prompt, or anything else.
 */
export const TURN_TRIGGERS = ['owner', 'peer', 'notification', 'scheduled', 'subagent', 'other'];
/** The fields of a call that a ToolUse carries, by its kind. */
function fieldsOf(call) {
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
export function toolUseOf(id, call) {
    return { id, name: call.name, kind: call.kind, ...fieldsOf(call), ...(call.background === true ? { background: true } : {}) };
}
const COMMAND_NAME = /<command-name>\/?([^<\s]+)<\/command-name>/g;
/** A register task id as a word: `T` and a number with no leading zero. */
const TASK_MENTION = /\bT[1-9]\d*\b/g;
/** The slash commands a prompt's text runs, without the slash, in order. */
export function commandsIn(text) {
    return Array.from(text.matchAll(COMMAND_NAME), (match) => match[1] ?? '').filter((name) => name !== '');
}
/** The task ids a prompt's text names, each once, in order. */
export function tasksIn(text) {
    return [...new Set(text.match(TASK_MENTION) ?? [])];
}
const TOOL_USE_ID = /<tool-use-id>([^<\s]+)<\/tool-use-id>/;
/** A reply entry as a call, each tool read with the host's tool-call shape; undefined for a reply without readable usage. */
export function callLineOf(entry, toolCall) {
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
function inputText(entry) {
    return entry.text ?? entry.parts.join('');
}
/**
 * What started the turn an input begins, from the two origin marks the host writes, else from the text a peer
 * message or a notification starts with.
 */
function inputTrigger(entry, text) {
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
function promptLineOf(entry) {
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
function inputLineOf(entry) {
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
function startNoteLineOf(entry) {
    return entry.atStart && entry.texts.some((text) => text.split('\n').some(isBlockStartLine)) ? { kind: 'start-note', at: entry.at } : undefined;
}
/** The entry kinds the meter counts; a hook's note is asked for only on a line that can hold a work-block start. */
const COUNTED_KINDS = ['reply', 'input', 'compact'];
const COUNTED_KINDS_AND_NOTES = [...COUNTED_KINDS, 'hook-note'];
/**
 * One transcript line as what the meter counts; undefined for the many lines it ignores (notes other than a
 * work-block start, a reply without readable usage, text the host adds itself, every other kind) and for a damaged
 * or torn line. The reader is asked for the few kinds counted, so most other lines are never parsed; each call is read
 * with the host's tool-call shape.
 */
export function transcriptLineOf(reader, raw, toolCall) {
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
export function stopFeedbackOf(reader, raw) {
    const entry = reader.entry(raw, ['input']);
    return entry?.kind === 'input' && entry.meta && isStopFeedback(inputText(entry)) ? promptLineOf(entry) : undefined;
}
