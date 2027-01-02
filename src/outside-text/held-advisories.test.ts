import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Advisories } from '../issues/advisories.ts';
import { FakeAdvisories } from '../testing/fake-advisories.ts';
import { postOf } from '../testing/open-post-gate.ts';
import { heldAdvisories } from './held-advisories.ts';
import { outsideText } from './outside-text.ts';

const REPO = 'acme/web';
const WORDS = 'words an outsider wrote';
const HELD = outsideText(WORDS);

const ID = 'GHSA-aaaa-aaaa-aaaa';
const UNHELD_COMMENT = {
  kind: 'failed',
  reason: "the Loose connector gave a comment in an advisory's thread it did not hold: it must pass each text it reads through outsideText",
};

/** Sound advisories whose reads each answer `answer`, whatever it is: a connector built without the types. */
function reading(answer: unknown): Advisories {
  return heldAdvisories('Loose', Object.assign(new FakeAdvisories(), { openAdvisories: () => Promise.resolve(answer), readThread: () => Promise.resolve(answer), readAnswer: () => Promise.resolve(answer) }));
}

describe('heldAdvisories', () => {
  it('fails a read that gives a bare summary, naming what it is and no word of it', async () => {
    assert.deepEqual(await reading({ kind: 'read', advisories: [{ summary: HELD }, { summary: WORDS }] }).openAdvisories(REPO), {
      kind: 'failed',
      reason: "the Loose connector gave an advisory's summary it did not hold: it must pass each text it reads through outsideText",
    });
  });

  it('gives the very answer of a read that held its summaries, read none or failed', async () => {
    for (const answer of [{ kind: 'read', advisories: [{ summary: HELD }] }, { kind: 'read', advisories: [] }, { kind: 'failed', reason: 'the host is down' }]) {
      assert.equal(await reading(answer).openAdvisories(REPO), answer);
    }
  });

  it('fails a thread, or one comment read back, that gives a bare text, with no word of it (T8118)', async () => {
    assert.deepEqual(await reading({ kind: 'read', comments: [{ id: 1, body: HELD }, { id: 2, body: WORDS }] }).readThread(REPO, ID), UNHELD_COMMENT);
    assert.deepEqual(await reading({ kind: 'read', comment: { id: 2, body: WORDS } }).readAnswer(REPO, ID, 2), UNHELD_COMMENT);
  });

  it('gives the very thread and comment of a read that held them, or that failed (T8118)', async () => {
    const thread = { kind: 'read', comments: [{ id: 1, body: HELD }] };
    const comment = { kind: 'read', comment: { id: 1, body: HELD } };
    const failed = { kind: 'failed', reason: 'the host is down' };
    assert.equal(await reading(thread).readThread(REPO, ID), thread);
    assert.equal(await reading(comment).readAnswer(REPO, ID, 1), comment);
    assert.equal(await reading(failed).readThread(REPO, ID), failed);
    assert.equal(await reading(failed).readAnswer(REPO, ID, 1), failed);
  });

  it('passes the writes on to the connector', async () => {
    const port = new FakeAdvisories();
    const checked = heldAdvisories('Loose', port);
    assert.deepEqual(await checked.setCollaborators(REPO, 'GHSA-aaaa-aaaa-aaaa', { users: ['ann'], teams: [] }), { kind: 'done' });
    assert.deepEqual(await checked.acceptReport(REPO, 'GHSA-aaaa-aaaa-aaaa'), { kind: 'done' });
    assert.deepEqual(await checked.postAnswer(REPO, ID, postOf('Thank you.')), { kind: 'posted', commentId: 1 });
    assert.deepEqual(port.answers, ['Thank you.']);
    assert.equal(port.calls.length, 1);
    assert.deepEqual(port.accepts, [`${REPO} GHSA-aaaa-aaaa-aaaa`]);
  });
});
