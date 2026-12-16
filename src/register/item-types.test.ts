import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ITEM_TYPES } from './events.ts';
import { ITEM_TYPE_TRAITS, itemTypeOf, traitsOf } from './item-types.ts';

describe('ITEM_TYPE_TRAITS', () => {
  it('gives the problem review to bugs only and the security approval to designs only (T7233)', () => {
    assert.deepEqual(ITEM_TYPES.filter((type) => ITEM_TYPE_TRAITS[type].review), ['bug']);
    assert.deepEqual(ITEM_TYPES.filter((type) => ITEM_TYPE_TRAITS[type].securityApproval), ['design']);
  });

  it('reads a task with no type as a plain task', () => {
    assert.equal(itemTypeOf({ type: null }), 'task');
    assert.deepEqual(traitsOf({ type: null }), { review: false, securityApproval: false });
    assert.deepEqual(traitsOf({ type: 'design' }), { review: false, securityApproval: true });
  });
});
