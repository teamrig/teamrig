import { isNonNegativeInteger, isRecord } from '../core/guards.ts';
import type { AwayAsk, AwayShare, HostLockInfo, HostShare, LockWaiter, TicketRequest, WaitingOn } from './host-lock.ts';
import { isLineRequest } from './process-request.ts';
import { WAIT_CAUSES, type WaitCause } from './wait-cause.ts';

/*
 * How the files of a host lock are named and read: the lock, its tickets, its shares and the shares set aside. What is
 * read was written by any teamrig version, or by a team's own deploy tool, so each parser says undefined for a text it
 * cannot take and never throws.
 */

/** Digits of a ticket's arrival time in its name: enough for any millisecond time, so names sort as times do. */
export const ARRIVAL_DIGITS = 15;

/** A ticket's name; a writer's temporary sibling (`<name>.<pid>.<n>.tmp`) does not match. */
export const TICKET_NAME = /^\d{15}-[^/\\]+\.(?:json|light)$/;

/** A share's name, its id's; a writer's temporary sibling does not match. */
export const SHARE_NAME = /^[^/\\]+\.json$/;

/** An ended marker's name, its step's id's, as a share's is. */
export const MARKER_NAME = SHARE_NAME;

/** What an ended marker's name adds to its step's id. */
export const MARKER_SUFFIX = '.json';

/** The id of the step an ended marker named `name` (one {@link MARKER_NAME} matches) is for. */
export function markerId(name: string): string {
  return name.slice(0, -MARKER_SUFFIX.length);
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** A record's `kit`: a version, or left out by a writer that does not name one. */
function isKit(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

/**
 * `value` without a `kit` that is not a version: a team's own deploy tool may write a field of that name for its own
 * use, and a field another writer adds is ignored, never a reason to read its lock as damaged and remove it.
 */
function withoutForeignKit(value: unknown): unknown {
  return isRecord(value) && !isKit(value['kit']) ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'kit')) : value;
}

/**
 * The name a lock's, a share's and a ticket's id is stored under: `id` (T1544, T1561). It was `token`, and the secret
 * redactor reads a long quoted literal given to `token` as a secret, so a session that showed the lock filed a rotation
 * task. The name changed only once a team's own deploy tool read `id` too, since a reader that misses its id takes the
 * lock for damaged and removes it, and two steps would run at once.
 */
const STORED_ID = 'id';

/**
 * `value` with its id under `id` alone, whichever name its writer stored it under: `token` from an older teamrig or deploy
 * tool still holding a lock; `id` wins in a file holding both. No `token` stays, so a record read and written back (a
 * renewed ticket) stores its id once.
 */
function withId(value: unknown): unknown {
  if (!isRecord(value) || !('token' in value)) {
    return value;
  }
  const { token, ...rest } = value;
  return typeof rest['id'] === 'string' || typeof token !== 'string' ? rest : { id: token, ...rest };
}

/** `record` as its file holds it: its id under {@link STORED_ID}. */
export function stored<T extends { readonly id: string }>(record: T): string {
  const { id, ...rest } = record;
  return JSON.stringify({ [STORED_ID]: id, ...rest });
}

function isHostLockInfo(value: unknown): value is HostLockInfo {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['pid'] === 'number' &&
    typeof value['session'] === 'string' &&
    typeof value['purpose'] === 'string' &&
    isKit(value['kit']) &&
    isTime(value['acquiredAt']) &&
    isTime(value['expiresAt']) &&
    (value['awayMs'] === undefined || isNonNegativeInteger(value['awayMs'])) &&
    (value['asked'] === undefined || isAwayAsk(value['asked']))
  );
}

function isAwayAsk(value: unknown): value is AwayAsk {
  return isRecord(value) && isNonNegativeInteger(value['reserveMb']) && (value['request'] === undefined || isTicketRequest(value['request']));
}

function isLockWaiter(value: unknown): value is LockWaiter {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['pid'] === 'number' &&
    typeof value['session'] === 'string' &&
    typeof value['purpose'] === 'string' &&
    isKit(value['kit']) &&
    isTime(value['arrivedAt']) &&
    isTime(value['expiresAt']) &&
    (value['stopsOnWithdraw'] === undefined || typeof value['stopsOnWithdraw'] === 'boolean') &&
    (value['request'] === undefined || isTicketRequest(value['request'])) &&
    (value['waitingOn'] === undefined || isWaitingOn(value['waitingOn'])) &&
    (value['back'] === undefined || typeof value['back'] === 'boolean') &&
    (value['light'] === undefined || typeof value['light'] === 'boolean')
  );
}

function isTicketRequest(value: unknown): value is TicketRequest {
  return (
    isLineRequest(value) &&
    isRecord(value) &&
    isNonNegativeInteger(value['needMb']) &&
    typeof value['heavy'] === 'boolean' &&
    typeof value['exclusive'] === 'boolean' &&
    (value['maxRunMinutes'] === undefined || isNonNegativeInteger(value['maxRunMinutes'])) &&
    (value['run'] === undefined || typeof value['run'] === 'string')
  );
}

function isWaitCause(value: unknown): value is WaitCause {
  return WAIT_CAUSES.some((cause) => cause === value);
}

function isWaitingOn(value: unknown): value is WaitingOn {
  return isRecord(value) && isWaitCause(value['reason']) && typeof value['text'] === 'string' && isTime(value['since']);
}

/**
 * `value` without its field `key` when `is` cannot read it (a cause or a kind a later kit added): a ticket or a share
 * read as damaged is removed, and its step would lose its place, or its held MB, for a field it does not hold the host by.
 */
function withoutUnreadable(value: unknown, key: string, is: (field: unknown) => boolean): unknown {
  return isRecord(value) && value[key] !== undefined && !is(value[key]) ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) : value;
}

/** A ticket's or a share's fields that {@link withoutUnreadable} drops: what a reader of the line or admission reads, never what holds the host. */
function tidyTicket(value: unknown): unknown {
  return withoutUnreadable(withoutUnreadable(value, 'waitingOn', isWaitingOn), 'request', isTicketRequest);
}

/**
 * A lock's or a share's away fields that {@link withoutUnreadable} drops: the away times only move its step's time
 * limit (T4218), and a lock whose `asked` is dropped keeps the whole host when set aside, as a lock of an older kit does.
 */
function tidyAway(value: unknown): unknown {
  return withoutUnreadable(withoutUnreadable(withoutUnreadable(value, 'awayMs', isNonNegativeInteger), 'awayAt', isTime), 'asked', isAwayAsk);
}

function isAwayShare(value: unknown): value is AwayShare {
  return isHostShare(value) && isRecord(value) && (value['awayAt'] === undefined || isTime(value['awayAt'])) && (value['whole'] === undefined || typeof value['whole'] === 'boolean');
}

function isHostShare(value: unknown): value is HostShare {
  return (
    isHostLockInfo(value) &&
    isRecord(value) &&
    typeof value['reserveMb'] === 'number' &&
    Number.isSafeInteger(value['reserveMb']) &&
    value['reserveMb'] >= 0 &&
    (value['heavy'] === undefined || typeof value['heavy'] === 'boolean') &&
    (value['request'] === undefined || isTicketRequest(value['request']))
  );
}

/** The record `text` holds when `is` takes it, once read and passed through `tidy` (by default, as it is). */
function parseAs<T>(text: string, is: (value: unknown) => value is T, tidy: (value: unknown) => unknown = (value) => value): T | undefined {
  try {
    const value = tidy(withId(withoutForeignKit(JSON.parse(text))));
    return is(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The lock `text` holds; undefined for a damaged one. */
export function parseLock(text: string): HostLockInfo | undefined {
  return parseAs(text, isHostLockInfo, tidyAway);
}

/** The ticket `text` holds; undefined for a damaged one. */
export function parseWaiter(text: string): LockWaiter | undefined {
  return parseAs(text, isLockWaiter, tidyTicket);
}

/** The share `text` holds; undefined for a damaged one. */
export function parseShare(text: string): HostShare | undefined {
  return parseAs(text, isHostShare, (value) => tidyAway(tidyTicket(value)));
}

/** The share set aside `text` holds; undefined for a damaged one. */
export function parseAway(text: string): AwayShare | undefined {
  return parseAs(text, isAwayShare, (value) => tidyAway(tidyTicket(value)));
}

/** Orders locks and shares oldest first. */
export function byAcquiredAt(a: HostLockInfo, b: HostLockInfo): number {
  return Date.parse(a.acquiredAt) - Date.parse(b.acquiredAt);
}

/** Whether `share` is a heavy step's share; an older kit's shares are all small. */
export function isHeavyShare(share: HostShare): boolean {
  return share.heavy === true;
}
