import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_CARD, TEST_OWNER_CARD } from '../testing/card.ts';
import { TEST_POSTS, testPosts } from '../testing/owner-posts.ts';
import { parseSecurityVerdictPin, readPartsText, verdictIsCurrent, verdictReadOf, type SecurityVerdictPin } from './security-verdict.ts';

const PIN: SecurityVerdictPin = { text: 'Pass: read-only grant, no secret', read: verdictReadOf(TEST_CARD) };

describe('verdictReadOf and verdictIsCurrent: a verdict binds to the card parts it read (T2761)', () => {
  it('reads the question, options and recommendation, and none of the parts that say when or why the owner is asked', () => {
    assert.deepEqual(verdictReadOf(TEST_OWNER_CARD), { question: TEST_CARD.question, options: TEST_CARD.options, recommend: TEST_CARD.recommend });
  });

  it('holds while the card asks the same, its default, gate or why-ask changed or not', () => {
    assert.equal(verdictIsCurrent(PIN, TEST_CARD), true);
    assert.equal(verdictIsCurrent(PIN, { ...TEST_OWNER_CARD, byDefault: 'Nothing ships on the due date', whyAsk: 'only the owner sees the bill' }), true);
  });

  it('goes stale on a changed question, recommendation, option, option order or option count', () => {
    const [first = '', second = ''] = TEST_CARD.options;
    const edits = [
      { ...TEST_CARD, question: `${TEST_CARD.question} now` },
      { ...TEST_CARD, recommend: 'Pro, the richer launch' },
      { ...TEST_CARD, options: [first, `${second} with a discount`] },
      { ...TEST_CARD, options: [second, first] },
      { ...TEST_CARD, options: [first, second, 'Both at once'] },
    ];
    for (const card of edits) {
      assert.equal(verdictIsCurrent(PIN, card), false, JSON.stringify(card));
    }
  });
});

describe('a verdict on a card that asks for posts binds to them (T8018)', () => {
  const asking = { ...TEST_CARD, posts: TEST_POSTS };
  const pin: SecurityVerdictPin = { text: 'Pass: one reply', read: verdictReadOf(asking) };

  it('holds while the posts are the same, and goes stale once one is edited, added, dropped or holds longer', () => {
    assert.equal(verdictIsCurrent(pin, { ...TEST_CARD, posts: testPosts() }), true);
    assert.equal(verdictIsCurrent(pin, { ...TEST_CARD, posts: testPosts({ sha256: 'b'.repeat(64) }) }), false, 'another text');
    assert.equal(verdictIsCurrent(pin, { ...TEST_CARD, posts: { ...TEST_POSTS, hours: 23 } }), false, 'another end');
    assert.equal(verdictIsCurrent(pin, TEST_CARD), false, 'dropped');
    assert.equal(verdictIsCurrent(PIN, asking), false, 'added after the verdict');
  });

  it('reads the pin back with them, and refuses one whose posts are not exact ones', () => {
    assert.deepEqual(parseSecurityVerdictPin(JSON.parse(JSON.stringify(pin))), pin);
    assert.equal(parseSecurityVerdictPin({ ...pin, read: { ...pin.read, posts: 'all' } }), 'bad security verdict: posts needs rows as a list and hours as a number');
  });

  it('names the posts in a refusal only where there are some', () => {
    assert.equal(readPartsText(TEST_CARD, PIN.read), 'question, options or recommendation');
    assert.equal(readPartsText(TEST_CARD, pin.read), 'question, options, recommendation or posts');
  });
});

describe('parseSecurityVerdictPin: the verdict an update line gives (T2761)', () => {
  it('reads a well-formed pin', () => {
    assert.deepEqual(parseSecurityVerdictPin(JSON.parse(JSON.stringify(PIN))), PIN);
  });

  it('refuses a pin with no text, a blank one, no read parts or a read part of the wrong type', () => {
    const bads: unknown[] = [
      'pass',
      { read: PIN.read },
      { text: ' ', read: PIN.read },
      { text: 'pass' },
      { text: 'pass', read: { ...PIN.read, question: 7 } },
      { text: 'pass', read: { ...PIN.read, options: 'one' } },
      { text: 'pass', read: { ...PIN.read, options: ['one', 2] } },
      { text: 'pass', read: { question: 'q', options: [] } },
    ];
    for (const bad of bads) {
      const parsed = parseSecurityVerdictPin(bad);
      assert.equal(typeof parsed, 'string', JSON.stringify(bad));
      assert.match(String(parsed), /^bad security verdict /);
    }
  });
});
