/**
 * The kinds of chat notice (#2473 slice 1, #643's outbound events): what a team tells the user on the phone. Each kind
 * is a row of data, not a branch in code: who sends it, whether it is urgent, the word its line starts with, and the
 * structured fields it may carry. A notice of a kind carries those fields alone (C3); free text only in a kind that needs it.
 */
export const NOTICE_KINDS = ['decision', 'ask', 'blocker', 'page', 'meeting', 'answer'] as const;

export type NoticeKind = (typeof NOTICE_KINDS)[number];

export function isNoticeKind(value: string): value is NoticeKind {
  return NOTICE_KINDS.some((kind) => kind === value);
}

/**
 * Who sends a kind (D1): the team's lead, or the host's alert jobs. The kind alone decides it, so an outbox entry needs
 * to name no sender, and one that does was not written by teamrig.
 */
export type NoticeSender = 'lead' | 'alerts';

/** The session name the host's alert jobs send as. */
export const ALERTS_SENDER = 'alerts';

/**
 * How a field's value is read. `id`: a short word of letters, digits, dots and dashes (`T<n>`, `merge`, `login-expired`);
 * `count`: a whole number from 0; `text`: free text, redacted before it is sent and checked again after; `link`: an
 * https URL, sent as a link with no user info, query value or fragment, and left out when it still fails the check.
 */
export type NoticeFieldType = 'id' | 'count' | 'text' | 'link';

export interface NoticeField {
  readonly name: string;
  readonly type: NoticeFieldType;
  /** The word the field's value follows on the notice's line; undefined for the one that leads it. */
  readonly label?: string;
}

export interface NoticeKindSpec {
  readonly kind: NoticeKind;
  readonly sender: NoticeSender;
  /** An urgent notice goes out on its own at once; any other folds into its sender's digest. */
  readonly urgent: boolean;
  /** The word the notice's line starts with. */
  readonly title: string;
  /** Every field a notice of the kind may carry, in the order its line shows them. */
  readonly fields: readonly NoticeField[];
}

/** Each kind's row. `status` is a register status or an incident's state; `hours` how long a failure has lasted. */
export const NOTICE_KIND_SPECS: Readonly<Record<NoticeKind, NoticeKindSpec>> = {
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
