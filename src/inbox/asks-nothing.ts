/**
 * Whether an inbox line asks nothing of its receiver (T2538, T2217 F4), so a `--wake now` on it wakes a tab for a
 * turn that does no work. "No reply needed" means "don't answer me", not "nothing to do": a line says it and still
 * asks for work when it carries an ask (`Ask:`, "Reply needed", "Decision needed", "please", "can you") or a sentence
 * that opens with an order to the receiver ("Start T5 now."). Only a line that says "No reply needed" and holds none
 * of those asks nothing; any doubt keeps the wake, since a missed wake leaves work waiting for the receiver's next own
 * turn while a needless one costs a single turn.
 */

const NO_REPLY = /\bno reply needed\b/gi;

/** Words that ask the receiver for something wherever they stand in the line. */
const ASK_WORDS = /\bask\s*:|\breply needed\b|\bdecision needed\b|\bplease\b|\b(?:can|could|would|will) you\b|\byou (?:should|must|need to|have to)\b|\bwaits? on (?:your|it|this|that)\b|\byour (?:approval|review|answer|reply|decision|go|ok)\b/i;

/**
 * A review's verdict, in capitals as reviewers write it: a result the receiver acts on (relays, merges, fixes), so the
 * line keeps its wake (T6499: a PASS sent unwoken waited 38 minutes for the receiver's own next turn).
 */
const VERDICT = /\b(?:PASS|FAIL|CHANGES)\b/;

/**
 * Verbs that, opening a sentence, order the receiver to act. A report's sentences open with a task id, a noun or a
 * past tense ("T5 merged."), so an order is told apart by its first word alone.
 */
const ORDER_VERBS = [
  'add', 'answer', 'approve', 'ask', 'audit', 're-audit', 'build', 'check', 'close', 'confirm', 'drop', 'find', 'finish',
  'fix', 'give', 'go', 'hold', 'keep', 'land', 'merge', 'move', 'open', 'pick', 'post', 'prove', 'push', 'queue', 'read',
  'rebase', 'relay', 'remove', 'reply', 'rerun', 're-run', 'restart', 'resume', 'retry', 'review', 'run', 'send', 'set',
  'ship', 'split', 'start', 'stop', 'take', 'tell', 'update', 'use', 'verify', 'wait', 'watch',
];

/** A sentence's start: the line's start, or after a sentence mark or a numbered item such as "(1)". */
const ORDER = new RegExp(`(?:^|[.;:!?]\\s+|\\(\\d+\\)\\s*)(?:${ORDER_VERBS.join('|')})\\b`, 'i');

export function asksNothing(text: string): boolean {
  if (text.match(NO_REPLY) === null) {
    return false;
  }
  const rest = text.replace(NO_REPLY, '').trim();
  return !ASK_WORDS.test(rest) && !VERDICT.test(rest) && !ORDER.test(rest);
}
