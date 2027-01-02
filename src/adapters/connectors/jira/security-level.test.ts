import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { levelOf, openAmongJql } from './security-level.ts';

describe("a Jira issue's security level (T7802)", () => {
  it('reads a null as no level and any other value as one', () => {
    assert.equal(levelOf({ fields: { security: null } }), 'open');
    for (const security of [{ id: '10000', name: 'Leads' }, {}, '', false, 0]) {
      assert.equal(levelOf({ fields: { security } }), 'restricted');
    }
  });

  it('reads an answer that leaves the field out as unsaid, never as open', () => {
    for (const value of [{ fields: {} }, { key: 'ENG-1' }, { fields: null }, 'text', undefined]) {
      assert.equal(levelOf(value), 'unsaid');
    }
  });

  it('asks which of the keys have no level, each key quoted', () => {
    assert.equal(openAmongJql(['ENG-1', 'ENG-2']), 'key in ("ENG-1", "ENG-2") AND level is EMPTY');
  });
});
