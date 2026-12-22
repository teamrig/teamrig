import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openReadRouteOf, readRouteOf, searchRouteOf } from './read-route.ts';

describe('readRouteOf', () => {
  it("names teamrig view, then the host's own read tool", () => {
    assert.equal(readRouteOf({ read: 'the view_file tool', search: 'the grep_search tool' }), '`teamrig view <path>` or the view_file tool');
  });

  it('names teamrig view alone on a host that reads files through its shell', () => {
    assert.equal(readRouteOf(undefined), '`teamrig view <path>`');
  });
});

describe('openReadRouteOf', () => {
  it("names the host's own read tool", () => {
    assert.equal(openReadRouteOf({ read: 'the view_file tool', search: 'the grep_search tool' }), 'the view_file tool');
  });

  it('names a shell read on a host with no read tool, never teamrig view, which refuses a place no shell guard keeps', () => {
    const route = openReadRouteOf(undefined);
    assert.match(route, /shell read/);
    assert.doesNotMatch(route, /teamrig view|Read tool/);
  });
});

describe('searchRouteOf', () => {
  it("names the host's own search tool", () => {
    assert.equal(searchRouteOf({ read: 'the read tool', search: 'the grep tool' }), 'the grep tool');
  });

  it('names a shell search on a host with no search tool, never a tool of another host', () => {
    const route = searchRouteOf(undefined);
    assert.match(route, /shell search/);
    assert.doesNotMatch(route, /Grep tool/);
  });
});
