import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bodyVoiceRefusal, insideWordIn, insideWordsOf, roleNote, voiceRefusal } from './voice.ts';

const SESSIONS = [
  { id: 'acme', name: undefined },
  { id: 'tr-dev', name: 'acme-tr-dev' },
  { id: 'api', name: 'api_2' },
];

describe('the voice of a public post (T6877)', () => {
  it('takes every session id and name, less a repository word and a word of letters alone', () => {
    assert.deepEqual([...insideWordsOf(SESSIONS, ['acme/web'])].sort(), ['acme-tr-dev', 'api_2', 'tr-dev']);
  });

  it('finds a session word only as a whole word, any case', () => {
    const words = insideWordsOf(SESSIONS, ['acme/web']);
    assert.equal(insideWordIn('Handed to TR-DEV for the fix.', words), 'TR-DEV');
    assert.equal(insideWordIn('The str-devices module and the API are fine.', words), undefined);
  });

  it('finds an inside phrase across a line break, and none in a post written as the maintainers', () => {
    const words = insideWordsOf([], []);
    assert.equal(insideWordIn('It goes to the\nlead for approval.', words), 'the\nlead');
    assert.equal(insideWordIn('Follow-ups we track on our side.', words), 'our side');
    assert.equal(insideWordIn('We will review it this week; the leading cause is fixed in #12.', words), undefined);
  });

  it('refuses naming the flag and the word, and passes a clean post', () => {
    const words = insideWordsOf(SESSIONS, []);
    assert.match(voiceRefusal('--body-file', 'Ask tr-dev.', words) ?? '', /^--body-file names "tr-dev", which only means something inside the team: speak as the maintainers/u);
    assert.equal(voiceRefusal('--body-file', 'We merged the fix; it ships in the next release.', words), undefined);
  });
});

describe('the voice of an issue or pull request body (T7902)', () => {
  const words = insideWordsOf(SESSIONS, []);

  for (const phrase of ['the lead', 'lead session', 'security reviewer', 'security session', 'delivery owner', 'performance owner']) {
    it(`takes a body that names "${phrase}" with a note to its writer, and refuses a comment that does`, () => {
      const text = `A task may wait on ${phrase}.`;
      assert.equal(bodyVoiceRefusal('--body-file', text, words), undefined);
      assert.ok(roleNote('--body-file', text)?.startsWith(`--body-file names "${phrase}": keep it only where it describes the product`));
      assert.ok(voiceRefusal('--body-file', text, words)?.startsWith(`--body-file names "${phrase}", which only means something inside the team`));
    });
  }

  it('refuses a session word and "our side" in the words a comment is refused in, a role phrase beside them or not', () => {
    for (const text of ['Ask tr-dev.', 'We track it on our side.']) {
      const refused = voiceRefusal('--body-file', text, words);
      assert.notEqual(refused, undefined);
      assert.equal(bodyVoiceRefusal('--body-file', text, words), refused);
      assert.equal(bodyVoiceRefusal('--body-file', `The lead approves. ${text}`, words), refused);
    }
  });

  it('has no note for a body that names no role', () => {
    assert.equal(roleNote('--body-file', 'The leading cause is fixed; we merged it.'), undefined);
  });
});
