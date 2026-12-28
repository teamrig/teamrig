import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withStampFooter } from '../core/stamp.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { postWriter, writerText, type OurAccounts, type StampReading } from './post-writer.ts';

const AT: OurAccounts & StampReading = { ours: new Set(['octocat']), self: 'teamrig-key', team: 'web', stamped: true };

function stamped(team?: string): string {
  return withStampFooter('Done.', '1.0.0', team);
}

describe('postWriter', () => {
  it("reads this team's stamp, and one naming no team, as its own post", () => {
    assert.deepEqual(postWriter({ author: 'OctoCat', text: outsideText(stamped('web')) }, AT), { kind: 'own' });
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText(stamped()) }, AT), { kind: 'own' });
  });

  it("reads another team's stamp as that team's session, on a user's account and on the key's", () => {
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText(stamped('core')) }, AT), { kind: 'team', team: 'core' });
    assert.deepEqual(postWriter({ author: 'Teamrig-Key', text: outsideText(stamped('core')) }, AT), { kind: 'team', team: 'core' });
  });

  it("reads an unstamped text as a person's, also under a session's text they pasted", () => {
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText('Ship it.') }, AT), { kind: 'person' });
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText(`${stamped('web')}\n\nShip it.`) }, AT), { kind: 'person' });
  });

  it('never lets a stamp make an outside account one of ours', () => {
    assert.deepEqual(postWriter({ author: 'visitor', text: outsideText(stamped('web')) }, AT), { kind: 'outside' });
    assert.deepEqual(postWriter({ author: 'visitor', text: outsideText(stamped('core')) }, { ...AT, self: undefined }), { kind: 'outside' });
  });

  it('claims no person where nothing can tell: an empty review, or a team that stamps nothing', () => {
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText(' \n') }, AT), { kind: 'own' });
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText('Ship it.') }, { ...AT, stamped: false }), { kind: 'own' });
    assert.deepEqual(postWriter({ author: 'octocat', text: outsideText(stamped('core')) }, { ...AT, stamped: false }), { kind: 'team', team: 'core' });
  });
});

describe('writerText', () => {
  it('names the account, and on ours who used it', () => {
    assert.equal(writerText({ author: 'visitor', writer: { kind: 'outside' } }), 'visitor');
    assert.equal(writerText({ author: '', writer: { kind: 'outside' } }), 'a deleted account');
    assert.equal(writerText({ author: 'octocat', writer: { kind: 'own' } }), 'octocat');
    assert.equal(writerText({ author: 'octocat', writer: { kind: 'team', team: 'core' } }), 'a session of team core as octocat');
    assert.equal(writerText({ author: 'octocat', writer: { kind: 'person' } }), 'octocat (a person: no teamrig stamp)');
  });
});
