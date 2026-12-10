import type { ChatCapsConfig } from '../config/types.ts';
import type { ChatBody } from '../plugin-api/chat.ts';
import { NOTICE_KIND_SPECS } from './kind.ts';
import { digestBody, singleBody, type BuildDeps, type BuiltNotice } from './notice.ts';

/**
 * The outbox's rules (#2473 rule 7), with no I/O: what waits, what goes now and what the caps hold. An urgent notice
 * (a blocker, a page) goes on its own at once; every other folds into its sender's digest, sent at most once each
 * `digestMinutes`. Each message made counts against its sender's hourly cap and the tree's; a notice past either waits
 * in the outbox, counted as held, and goes once the hour has room. A digest holds at most `MAX_DIGEST_TEXT` characters,
 * so one counted message stays one app message; the notices past it wait for the sender's next window, counted as
 * held. Nothing is dropped.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** How many times a connector's retry-after is waited out for one message before it is reported as failed. */
export const MAX_RETRIES = 3;
/**
 * The longest digest text, in UTF-16 code units: one app message's worth (Telegram's limit is 4,096), so the caps,
 * which count messages, bound what the phone receives. A digest always folds its first notice, whatever its length.
 */
export const MAX_DIGEST_TEXT = 4000;

/** A notice in the outbox, the id of the session that sent it, and the chat connectors its kind goes to. */
export interface PendingNotice {
  readonly notice: BuiltNotice;
  readonly sessionId: string;
  readonly connectors: readonly string[];
}

/** What the notice table keeps of a notice a message carries: ids only. */
export interface NoticeRef {
  readonly id: number;
  readonly kind: BuiltNotice['kind'];
  readonly team: string;
  readonly sessionId: string;
  readonly task?: string;
}

/** One message for one connector: its body, the notices it carries, and when it may next be tried. */
export interface Delivery {
  readonly connector: string;
  readonly sender: string;
  readonly body: ChatBody;
  readonly notices: readonly NoticeRef[];
  readonly tries: number;
  readonly notBefore: number;
  /** True on the one plain-text resend of a body whose marks the app refused: it is never resent again. */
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

/** The key a notice's sender is counted by: its team and session. */
export function senderOf(notice: Pick<BuiltNotice, 'team' | 'session'>): string {
  return `${notice.team}/${notice.session}`;
}

/** The deliveries of one message: one per connector, each carrying the notices addressed to it. */
function deliveriesOf(items: readonly PendingNotice[], sender: string, now: number, deps: Pick<BuildDeps, 'zone' | 'aliases'>): Delivery[] {
  const connectors = [...new Set(items.flatMap((item) => item.connectors))];
  return connectors.flatMap((connector) => {
    const addressed = items.filter((item) => item.connectors.includes(connector));
    const mine = addressed.map((item) => item.notice);
    const [only] = mine;
    if (only === undefined) {
      return [];
    }
    const refs = addressed.map(({ notice, sessionId }) => ({ id: notice.id, kind: notice.kind, team: notice.team, sessionId, ...(notice.task === undefined ? {} : { task: notice.task }) }));
    return [{ connector, sender, body: mine.length === 1 ? singleBody(only, deps) : digestBody(mine, now, deps), notices: refs, tries: 0, notBefore: now }];
  });
}

/** The first of `folded` whose digest at `now` stays within `MAX_DIGEST_TEXT`: at least one, so a sender always moves. */
function digestFit(folded: readonly PendingNotice[], now: number, deps: Pick<BuildDeps, 'zone' | 'aliases'>): readonly PendingNotice[] {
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
export function planOutbox(state: OutboxState, now: number, caps: ChatCapsConfig, deps: Pick<BuildDeps, 'zone' | 'aliases'>): OutboxState {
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
        deliveries.push(...deliveriesOf([item], sender, now, deps));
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
      deliveries.push(...deliveriesOf(fits, sender, now, deps));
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
