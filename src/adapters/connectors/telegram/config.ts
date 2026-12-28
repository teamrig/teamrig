import type { ConfigReport, JsonRecord } from '../../../plugin-api/index.ts';

/** The Telegram connector's section of the team config (`connectors.telegram`): the one private chat notices go to. */
export interface TelegramConfig {
  /** The private chat's id; undefined only when the section has a problem, and then no notice is sent. */
  readonly chat: number | undefined;
}

/** The section's keys, each beside the line the declaration says of it. */
export const CONFIG_KEYS = {
  chat: "the id of the user's private chat with the bot, a whole number above 0: the one chat notices go to",
} as const;

const HOW_TO_FIND = "it must be the id of your private chat with the bot, a whole number above 0, which is your own Telegram id; docs/guides/telegram.md says how to find it";

const DIGITS = /^[1-9]\d*$/;

/**
 * A private chat's id, from a number or its digits as text. A group's or a channel's id is below 0 in practice; the Bot
 * API page does not state the sign. It does state that an id has at most 52 significant bits, so a number holds each.
 */
function chatId(value: unknown): number | undefined {
  const id = typeof value === 'string' && DIGITS.test(value) ? Number(value) : value;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** Reads the section. The problem never quotes the value: a token pasted here by mistake must reach no output. */
export function parseConfig(section: JsonRecord, report: ConfigReport): TelegramConfig {
  const chat = chatId(section['chat']);
  if (chat === undefined) {
    report('chat', section['chat'] === undefined ? `is missing: ${HOW_TO_FIND}` : `names no private chat: ${HOW_TO_FIND}`);
  }
  return { chat };
}
