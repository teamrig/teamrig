/**
 * The kinds of chat notice (#2473 slice 1, #643's outbound events): what a team tells the user on the phone. Each kind
 * is a row of data, not a branch in code: who sends it, whether it is urgent, the word its line starts with, and the
 * structured fields it may carry. A notice of a kind carries those fields alone (C3); free text only in a kind that needs it.
 */
export const NOTICE_KINDS = ['decision', 'ask', 'blocker', 'page', 'meeting', 'answer'];
export function isNoticeKind(value) {
    return NOTICE_KINDS.some((kind) => kind === value);
}
/** The session name the host's alert jobs send as. */
export const ALERTS_SENDER = 'alerts';
/** Each kind's row. `status` is a register status or an incident's state; `hours` how long a failure has lasted. */
export const NOTICE_KIND_SPECS = {
    decision: {
        kind: 'decision',
        sender: 'lead',
        urgent: false,
        title: 'Decision needed',
        fields: [{ name: 'question', type: 'text' }, { name: 'default', type: 'text', label: 'default' }, { name: 'due', type: 'id', label: 'due' }, { name: 'ref', type: 'link', label: 'see' }],
    },
    ask: {
        kind: 'ask',
        sender: 'alerts',
        urgent: false,
        title: 'Needs you',
        fields: [{ name: 'tab', type: 'id' }, { name: 'ask', type: 'id', label: 'for' }],
    },
    blocker: {
        kind: 'blocker',
        sender: 'lead',
        urgent: true,
        title: 'Blocker',
        fields: [{ name: 'title', type: 'text' }, { name: 'status', type: 'id', label: 'status' }, { name: 'hours', type: 'count', label: 'hours' }, { name: 'ref', type: 'link', label: 'see' }],
    },
    page: {
        kind: 'page',
        sender: 'alerts',
        urgent: true,
        title: 'Outside failure',
        fields: [{ name: 'source', type: 'id' }, { name: 'failure', type: 'id', label: 'failing' }, { name: 'hours', type: 'count', label: 'hours' }],
    },
    meeting: {
        kind: 'meeting',
        sender: 'alerts',
        urgent: false,
        title: 'Meeting',
        fields: [{ name: 'stage', type: 'id' }, { name: 'slot', type: 'id', label: 'at' }, { name: 'cards', type: 'count', label: 'cards' }],
    },
    answer: {
        kind: 'answer',
        sender: 'lead',
        urgent: false,
        title: 'Answer',
        fields: [{ name: 'text', type: 'text' }, { name: 'ref', type: 'link', label: 'see' }],
    },
};
