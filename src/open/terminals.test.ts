import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { teamWindowOf } from './terminals.ts';

describe('teamWindowOf', () => {
  it("names the team's own window when the team keeps one (T1427), and none when it keeps its tabs with the others", () => {
    assert.equal(teamWindowOf(true, 'shop'), 'teamrig-shop');
    assert.equal(teamWindowOf(false, 'shop'), undefined);
  });
});
