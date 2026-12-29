import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { STAMP_MARKER, stampMarker, stampOf } from './stamp-read.ts';
import { stampFooter, withStampFooter } from './stamp.ts';

describe('stampMarker', () => {
  it('names a team name, and gives the plain marker for none or for text that is no team name', () => {
    assert.equal(stampMarker('team-a2'), '<!-- teamrig-stamp team=team-a2 -->');
    assert.equal(stampMarker(), STAMP_MARKER);
    assert.equal(stampMarker('a --> <script>'), STAMP_MARKER);
    assert.equal(stampMarker('Upper'), STAMP_MARKER);
  });
});

describe('stampOf', () => {
  it("reads the team of a team's footer, none for a footer of no team, and no stamp for a text without one", () => {
    assert.deepEqual(stampOf(withStampFooter('Done.', '1.0.0', 'web')), { kind: 'stamped', team: 'web' });
    assert.deepEqual(stampOf(withStampFooter('Done.', '1.0.0')), { kind: 'stamped', team: undefined });
    assert.deepEqual(stampOf('Done, by hand.'), { kind: 'none' });
  });

  it('reads the last footer, and never a marker quoted inside a line', () => {
    assert.deepEqual(stampOf(`${stampFooter('1.0.0', 'web')}\n\nMore.\n\n${stampFooter('1.0.0', 'core')}`), { kind: 'stamped', team: 'core' });
    assert.deepEqual(stampOf('The marker <!-- teamrig-stamp team=web --> ends a footer.'), { kind: 'none' });
  });

  it('reads no stamp when text follows the footer, as in a stamped text pasted above a person\'s own words', () => {
    assert.deepEqual(stampOf(`${withStampFooter('Done.', '1.0.0', 'web')}\n\nI disagree.`), { kind: 'none' });
    assert.deepEqual(stampOf(`${withStampFooter('Done.', '1.0.0', 'web')}\n \n`), { kind: 'stamped', team: 'web' });
  });

  it('reads back the longest team name a marker takes', () => {
    const longest = `w${'e'.repeat(64)}`;
    assert.deepEqual(stampOf(stampFooter('1.0.0', longest)), { kind: 'stamped', team: longest });
  });

  it('reads a footer saved with Windows line ends', () => {
    assert.deepEqual(stampOf(`Step\r\n\r\n<sub>Made with teamrig 0.1.0</sub>\r\n<!-- teamrig-stamp team=web -->\r\n`), { kind: 'stamped', team: 'web' });
  });
});
