import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newestRecords } from './superseded.ts';

describe('newestRecords', () => {
  it('names nothing for a record no other one replaces, or one it does not know', () => {
    const newest = newestRecords([{ id: 'C2', supersedes: ['C1'] }]);
    assert.equal(newest('C2'), undefined);
    assert.equal(newest('C9'), undefined);
  });

  it('follows a chain to its end from every record in it', () => {
    const newest = newestRecords([{ id: 'C1', supersedes: [] }, { id: 'C2', supersedes: ['C1'] }, { id: 'C3', supersedes: ['C2'] }]);
    assert.deepEqual(['C1', 'C2', 'C3'].map(newest), ['C3', 'C3', undefined]);
  });

  it('names the last written of two records that replace the same one, by number', () => {
    const newest = newestRecords([{ id: 'C10', supersedes: ['C1'] }, { id: 'C9', supersedes: ['C1'] }]);
    assert.equal(newest('C1'), 'C10');
  });

  it('ends on a ring, and names another record of it, never the one asked for', () => {
    const newest = newestRecords([{ id: 'C1', supersedes: ['C3'] }, { id: 'C2', supersedes: ['C1'] }, { id: 'C3', supersedes: ['C2'] }]);
    assert.deepEqual(['C1', 'C2', 'C3'].map(newest), ['C3', 'C3', 'C2']);
  });

  it('prefers the end of a chain that leaves a ring to the records of the ring', () => {
    const newest = newestRecords([{ id: 'C8', supersedes: ['C9'] }, { id: 'C9', supersedes: ['C8'] }, { id: 'C5', supersedes: ['C8'] }]);
    assert.equal(newest('C9'), 'C5');
  });

  it('names nothing for a record that only replaces itself', () => {
    assert.equal(newestRecords([{ id: 'C1', supersedes: ['C1'] }])('C1'), undefined);
  });
});
