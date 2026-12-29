import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatPort } from '../plugin-api/chat.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { heldChat } from './held-chat.ts';
import { outsideText } from './outside-text.ts';

const WORDS = 'words an outsider wrote';
const HELD = outsideText(WORDS);

/** A sound chat whose poll answers `page`, whatever it is: a connector built without the types. */
function polling(page: unknown): ChatPort {
  return heldChat('Loose', Object.assign(new FakeChat(), { poll: () => Promise.resolve(page) }));
}

describe('heldChat', () => {
  it('rejects a poll that gives a bare reply, naming what it is and no word of it', async () => {
    await assert.rejects(polling({ replies: [{ text: HELD }, { text: WORDS }], cursor: '2' }).poll(undefined), {
      message: "the Loose connector gave a reply's text it did not hold: it must pass each text it reads through outsideText",
    });
  });

  it('gives the very page of a poll that held its replies, or that has none', async () => {
    for (const page of [{ replies: [{ text: HELD }], cursor: '1' }, { replies: [], cursor: '0' }]) {
      assert.equal(await polling(page).poll(undefined), page);
    }
  });

  it('passes the start and each send on to the connector', async () => {
    const chat = new FakeChat();
    const checked = heldChat('Loose', chat);
    assert.deepEqual(await checked.start(), { kind: 'ready' });
    assert.deepEqual(await checked.send({ text: 'a notice', marks: [] }), { kind: 'sent', messageIds: ['1'] });
    assert.equal(chat.starts, 1);
    assert.deepEqual(chat.texts(), ['a notice']);
  });
});
