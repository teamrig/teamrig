import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeOverlayUpdates } from '../testing/fake-overlay-updates.ts';
import { noticeLine, resultLine, UpdateBand, type VersionNotice } from './update-band.ts';

const TEAMRIG: VersionNotice = { name: 'teamrig', installed: '1.2.0', newest: '1.3.0', channel: 'preview' };
const PANE: VersionNotice = { name: 'teamrig-pane', installed: '0.9.0', newest: '0.10.0' };

/** Lets every pending promise run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function band(updates: FakeOverlayUpdates): { band: UpdateBand; changes: () => number } {
  let changes = 0;
  return { band: new UpdateBand(updates, () => (changes += 1)), changes: () => changes };
}

describe('noticeLine and resultLine', () => {
  it('names the newest version, its channel, the installed one, the keys and how many more there are', () => {
    assert.equal(noticeLine(TEAMRIG, 0), 'teamrig 1.3.0 (preview) is out, you run 1.2.0 · U update · D dismiss');
    assert.equal(noticeLine(PANE, 1), 'teamrig-pane 0.10.0 is out, you run 0.9.0 · U update · D dismiss · +1 more');
  });

  it('says an update installed and asks for a new start, or why it did not', () => {
    assert.equal(resultLine(TEAMRIG, { ok: true }), 'teamrig 1.3.0 installed; start the session again to run it');
    assert.equal(resultLine(TEAMRIG, { ok: false, why: 'offline' }), 'teamrig 1.3.0 not installed: offline');
  });
});

describe('UpdateBand', () => {
  it('shows nothing until read, then the first notice and how many more', async () => {
    const { band: b } = band(new FakeOverlayUpdates([TEAMRIG, PANE]));
    assert.equal(b.line(), undefined);
    await b.refresh();
    assert.equal(b.line(), noticeLine(TEAMRIG, 1));
  });

  it('shows nothing when the source has no notice, or its read throws', async () => {
    const updates = new FakeOverlayUpdates([TEAMRIG]);
    updates.failNotices = new Error('offline');
    const { band: b } = band(updates);
    await b.refresh();
    assert.equal(b.line(), undefined);
    updates.listed = [];
    await b.refresh();
    assert.equal(b.line(), undefined);
  });

  it('takes no key while it has no notice, nor a key that is not its own', async () => {
    const updates = new FakeOverlayUpdates([TEAMRIG]);
    const { band: b } = band(updates);
    assert.equal(b.press('u'), false);
    await b.refresh();
    assert.equal(b.press('x'), false);
    assert.equal(b.press('uu'), false);
    assert.deepEqual(updates.updated, []);
  });

  for (const key of ['u', 'U']) {
    it(`on ${key}, updates the notice's version, saying so while it runs and how it ended`, async () => {
      const updates = new FakeOverlayUpdates([TEAMRIG]);
      updates.hold();
      const { band: b, changes } = band(updates);
      await b.refresh();
      assert.equal(b.press(key), true);
      assert.equal(b.line(), 'installing teamrig 1.3.0…');
      assert.equal(changes(), 1);
      assert.equal(b.press('u'), false, 'a running update takes no second press');
      updates.release();
      await settle();
      assert.deepEqual(updates.updated, [TEAMRIG]);
      assert.equal(b.line(), resultLine(TEAMRIG, { ok: true }));
      assert.equal(changes(), 2);
    });
  }

  it('says why an update failed, a thrown error included', async () => {
    const updates = new FakeOverlayUpdates([TEAMRIG]);
    updates.result = { ok: false, why: 'the marketplace could not be read' };
    const { band: b } = band(updates);
    await b.refresh();
    b.press('u');
    await settle();
    assert.equal(b.line(), 'teamrig 1.3.0 not installed: the marketplace could not be read');
    updates.failUpdate = new Error('git not found');
    updates.listed = [];
    await b.refresh();
    assert.equal(b.line(), 'teamrig 1.3.0 not installed: the marketplace could not be read', 'the outcome stays until a notice replaces it');
    updates.listed = [TEAMRIG];
    await b.refresh();
    b.press('u');
    await settle();
    assert.equal(b.line(), 'teamrig 1.3.0 not installed: git not found');
  });

  it('keeps the running update line when read again meanwhile', async () => {
    const updates = new FakeOverlayUpdates([TEAMRIG]);
    updates.hold();
    const { band: b } = band(updates);
    await b.refresh();
    b.press('u');
    await b.refresh();
    assert.equal(b.line(), 'installing teamrig 1.3.0…');
    updates.release();
    await settle();
  });

  it('keeps an update pressed while the notices were read', async () => {
    const updates = new FakeOverlayUpdates([TEAMRIG]);
    updates.hold();
    const { band: b } = band(updates);
    await b.refresh();
    const reading = b.refresh();
    b.press('u');
    await reading;
    assert.equal(b.line(), 'installing teamrig 1.3.0…');
    updates.release();
    await settle();
  });

  for (const key of ['d', 'D']) {
    it(`on ${key}, dismisses the notice and shows the next one`, async () => {
      const updates = new FakeOverlayUpdates([TEAMRIG, PANE]);
      const { band: b, changes } = band(updates);
      await b.refresh();
      assert.equal(b.press(key), true);
      await settle();
      assert.deepEqual(updates.dismissed, [TEAMRIG]);
      assert.equal(b.line(), noticeLine(PANE, 0));
      assert.equal(changes(), 2);
    });
  }

  it('says a dismissal failed and keeps no notice line', async () => {
    const updates = new FakeOverlayUpdates([TEAMRIG]);
    updates.failDismiss = new Error('read-only kit home');
    const { band: b } = band(updates);
    await b.refresh();
    b.press('d');
    await settle();
    assert.equal(b.line(), 'teamrig 1.3.0 not dismissed: read-only kit home');
  });
});
