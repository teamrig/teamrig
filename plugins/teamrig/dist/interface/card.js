import { verdictIsCurrent } from "../register/security-verdict.js";
/**
 * The card of task `id` with the task's security `verdict`, each text scanned under the field `card.<part>`, an option
 * as `card.options`, the verdict's text as `card.securityVerdict`.
 */
export function servedCard(served, id, card, verdict) {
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
        securityVerdict: verdict === null
            ? null
            : { verdict: served.plain(id, 'card.securityVerdict', verdict.text), by: verdict.by, at: verdict.at, current: verdictIsCurrent(verdict, card) },
    };
}
