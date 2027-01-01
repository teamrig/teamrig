import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { JERUSALEM } from '../testing/zone.ts';
import type { UnreadUpdate } from '../update/check.ts';
import { UNREAD_REASONS } from '../update/unread.ts';
import { updateUnreadText } from './update-unread.ts';

const CHECKED_AT = new Date('2030-01-20T08:30:00Z');
const UNREAD: UnreadUpdate = { plugin: 'teamrig', marketplace: 'kit', installed: '0.332.0', reason: 'not-asked', checkedAt: CHECKED_AT.getTime() };

describe('updateUnreadText (T5376)', () => {
  it('names the plugin, its marketplace and installed version, when it was checked, why nothing was read and the fix', () => {
    assert.equal(
      updateUnreadText(UNREAD, TimeZone.UTC),
      `teamrig 0.332.0 (marketplace kit): the update check of ${TimeZone.UTC.shortMinute(CHECKED_AT)} read no published version, ` +
        'as git got no answer from its repository, so a newer one can be out unseen: ' +
        'check the network and that git can read the repository without asking for a login; a later check tries again',
    );
  });

  it("gives the time on the team's clock", () => {
    assert.ok(updateUnreadText(UNREAD, JERUSALEM).includes(`the update check of ${JERUSALEM.shortMinute(CHECKED_AT)} read`));
  });

  it('words every reason differently', () => {
    const texts = new Set(UNREAD_REASONS.map((reason) => updateUnreadText({ ...UNREAD, reason }, TimeZone.UTC)));
    assert.equal(texts.size, UNREAD_REASONS.length);
  });
});
