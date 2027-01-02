import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HOLD_LABEL, holdLiftedAt, labelHold } from './release-hold.ts';

describe('labelHold', () => {
  it('names the label when it is among the pull request labels, whatever its case', () => {
    const reason = 'a maintainer holds it with the label `release: hold`: it goes on once the label is taken off';
    assert.equal(labelHold({ labels: [{ name: 'autorelease: pending' }, { name: HOLD_LABEL }] }), reason);
    assert.equal(labelHold({ labels: [{ name: 'Release: Hold' }] }), reason);
  });

  it('holds nothing on other labels or none', () => {
    assert.equal(labelHold({ labels: [{ name: 'autorelease: pending' }, { name: 'release' }] }), null);
    assert.equal(labelHold({ labels: [] }), null);
  });

  it('throws on labels it cannot read, also behind a hold it already found', () => {
    assert.throws(() => labelHold({}), /pull\.labels is not a list/);
    assert.throws(() => labelHold(null), /pull\.labels is not a list/);
    assert.throws(() => labelHold({ labels: [{ name: HOLD_LABEL }, 'release: hold'] }), /pull\.labels\[1\]\.name is not a string/);
  });
});

describe('holdLiftedAt', () => {
  const event = (name: string, label: string, at: string) => ({ event: name, label: { name: label }, created_at: at });

  it('gives the latest time the hold label was taken off, in any order of events', () => {
    const events = [
      event('unlabeled', 'Release: Hold', '2026-12-29T09:00:00Z'),
      event('labeled', HOLD_LABEL, '2026-12-29T08:00:00Z'),
      event('unlabeled', HOLD_LABEL, '2026-12-29T07:00:00Z'),
      event('unlabeled', 'blocker', '2026-12-29T10:00:00Z'),
      { event: 'head_ref_force_pushed', created_at: '2026-12-29T11:00:00Z' },
    ];
    assert.deepEqual(holdLiftedAt(events), new Date('2026-12-29T09:00:00Z'));
  });

  it('gives null when the label never came off', () => {
    assert.equal(holdLiftedAt([]), null);
    assert.equal(holdLiftedAt([event('labeled', HOLD_LABEL, '2026-12-29T08:00:00Z')]), null);
  });

  it('throws on an event, a label or a time it cannot read', () => {
    assert.throws(() => holdLiftedAt(['unlabeled']), /issue events\[0\] is not an object/);
    assert.throws(() => holdLiftedAt([{ event: 'unlabeled', created_at: '2026-12-29T08:00:00Z' }]), /issue events\[0\]\.label\.name is not a string/);
    assert.throws(() => holdLiftedAt([event('unlabeled', HOLD_LABEL, 'soon')]), /issue events\[0\]\.created_at is not a time/);
  });
});
