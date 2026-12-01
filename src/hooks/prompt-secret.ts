import { KIT_NAME } from '../core/home.ts';
import type { PromptSecret } from '../secret-guard/prompt-secrets.ts';

/**
 * The prompt secret block (T1481): a prompt that holds a secret is stopped before the model reads it and kept out of the
 * transcript, and the reason shown to the person names only the secret's shape, says what to send instead, and tells
 * what the history clean removed.
 */

/** What the history clean did at the block. */
export type HistoryOutcome =
  /** Cleaned: `lines` of the host's prompt history and `pastes` pasted texts held the secret and are gone. */
  | { readonly kind: 'cleaned'; readonly lines: number; readonly pastes: number }
  /** The clean failed, and the blocked prompt is pending: the next prompt cleans again. */
  | { readonly kind: 'retry' }
  /** Not even recorded as pending: nothing cleans for it again. */
  | { readonly kind: 'failed' }
  /** No clean ran: the host tells none of its folders, so a prompt history it may keep cannot be looked for. */
  | { readonly kind: 'unknown' };

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function outcomeNote(outcome: HistoryOutcome, host: string): string | undefined {
  switch (outcome.kind) {
    case 'cleaned':
      return outcome.lines + outcome.pastes === 0
        ? undefined
        : `Removed from ${host}'s prompt history: ${counted(outcome.lines, 'line')} and ${counted(outcome.pastes, 'pasted text')} that held it.`;
    case 'retry':
      return `Cleaning it out of ${host}'s prompt history failed; your next prompt tries again.`;
    case 'failed':
      return `Cleaning it out of ${host}'s prompt history failed: an earlier prompt that held it may stay in that history.`;
    case 'unknown':
      return `${KIT_NAME} does not know where this host keeps a prompt history, so it cleaned none.`;
  }
}

/**
 * Why the prompt was stopped: the shapes `found` names, never a value, what to send instead and the clean's outcome.
 * `host` is the name of the AI CLI the person types in (`hostNameOf`): the text names that one, on every host (T5812).
 */
export function promptSecretReason(found: readonly PromptSecret[], outcome: HistoryOutcome, host: string): string {
  const shapes = [...new Set(found.map(({ description }) => description))].join(', ');
  const note = outcomeNote(outcome, host);
  const reason = `${KIT_NAME} stopped this prompt before ${host} read it: it looks like it holds a secret (${shapes}). Send its name or the file it is kept in instead; the value counts as leaked: rotate it.`;
  return note === undefined ? reason : `${reason} ${note}`;
}
