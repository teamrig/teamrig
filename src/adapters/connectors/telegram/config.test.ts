import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../../../plugin-api/index.ts';
import { CONFIG_KEYS, parseConfig, type TelegramConfig } from './config.ts';

interface Read {
  readonly config: TelegramConfig;
  readonly problems: readonly string[];
}

/** The section as the connector reads it, beside every problem it reported, each as `<key> <problem>`. */
function read(section: JsonRecord): Read {
  const problems: string[] = [];
  const config = parseConfig(section, (key, problem) => problems.push(`${key} ${problem}`));
  return { config, problems };
}

const HOW = 'it must be the id of your private chat with the bot, a whole number above 0, which is your own Telegram id; docs/guides/telegram.md says how to find it';

describe("the Telegram connector's config section (T5809)", () => {
  it('reads the chat from a number or from its digits as text, up to the widest id the app gives', () => {
    const widest = 2 ** 52 - 1;
    for (const [written, chat] of [[42, 42], ['42', 42], [widest, widest], [String(widest), widest]] as const) {
      assert.deepEqual(read({ chat: written }), { config: { chat }, problems: [] }, JSON.stringify(written));
    }
  });

  it('declares the one key it reads', () => {
    assert.deepEqual(Object.keys(CONFIG_KEYS), ['chat']);
    assert.deepEqual(Object.keys(read({ chat: 42 }).config), Object.keys(CONFIG_KEYS));
  });

  it('says how to find the id when the section names no chat', () => {
    assert.deepEqual(read({}), { config: { chat: undefined }, problems: [`chat is missing: ${HOW}`] });
  });

  it('takes no group, channel, user name or other value, and never quotes what was written', () => {
    for (const chat of [-100123, '-100123', 0, '0', '042', 4.5, 2 ** 53, '99999999999999999999', '@someone', '', ' 42', '42:the-token', null, true, [42], { id: 42 }]) {
      assert.deepEqual(read({ chat }), { config: { chat: undefined }, problems: [`chat names no private chat: ${HOW}`] }, JSON.stringify(chat));
    }
  });
});
