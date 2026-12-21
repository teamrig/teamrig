import type { SecretScanner } from '../core/secrets.ts';
import type { ToolCall } from '../ports/host/index.ts';
import type { CallRefusal, RefusalEvent } from './call-refusal.ts';
import { maskCommand } from './log-mask.ts';
import { ASK_REFUSED_NOTE } from './permission.ts';
import { LOGGED_COMMAND_CHARS } from './prompt-refuse.ts';

/** How many characters of a guard's reason the security reviewer's line keeps. */
export const REFUSAL_REASON_CHARS = 300;
/** How many reached items (paths or words) the security reviewer's line names. */
export const REFUSAL_REACHED_MAX = 3;
/** How many characters of each reached item the security reviewer's line keeps. */
export const REFUSAL_REACHED_CHARS = 120;

/** how many tasks in progress the line names. A session may hold hundreds, and the inbox cuts a long line. */
export const REFUSAL_TASKS_NAMED = 3;

/** Where a refused call stood when its hook refused it, as the reviewer's line says it. */
const EVENT_WORDS: Readonly<Record<RefusalEvent, string>> = {
  'tool-start': 'before it ran',
  'permission-prompt': 'at its permission prompt',
};

/** What the security reviewer's line says of one refusal; names as the reviewer's team writes them. */
export interface RefusalFacts {
  readonly refusal: CallRefusal;
  /** The refused session, or undefined for a tab that is no session of the team. */
  readonly session: string | undefined;
  /** The session's tasks in progress. */
  readonly tasks: readonly string[];
  readonly tool: string | undefined;
  /** What the refused call acts on (callShownOf): its command, path, files, URL or the like. */
  readonly call: string | undefined;
  /** Who a false flag goes to: the refused session's lead. */
  readonly lead: string;
}

function given(text: string | undefined): string | undefined {
  return text === undefined || text.trim() === '' ? undefined : text;
}

/**
 * What a refused call acts on, by its kind: a shell call's command, the path a read or a search takes (else the
 * search's glob), the files an edit writes, a page's URL, a skill, a helper's type or a message's receiver;
 * undefined when it names none. A message's text and a question stay out: the reviewer judges the call, not its words.
 */
export function callShownOf(call: ToolCall): string | undefined {
  switch (call.kind) {
    case 'shell':
      return given(call.command);
    case 'read':
      return given(call.path);
    case 'search':
      return given(call.path) ?? given(call.glob);
    case 'edit':
      return given(call.files.flatMap((file) => given(file.path) ?? []).join(', '));
    case 'web':
      return given(call.url);
    case 'skill':
      return given(call.skill);
    case 'helper':
      return given(call.type);
    case 'message':
      return given(call.to);
    case 'ask':
    case 'schedule':
    case 'task-input':
    case 'other':
      return undefined;
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * A text masked as a hook log masks a command (a secret's value never survives it), on one line and cut, its last
 * full stop left to the line. The note an ask turned refusal carries is the same on every such refusal, so it goes;
 * the guard's own reason stays.
 */
function shown(text: string, max: number, scanner: SecretScanner): string {
  return cut(oneLine(maskCommand(text.replace(ASK_REFUSED_NOTE, ''), scanner)).replace(/\.$/, ''), max);
}

/**
 * Up to {@link REFUSAL_REACHED_MAX} distinct reached paths or words, each masked as a hook log masks a command,
 * collapsed to one line and cut to {@link REFUSAL_REACHED_CHARS}, plus how many further distinct items were omitted.
 * Trailing dots are kept: a path's trailing dot can be the bypass the guard refused it for.
 */
function reachedShown(items: readonly string[] | undefined, scanner: SecretScanner): { readonly shown: readonly string[]; readonly more: number } {
  if (items === undefined || items.length === 0) {
    return { shown: [], more: 0 };
  }
  const formatted = items
    .map((item) => cut(oneLine(maskCommand(item, scanner)), REFUSAL_REACHED_CHARS))
    .filter((item) => item !== '');
  const unique = [...new Set(formatted)];
  const kept = unique.slice(0, REFUSAL_REACHED_MAX);
  return { shown: kept, more: unique.length - kept.length };
}

/** The tasks in progress as the line names them: the first REFUSAL_TASKS_NAMED, then how many more there are. */
function tasksShown(tasks: readonly string[]): string {
  if (tasks.length === 0) {
    return 'no task in progress';
  }
  const named = tasks.slice(0, REFUSAL_TASKS_NAMED).join(', ');
  return tasks.length > REFUSAL_TASKS_NAMED ? `${named}, +${tasks.length - REFUSAL_TASKS_NAMED} more` : named;
}

/** The one silent inbox line that asks the security reviewer to judge a hook refusal safe or a false flag. */
export function refusalLine(facts: RefusalFacts, scanner: SecretScanner): string {
  const who = facts.session ?? 'a tab with no team session';
  const tasks = tasksShown(facts.tasks);
  const tool = facts.tool ?? 'tool';
  const call = facts.call === undefined ? undefined : shown(facts.call, LOGGED_COMMAND_CHARS, scanner);
  const reason = shown(facts.refusal.reason, REFUSAL_REASON_CHARS, scanner);
  const reached = reachedShown(facts.refusal.reached, scanner);
  const more = reached.more > 0 ? ` and ${reached.more} more` : '';
  const reachedPart = reached.shown.length === 0 ? '' : ` Reached: ${reached.shown.join(', ')}${more}.`;
  return (
    `Hook refusal to triage: ${who} (${tasks}) had a ${tool} call refused ${EVENT_WORDS[facts.refusal.event]}` +
    `${call === undefined ? '' : `: ${call}`}. Reason: ${reason === '' ? 'none given' : reason}.${reachedPart} ` +
    `Judge it safe or a false flag; for a false flag, raise with ${facts.lead} whether the guard rule or the session guideline changes.`
  );
}
