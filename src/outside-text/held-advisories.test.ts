import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Advisories } from '../issues/advisories.ts';
import { FakeAdvisories } from '../testing/fake-advisories.ts';
import { heldAdvisories } from './held-advisories.ts';
import { outsideText } from './outside-text.ts';

const REPO = 'acme/web';
const WORDS = 'words an outsider wrote';
const HELD = outsideText(WORDS);

/** Sound advisories whose read answers `answer`, whatever it is: a connector built without the types. */
function reading(answer: unknown): Advisories {
  return heldAdvisories('Loose', Object.assign(new FakeAdvisories(), { openAdvisories: () => Promise.resolve(answer) }));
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

  it('passes the writes on to the connector', async () => {
    const port = new FakeAdvisories();
    const checked = heldAdvisories('Loose', port);
    assert.deepEqual(await checked.setCollaborators(REPO, 'GHSA-aaaa-aaaa-aaaa', { users: ['ann'], teams: [] }), { kind: 'done' });
    assert.deepEqual(await checked.acceptReport(REPO, 'GHSA-aaaa-aaaa-aaaa'), { kind: 'done' });
    assert.equal(port.calls.length, 1);
    assert.deepEqual(port.accepts, [`${REPO} GHSA-aaaa-aaaa-aaaa`]);
  });
});
