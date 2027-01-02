import type { DecisionCard } from '../register/card.ts';
import { verdictIsCurrent, type SecurityVerdict } from '../register/security-verdict.ts';
import type { ServedText } from './text.ts';

/**
 * The security reviewer's verdict on a card (T2761): its text, who gave it and when, and whether the card still asks
 * what it was given on. A reader that offers an answer offers none while `current` is false, as core prints such a
 * verdict STALE (register/card.ts securityLine).
 */
export interface ServedSecurityVerdict {
  readonly verdict: string;
  readonly by: string;
  readonly at: string;
  /** False once the card asks another question, options, recommendation or posts than the verdict read. */
  readonly current: boolean;
}

/**
 * What a task's wait on a decision or an approval asks, as data: each part of the register's card, written out field
 * by field so a part the register adds is not served by accident. A part the card leaves out is null, so every
 * served card has the same keys.
 */
export interface ServedCard {
  readonly question: string;
  /** Each choice with its numbers; empty on an approval, asked yes or no. */
  readonly options: readonly string[];
  readonly recommend: string;
  /** What happens when no answer comes by the task's due date. */
  readonly byDefault: string;
  /** Why the owner is asked at all, on a task the owner ordered. */
  readonly whyAsk: string | null;
  /** The owner gate or business decision that makes the question the owner's. */
  readonly gate: string | null;
  /** The hand step file the owner runs, by its path. */
  readonly run: string | null;
  /** What a card about a test, measure or proof asks the owner for. */
  readonly affects: string | null;
  /** The full commit sha an approval of the owner covers, so the owner approves one head, not a branch (T5900). */
  readonly commit: string | null;
  /** True when the question reaches the owner only with the security reviewer's verdict on it. */
  readonly security: boolean;
  /** The task's security verdict (interface 1.18, T6300); null while none was given. */
  readonly securityVerdict: ServedSecurityVerdict | null;
}

/**
 * The card of task `id` with the task's security `verdict`, each text scanned under the field `card.<part>`, an option
 * as `card.options`, the verdict's text as `card.securityVerdict`.
 */
export function servedCard(served: ServedText, id: string, card: DecisionCard, verdict: SecurityVerdict | null): ServedCard {
  return {
    question: served.plain(id, 'card.question', card.question),
    options: card.options.map((option) => served.plain(id, 'card.options', option)),
    recommend: served.plain(id, 'card.recommend', card.recommend),
    byDefault: served.plain(id, 'card.byDefault', card.byDefault),
    whyAsk: served.plainOrNull(id, 'card.whyAsk', card.whyAsk ?? null),
    gate: served.plainOrNull(id, 'card.gate', card.gate ?? null),
    run: served.plainOrNull(id, 'card.run', card.run ?? null),
    affects: served.plainOrNull(id, 'card.affects', card.affects ?? null),
    commit: card.commit ?? null,
    security: card.security === true,
    securityVerdict:
      verdict === null
        ? null
        : { verdict: served.plain(id, 'card.securityVerdict', verdict.text), by: verdict.by, at: verdict.at, current: verdictIsCurrent(verdict, card) },
  };
}
