import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fieldPaths } from '../../../testing/field-paths.ts';
import { LOAD_STAMP_FORMAT, readLoadStamp, writtenLoadStamp } from './load-stamp.ts';

describe('the OpenCode load stamp', () => {
  it('writes a format number, the node path and an empty server version until the plugin loads', () => {
    const written = writtenLoadStamp(undefined, '/usr/bin/node', '2026-12-14T10:00:00.000Z');
    assert.equal(written.ok, true);
    const stamp = written.ok && written.text !== undefined ? JSON.parse(written.text) : undefined;
    assert.deepEqual(fieldPaths(stamp), ['at', 'node', 'serverVersion', 'v']);
    assert.equal(stamp?.v, LOAD_STAMP_FORMAT);
    assert.equal(stamp?.node, '/usr/bin/node');
    assert.equal(stamp?.serverVersion, '');
  });

  it('reads its own stamp back, and a missing one as none', () => {
    const written = writtenLoadStamp(undefined, '/usr/bin/node', '2026-12-14T10:00:00.000Z');
    const read = readLoadStamp(written.ok ? written.text : undefined);
    assert.equal(read.kind, 'read');
    assert.equal(read.kind === 'read' ? read.stamp.node : undefined, '/usr/bin/node');
    assert.equal(readLoadStamp(undefined).kind, 'none');
  });

  it('refuses to overwrite a stamp a newer teamrig wrote', () => {
    const newer = JSON.stringify({ v: LOAD_STAMP_FORMAT + 1, at: '2026-12-14T10:00:00.000Z', node: '/usr/bin/node', serverVersion: '9.9.9' });
    assert.equal(readLoadStamp(newer).kind, 'newer');
    const written = writtenLoadStamp(newer, '/usr/bin/node', '2026-12-14T10:00:00.000Z');
    assert.equal(written.ok, false);
  });

  it('resets an existing loaded stamp to no server version when setup runs again', () => {
    const loaded = JSON.stringify({ v: LOAD_STAMP_FORMAT, at: '2026-12-14T10:00:00.000Z', node: '/usr/bin/node', serverVersion: '2.5.1' });
    const written = writtenLoadStamp(loaded, '/usr/bin/node', '2026-12-14T11:00:00.000Z');
    assert.equal(written.ok, true);
    const stamp = written.ok && written.text !== undefined ? JSON.parse(written.text) : undefined;
    assert.equal(stamp?.serverVersion, '');
    assert.equal(stamp?.node, '/usr/bin/node');
    assert.equal(stamp?.at, '2026-12-14T11:00:00.000Z');
  });

  it('keeps the old time when setup changes nothing, and writes now when the node moves', () => {
    const current = `${JSON.stringify({ v: LOAD_STAMP_FORMAT, at: '2026-12-14T10:00:00.000Z', node: '/usr/bin/node', serverVersion: '' }, null, 2)}\n`;
    const same = writtenLoadStamp(current, '/usr/bin/node', '2026-12-14T11:00:00.000Z');
    assert.equal(same.ok, true);
    assert.equal(same.ok ? same.text : 'not undefined', undefined);
    const moved = writtenLoadStamp(current, '/usr/bin/other-node', '2026-12-14T11:00:00.000Z');
    const stamp = moved.ok && moved.text !== undefined ? JSON.parse(moved.text) : undefined;
    assert.equal(stamp?.at, '2026-12-14T11:00:00.000Z');
    assert.equal(stamp?.node, '/usr/bin/other-node');
  });

  it('reads a damaged stamp as invalid, never as a current one', () => {
    assert.equal(readLoadStamp('not json').kind, 'invalid');
    assert.equal(readLoadStamp(JSON.stringify({ v: 1, at: 'today' })).kind, 'invalid');
  });

  it('reads a bad format number or a missing field as invalid, and writes nothing when it already reads so', () => {
    assert.equal(readLoadStamp(JSON.stringify({ v: -1 })).kind, 'invalid');
    assert.equal(readLoadStamp(JSON.stringify({ v: 1, at: 'x', node: 'n' })).kind, 'invalid');
    const written = writtenLoadStamp(undefined, '/usr/bin/node', '2026-12-14T10:00:00.000Z');
    const text = written.ok ? written.text : undefined;
    const again = writtenLoadStamp(text, '/usr/bin/node', '2026-12-14T10:00:00.000Z');
    assert.equal(again.ok, true);
    assert.equal(again.ok ? again.text : 'not undefined', undefined);
    const invalid = writtenLoadStamp('{"v":1}', '/usr/bin/node', '2026-12-14T10:00:00.000Z');
    assert.equal(invalid.ok, false);
  });
});
