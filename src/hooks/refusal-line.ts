import { recordField, stringField, type JsonRecord } from '../core/guards.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { maskCommand } from './log-mask.ts';
import { ASK_REFUSED_NOTE } from './permission.ts';
import { LOGGED_COMMAND_CHARS } from './prompt-refuse.ts';
import type { Refusal } from './refusal-of.ts';

/** How many characters of a guard's reason the security reviewer's line keeps. */
export const REFUSAL_REASON_CHARS = 300;

/** The tool_input fields that name what a refused call acts on, the first one present taken. */
const CALL_FIELDS: readonly string[] = ['command', 'file_path', 'path', 'pattern', 'url'];

/** What the security reviewer's line says of one refusal; names as the reviewer's team writes them. */
export interface RefusalFacts {
  readonly refusal: Refusal;
  /** The refused session, or undefined for a tab that is no session of the team. */
  readonly session: string | undefined;
  /** The session's tasks in progress. */
  readonly tasks: readonly string[];
  readonly tool: string | undefined;
  /** The command, or the path or pattern, the refused call acts on. */
  readonly call: string | undefined;
  /** Who a false flag goes to: the refused session's lead. */
  readonly lead: string;
}

/** The command of a refused call, else the path, pattern or URL it acts on; undefined when it names none. */
export function callShownOf(payload: JsonRecord): string | undefined {
  const input = recordField(payload, 'tool_input');
  if (input === undefined) {
    return undefined;
  }
  return CALL_FIELDS.map((field) => stringField(input, field)).find((value) => value !== undefined && value.trim() !== '');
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

/** The one silent inbox line that asks the security reviewer to judge a hook refusal safe or a false flag. */
export function refusalLine(facts: RefusalFacts, scanner: SecretScanner): string {
  const who = facts.session ?? 'a tab with no team session';
  const tasks = facts.tasks.length === 0 ? 'no task in progress' : facts.tasks.join(', ');
  const tool = facts.tool ?? 'tool';
  const call = facts.call === undefined ? undefined : shown(facts.call, LOGGED_COMMAND_CHARS, scanner);
  const reason = shown(facts.refusal.reason, REFUSAL_REASON_CHARS, scanner);
  return (
    `Hook refusal to triage: ${who} (${tasks}) had a ${tool} call refused at ${facts.refusal.event}` +
    `${call === undefined ? '' : `: ${call}`}. Reason: ${reason === '' ? 'none given' : reason}. ` +
    `Judge it safe or a false flag; for a false flag, raise with ${facts.lead} whether the guard rule or the session guideline changes.`
  );
}
