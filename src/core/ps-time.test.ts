import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { psTimeMs } from './ps-time.ts';

describe('psTimeMs (T7645)', () => {
  it("reads Linux's [dd-]hh:mm:ss", () => {
    assert.equal(psTimeMs('00:00:00'), 0);
    assert.equal(psTimeMs('01:02:03'), 3_723_000);
    assert.equal(psTimeMs('2-00:00:05'), 172_805_000);
  });

  it("reads macOS's [h:]m:ss.cc, whose minutes may pass 59", () => {
    assert.equal(psTimeMs('0:01.25'), 1250);
    assert.equal(psTimeMs('123:45.67'), 7_425_670);
    assert.equal(psTimeMs('1:02:03.5'), 3_723_500);
  });

  it("reads etime's [[dd-]hh:]mm:ss, the same on both", () => {
    assert.equal(psTimeMs('00:07'), 7_000);
    assert.equal(psTimeMs('03:04:05'), 11_045_000);
    assert.equal(psTimeMs('12-01:00:00'), 1_040_400_000);
  });

  it('reads nothing that is not a time', () => {
    for (const text of ['', '-', '12', 'TIME', '1:2:3:4', '-01:02', '01:02.']) {
      assert.equal(psTimeMs(text), undefined, text);
    }
  });
});
