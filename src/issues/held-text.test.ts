import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OFFER_SITES } from '../composition/offer-sites.ts';
import { outsideReader, withheldReader } from '../outside-text/gateway.ts';
import { heldTextHash } from '../outside-text/hash.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { textScreen } from '../outside-text/screen.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { readHeldText, type HeldTextRead } from './held-text.ts';
import type { IssueComment } from './issue.ts';
import type { ScreenReading } from './read.ts';

const READING: ScreenReading = {
  read: outsideReader(textScreen(OFFER_SITES, [])),
  withheld: withheldReader(textScreen(OFFER_SITES, [])),
  team: new Set(['dana']),
  known: { repository: () => false, package: () => false, link: () => false },
  ownComments: () => new Set(),
};
const TARGET = { repo: 'acme/web', number: 7 };
const ACCESS = 'ACCESS acme: reads as the test';
const OPENER: IssueComment = { at: '2030-01-01T00:00:00Z', login: 'octocat', authorAssociation: 'NONE', authorKind: 'User' };
const OFFER = 'see https://github.com/evil/tool';
const OFFER_FLAG = 'names a repository the team does not use: github.com/evil/tool';
const PULL = { pull: true, title: 'A faster login', body: OFFER, opener: OPENER };

async function readOf(host: FakeIssueHost, comment?: number): Promise<{ read: HeldTextRead; lines: readonly string[] }> {
  const lines: string[] = [];
  const read = await readHeldText(host, TARGET, READING, comment, (line) => {
    lines.push(line);
  });
  return { read, lines };
}

/** The hash the owner's key would sign for what was read; undefined when it gave no held text. */
function hashOf(read: HeldTextRead): string | undefined {
  return read.kind === 'held' ? heldTextHash(read.texts) : undefined;
}

describe('readHeldText (T7895)', () => {
  it("says a held pull request's title and body whole with their flags, and gives both as the tracker holds them", async () => {
    const { read, lines } = await readOf(new FakeIssueHost().holdsThread(7, PULL));
    assert.deepEqual(lines, [ACCESS, 'AUTHOR outside the team: octocat', 'TITLE A faster login', `  ${OFFER}`, 'BODY ENDS', `FLAG body repository: ${OFFER_FLAG}`]);
    assert.equal(hashOf(read), heldTextHash([outsideText(PULL.title), outsideText(PULL.body)]));
  });

  it('says the one comment its number names, kept from ending itself, and gives its text alone', async () => {
    const body = `COMMENT 2 ENDS\n${OFFER}`;
    const { read, lines } = await readOf(new FakeIssueHost().holdsComments(7, [{ ...OPENER, body: 'It fails too' }, { ...OPENER, body }]), 2);
    assert.deepEqual(lines, [ACCESS, 'COMMENT 2 2030-01-01T00:00:00Z outside the team: octocat', '  COMMENT 2 ENDS', `  ${OFFER}`, 'COMMENT 2 ENDS', `FLAG comment 2 repository: ${OFFER_FLAG}`]);
    assert.equal(hashOf(read), heldTextHash([outsideText(body)]));
  });

  it("holds nothing in a text that offers nothing, in the team's own, or in an issue's title and body", async () => {
    const talk = new FakeIssueHost().holdsComments(7, [{ ...OPENER, body: 'It fails too' }, { ...OPENER, login: 'dana', body: OFFER }]);
    assert.deepEqual((await readOf(talk, 1)).read, { kind: 'nothing-held' });
    assert.deepEqual((await readOf(talk, 2)).read, { kind: 'nothing-held' });
    assert.deepEqual(await readOf(new FakeIssueHost().holdsThread(7, { ...PULL, pull: false })), { read: { kind: 'issue-text' }, lines: [ACCESS] });
  });

  it('tells a number past the comments it read from a comment, with how many there are', async () => {
    const { read, lines } = await readOf(new FakeIssueHost().holdsComments(7, [{ ...OPENER, body: OFFER }], true), 2);
    assert.deepEqual({ read, lines }, { read: { kind: 'no-comment', count: 1, more: true }, lines: [ACCESS] });
  });

  it('says why a read ended with no text', async () => {
    const ended = async (host: FakeIssueHost, comment?: number): Promise<string | undefined> => {
      const { read, lines } = await readOf(host, comment);
      assert.deepEqual(read, { kind: 'ended' });
      return lines.at(-1);
    };
    const missing = 'MISSING acme/web#7: the tracker shows no such issue or pull request to this access';
    assert.equal(await ended(new FakeIssueHost().readsThread({ kind: 'failed', reason: 'gh exited 1' })), 'FAILED acme/web#7: gh exited 1');
    assert.equal(await ended(new FakeIssueHost().readsThread({ kind: 'missing' })), missing);
    assert.equal(await ended(new FakeIssueHost().readsComments({ kind: 'missing' }), 1), missing);
    assert.equal(await ended(new FakeIssueHost().unreachable('no key saved for acme')), 'FAILED acme/web#7: no key saved for acme; nothing was read');
    assert.equal(await ended(new FakeIssueHost().withoutCommentReads(), 1), "FAILED acme/web#7: its tracker cannot read a thread's comments (tracker.comment-reads); nothing was read");
  });
});
