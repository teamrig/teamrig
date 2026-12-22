import type { ChatCapsConfig } from '../config/types.ts';
import { isNonNegativeInteger, isRecord, isStringArray } from '../core/guards.ts';
import type { ChatBody, ChatMark } from '../plugin-api/chat.ts';
import { isNoticeKind, NOTICE_KIND_SPECS, type NoticeKind } from './kind.ts';
import { digestBody, type BodyDeps, type BuiltNotice, type Segment } from './notice.ts';

/**
 * The outbox's rules (#2473 rule 7), with no I/O: what waits, what goes now and what the caps hold. An urgent notice
 * (a blocker, a page) goes on its own at once; every other folds into its sender's digest, sent at most once each
 * `digestMinutes`. Each message made counts against its sender's hourly cap and the tree's; a notice past either waits
 * in the outbox, counted as held, and goes once the hour has room. A digest holds at most `MAX_DIGEST_TEXT` characters,
 * so one counted message stays one app message; the notices past it wait for the sender's next window, counted as
 * held. Nothing is dropped.
 *
 * It stores no sender and no finished body: both are made from the notices' kinds when a message goes, so what the
 * file says cannot make a notice look like another sender's. An entry that names a sender anyway was not written here,
 * and `senderProblem` refuses it.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/**
 * How many tries one message gets while its connector answers retry-after: the first `MAX_RETRIES - 1` answers are
 * waited out, and the message is reported as failed when the last try is still asked to wait.
 */
export const MAX_RETRIES = 3;
/**
 * The longest digest text, in UTF-16 code units: one app message's worth (Telegram's limit is 4,096), so the caps,
 * which count messages, bound what the phone receives. A digest always folds its first notice, whatever its length.
 */
export const MAX_DIGEST_TEXT = 4000;

/** A notice in the outbox, and the chat connectors its kind goes to. */
export interface PendingNotice {
  readonly notice: BuiltNotice;
  readonly connectors: readonly string[];
}

/** One message for one connector: the notices it carries, when it was made, and when it may next be tried. */
export interface Delivery {
  readonly connector: string;
  /** The entries as the outbox held them, so one that names a sender still does when it is checked. */
  readonly notices: readonly PendingNotice[];
  /** When the message was made: a digest's first line shows it, on a later try too. */
  readonly at: number;
  readonly tries: number;
  readonly notBefore: number;
  /** True on the one plain-text resend of a message whose marks the app refused: it is never resent again. */
  readonly plain?: boolean;
}

export interface OutboxState {
  readonly v: 1;
  /** The next notice's number: `N<n>` counts up across the tree's outbox and never repeats. */
  readonly nextId: number;
  readonly pending: readonly PendingNotice[];
  readonly deliveries: readonly Delivery[];
  /** When each message of the last hour was made, by its sender. */
  readonly made: readonly { readonly at: number; readonly sender: string }[];
  /** When each sender's last digest went. */
  readonly lastDigest: Readonly<Record<string, number>>;
  /** How many notices each sender has waiting on a cap now: held, not lost. */
  readonly held: Readonly<Record<string, number>>;
}

export const EMPTY_OUTBOX: OutboxState = { v: 1, nextId: 1, pending: [], deliveries: [], made: [], lastDigest: {}, held: {} };

// Keyed by every mark kind, so a kind added to ChatMark and missed here fails to compile instead of making
// an outbox that holds it unreadable.
const MARK_KIND_SET: Readonly<Record<ChatMark['kind'], true>> = { bold: true, code: true, link: true, list: true };
const MARK_KINDS: readonly string[] = Object.keys(MARK_KIND_SET);

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function isKind(value: unknown): value is NoticeKind {
  return typeof value === 'string' && isNoticeKind(value);
}

function isNumberRecord(value: unknown): value is Readonly<Record<string, number>> {
  return isRecord(value) && Object.values(value).every((each) => typeof each === 'number');
}

function isSegment(value: unknown): value is Segment {
  if (!isRecord(value) || typeof value['text'] !== 'string') {
    return false;
  }
  const mark = value['mark'];
  return mark === undefined || (isRecord(mark) && typeof mark['kind'] === 'string' && MARK_KINDS.includes(mark['kind']) && isOptionalString(mark['target']));
}

function isBuiltNotice(value: unknown): value is BuiltNotice {
  return (
    isRecord(value) &&
    isNonNegativeInteger(value['id']) &&
    isKind(value['kind']) &&
    typeof value['team'] === 'string' &&
    isOptionalString(value['task']) &&
    typeof value['at'] === 'number' &&
    Array.isArray(value['line']) &&
    value['line'].every(isSegment)
  );
}

function isPendingNotice(value: unknown): value is PendingNotice {
  return isRecord(value) && isBuiltNotice(value['notice']) && isStringArray(value['connectors']);
}

function isDelivery(value: unknown): value is Delivery {
  return (
    isRecord(value) &&
    typeof value['connector'] === 'string' &&
    Array.isArray(value['notices']) &&
    value['notices'].every(isPendingNotice) &&
    typeof value['at'] === 'number' &&
    isNonNegativeInteger(value['tries']) &&
    typeof value['notBefore'] === 'number' &&
    (value['plain'] === undefined || typeof value['plain'] === 'boolean')
  );
}

function isMade(value: unknown): value is OutboxState['made'][number] {
  return isRecord(value) && typeof value['at'] === 'number' && typeof value['sender'] === 'string';
}

/**
 * True when `value` is a whole outbox, every item read: one item that is not a notice, a delivery or a made mark makes
 * the outbox unreadable here, rather than throwing in `planOutbox` on every flush after it.
 */
export function isOutboxState(value: unknown): value is OutboxState {
  return (
    isRecord(value) &&
    value['v'] === 1 &&
    isNonNegativeInteger(value['nextId']) &&
    Array.isArray(value['pending']) &&
    value['pending'].every(isPendingNotice) &&
    Array.isArray(value['deliveries']) &&
    value['deliveries'].every(isDelivery) &&
    Array.isArray(value['made']) &&
    value['made'].every(isMade) &&
    isNumberRecord(value['lastDigest']) &&
    isNumberRecord(value['held'])
  );
}

/** The key a notice's sender is counted by: its team, and the sender its kind says. */
export function senderOf(notice: Pick<BuiltNotice, 'team' | 'kind'>): string {
  return `${notice.team}/${NOTICE_KIND_SPECS[notice.kind].sender}`;
}

/** The keys an entry could name a sender under; the outbox writes none of them on an entry. */
const SENDER_KEYS: readonly string[] = ['sender', 'session', 'sessionId'];

/**
 * Why a message may not go for who it says it is from, or undefined when it may: an entry that names a sender, one of
 * another team, or notices of two senders in one message. teamrig writes none of these, so the file was changed by
 * something else.
 */
export function senderProblem(delivery: Delivery, team: string): string | undefined {
  const notices = delivery.notices.map((item) => item.notice);
  const records: readonly object[] = [delivery, ...delivery.notices, ...notices];
  if (records.some((record) => SENDER_KEYS.some((key) => Object.hasOwn(record, key)))) {
    return 'its outbox entry names a sender, which teamrig never writes there';
  }
  if (notices.some((notice) => notice.team !== team)) {
    return 'its outbox entry is of another team';
  }
  return new Set(notices.map(senderOf)).size > 1 ? 'its outbox entry mixes the notices of two senders' : undefined;
}

/** The body of a message, made from its notices as it goes: no marks on the plain-text resend. */
export function deliveryBody(delivery: Delivery, deps: BodyDeps): ChatBody {
  const body = digestBody(delivery.notices.map((item) => item.notice), delivery.at, deps);
  return delivery.plain === true ? { text: body.text, marks: [] } : body;
}

/** The deliveries of one message: one per connector, each carrying the notices addressed to it. */
function deliveriesOf(items: readonly PendingNotice[], now: number): Delivery[] {
  const connectors = [...new Set(items.flatMap((item) => item.connectors))];
  return connectors.map((connector) => ({ connector, notices: items.filter((item) => item.connectors.includes(connector)), at: now, tries: 0, notBefore: now }));
}

/** The first of `folded` whose digest at `now` stays within `MAX_DIGEST_TEXT`: at least one, so a sender always moves. */
function digestFit(folded: readonly PendingNotice[], now: number, deps: BodyDeps): readonly PendingNotice[] {
  let count = 1;
  while (count < folded.length && digestBody(folded.slice(0, count + 1).map((item) => item.notice), now, deps).text.length <= MAX_DIGEST_TEXT) {
    count += 1;
  }
  return folded.slice(0, count);
}

/**
 * The outbox at `now`: each sender's urgent notices made into messages one by one, its others folded into one digest
 * once its digest window has passed, while its own cap and the tree's have room; the rest left pending and counted.
 */
export function planOutbox(state: OutboxState, now: number, caps: ChatCapsConfig, deps: BodyDeps): OutboxState {
  const made = state.made.filter((each) => each.at > now - HOUR_MS).map((each) => ({ ...each }));
  const lastDigest: Record<string, number> = { ...state.lastDigest };
  const deliveries: Delivery[] = [...state.deliveries];
  const pending: PendingNotice[] = [];
  const held: Record<string, number> = {};
  const room = (sender: string): boolean => made.length < caps.treePerHour && made.filter((each) => each.sender === sender).length < caps.perSenderPerHour;
  const senders = [...new Set(state.pending.map((item) => senderOf(item.notice)))];
  for (const sender of senders) {
    const mine = state.pending.filter((item) => senderOf(item.notice) === sender);
    const later: PendingNotice[] = [];
    let heldHere = 0;
    for (const item of mine.filter((each) => NOTICE_KIND_SPECS[each.notice.kind].urgent)) {
      if (room(sender)) {
        deliveries.push(...deliveriesOf([item], now));
        made.push({ at: now, sender });
      } else {
        later.push(item);
        heldHere += 1;
      }
    }
    const folded = mine.filter((each) => !NOTICE_KIND_SPECS[each.notice.kind].urgent);
    const due = now - (lastDigest[sender] ?? Number.NEGATIVE_INFINITY) >= caps.digestMinutes * MINUTE_MS;
    if (folded.length > 0 && due && room(sender)) {
      const fits = digestFit(folded, now, deps);
      deliveries.push(...deliveriesOf(fits, now));
      made.push({ at: now, sender });
      lastDigest[sender] = now;
      const rest = folded.slice(fits.length);
      later.push(...rest);
      heldHere += rest.length;
    } else {
      later.push(...folded);
      heldHere += due ? folded.length : 0;
    }
    pending.push(...state.pending.filter((item) => later.includes(item)));
    if (heldHere > 0) {
      held[sender] = heldHere;
    }
  }
  const keptDigests = Object.fromEntries(Object.entries(lastDigest).filter(([, at]) => at > now - caps.digestMinutes * MINUTE_MS));
  return { ...state, pending, deliveries, made, lastDigest: keptDigests, held };
}

/** The deliveries due at `now`, and the outbox without them: they are taken out before they are sent. */
export function takeDue(state: OutboxState, now: number): { readonly due: readonly Delivery[]; readonly state: OutboxState } {
  const due = state.deliveries.filter((each) => each.notBefore <= now);
  return { due, state: { ...state, deliveries: state.deliveries.filter((each) => each.notBefore > now) } };
}

/** When the outbox next has something to do, or undefined when it is empty. */
export function nextWake(state: OutboxState, caps: ChatCapsConfig): number | undefined {
  const times = [
    ...state.deliveries.map((each) => each.notBefore),
    ...state.pending.map((item) => (state.lastDigest[senderOf(item.notice)] ?? item.notice.at) + (NOTICE_KIND_SPECS[item.notice.kind].urgent ? 0 : caps.digestMinutes * MINUTE_MS)),
    ...(Object.keys(state.held).length > 0 && state.made[0] !== undefined ? [state.made[0].at + HOUR_MS] : []),
  ];
  return times.length === 0 ? undefined : Math.min(...times);
}
