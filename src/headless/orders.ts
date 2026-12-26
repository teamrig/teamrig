import { isNonNegativeInteger, isRecord, isStringArray, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import type { DriverDelivery } from '../ports/host/driver.ts';
import type { AskReply, MessageOutcome } from './held-session.ts';
import { answerOf, messageOf, type MessageFact } from './records.ts';
import { notOwned, type HeadlessRunner, type StartOutcome } from './runner.ts';
import { ownedOf, type OwnedSession } from './session-list.ts';

/** What a teamrig process may ask of the team's headless runner (T7985), as the JSON that crosses the wire. */
export type HeadlessOrder =
  | { readonly order: 'start'; readonly session: OwnedSession }
  | { readonly order: 'stop'; readonly id: string }
  | { readonly order: 'message'; readonly id: string; readonly message: MessageFact }
  | { readonly order: 'answer'; readonly id: string; readonly reply: AskReply }
  | { readonly order: 'interrupt'; readonly id: string }
  | { readonly order: 'sessions' };

/** What the runner answers an order it read. */
export type OrderAnswer =
  | StartOutcome
  | MessageOutcome
  | DriverDelivery
  | { readonly kind: 'stopped' }
  | { readonly kind: 'sessions'; readonly sessions: readonly string[] };

/** The part of the runner that orders reach. */
export type OrderedRunner = Pick<HeadlessRunner, 'start' | 'stop' | 'message' | 'answer' | 'interrupt' | 'sessions'>;

/** The most an order's body may hold; the caller checks it before it sends, so a longer message is refused unsent. */
export const ORDER_BODY_LIMIT = 1024 * 1024;

/** The JSON the bytes of an order or an answer hold; undefined for anything else, text that is no UTF-8 included. */
export function wireJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

function replyOf(record: JsonRecord | undefined): AskReply | undefined {
  if (record === undefined) {
    return undefined;
  }
  const ask = stringField(record, 'ask');
  const answer = answerOf(record['answer']);
  const by = stringField(record, 'by');
  const where = stringField(record, 'where');
  return ask === undefined || answer === undefined || by === undefined || where === undefined ? undefined : { ask, answer, by, where };
}

function startOrderOf(value: JsonRecord): HeadlessOrder | undefined {
  const session = ownedOf(value['session']);
  return session === undefined ? undefined : { order: 'start', session };
}

function messageOrderOf(value: JsonRecord, id: string): HeadlessOrder | undefined {
  const record = recordField(value, 'message');
  const message = record?.['kind'] === 'message' ? messageOf(record) : undefined;
  return message === undefined ? undefined : { order: 'message', id, message };
}

function answerOrderOf(value: JsonRecord, id: string): HeadlessOrder | undefined {
  const reply = replyOf(recordField(value, 'reply'));
  return reply === undefined ? undefined : { order: 'answer', id, reply };
}

/** The order `value` holds; undefined when it is none this code knows or any part of it cannot be read. */
export function orderOf(value: unknown): HeadlessOrder | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const order = value['order'];
  if (order === 'sessions') {
    return { order };
  }
  if (order === 'start') {
    return startOrderOf(value);
  }
  const id = stringField(value, 'id');
  if (id === undefined) {
    return undefined;
  }
  switch (order) {
    case 'stop':
    case 'interrupt':
      return { order, id };
    case 'message':
      return messageOrderOf(value, id);
    case 'answer':
      return answerOrderOf(value, id);
    default:
      return undefined;
  }
}

/** Hands `order` to `runner`, and tells what came of it. */
export async function runOrder(runner: OrderedRunner, order: HeadlessOrder): Promise<OrderAnswer> {
  switch (order.order) {
    case 'start':
      return runner.start(order.session);
    case 'stop':
      return (await runner.stop(order.id)) ? { kind: 'stopped' } : notOwned(order.id);
    case 'message':
      return runner.message(order.id, order.message);
    case 'answer':
      return runner.answer(order.id, order.reply);
    case 'interrupt':
      return runner.interrupt(order.id);
    case 'sessions':
      return { kind: 'sessions', sessions: runner.sessions };
  }
}

/** The answer `value` holds, as the caller reads it; undefined for one this code does not know. */
export function orderAnswerOf(value: unknown): OrderAnswer | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { kind, seq, sessions } = value;
  const reason = stringField(value, 'reason');
  switch (kind) {
    case 'started':
    case 'stopped':
    case 'delivered':
      return { kind };
    case 'taken':
      return isNonNegativeInteger(seq) ? { kind, seq } : undefined;
    case 'refused':
    case 'unknown':
      return reason === undefined ? undefined : { kind, reason };
    case 'sessions':
      return isStringArray(sessions) ? { kind, sessions } : undefined;
    default:
      return undefined;
  }
}
