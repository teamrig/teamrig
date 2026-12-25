import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { PRIVATE_SHAPES, privateShapeIn } from './private-shapes.ts';

// Fixtures are assembled at runtime so this file never holds a literal the scrub would flag.
const join = (...parts: string[]): string => parts.join('');
const BACKSLASH = '\\';
const idIn = (text: string): string | undefined => privateShapeIn(text)?.id;

describe('privateShapeIn', () => {
  it('finds a path inside a user home on Windows, macOS and Linux', () => {
    assert.equal(idIn(join('see C:', BACKSLASH, 'Users', BACKSLASH, 'dana', BACKSLASH, 'repo')), 'home-path');
    assert.equal(idIn(join('see /', 'Users/dana/repo')), 'home-path');
    assert.equal(idIn(join('see /', 'home/dana/repo')), 'home-path');
  });

  it('finds an e-mail address, an IPv4 address and an internal host', () => {
    assert.equal(idIn(join('write to dana', '@', 'acme.io')), 'email');
    assert.equal(idIn(['10', '1', '2', '3'].join('.')), 'ipv4');
    assert.equal(idIn(join('on db.', 'internal')), 'internal-host');
  });

  it('lets through placeholders, documentation addresses, mentions and versions', () => {
    const text = [
      join('/', 'home/user/x'),
      '~/repo',
      join('a', '@', 'example.com'),
      join('noreply', '@', 'github.com'),
      '@dana thanks',
      join('typescript', '@', '5.9.3'),
      ['127', '0', '0', '1'].join('.'),
      'Merged as #624 (plugin 0.353.2).',
    ].join(' ');
    assert.equal(privateShapeIn(text), undefined);
  });

  it('lets through a whole RFC 1918 block written as CIDR, as network documents name it', () => {
    for (const text of [
      '10.0.0.0/8',
      '172.16.0.0/12',
      '192.168.0.0/16',
      ' * Validates a CIDR notation string (e.g., "10.0.0.0/8" or "2001:db8::/32")',
      'The private ranges are 10.0.0.0/8, 172.16.0.0/12 and 192.168.0.0/16.',
      'cidr=192.168.0.0/16;',
    ]) {
      assert.equal(idIn(text), undefined, text);
    }
  });

  it('still finds every address and narrower block in a private range, with any mask and beside a whole block', () => {
    const at = (...octets: number[]): string => octets.join('.');
    const ranges = [
      { block: '10.0.0.0/8', base: at(10, 0, 0, 0), host: at(10, 1, 2, 3), first: at(10, 0, 0, 1), mask: '/8', narrower: ['/9', '/16', '/24', '/32'] },
      { block: '172.16.0.0/12', base: at(172, 16, 0, 0), host: at(172, 20, 1, 5), first: at(172, 16, 0, 1), mask: '/12', narrower: ['/13', '/16', '/24', '/32'] },
      { block: '192.168.0.0/16', base: at(192, 168, 0, 0), host: at(192, 168, 1, 20), first: at(192, 168, 0, 1), mask: '/16', narrower: ['/17', '/24', '/32'] },
    ];
    for (const { block, base, host, first, mask, narrower } of ranges) {
      for (const text of [
        base,
        host,
        join(host, mask),
        join(first, mask),
        join(host, '/24'),
        ...narrower.map((prefix) => join(base, prefix)),
        `${block} and the db at ${host}`,
        `${host} is in ${block}`,
        `${block},${first}`,
        `${block}\n${host}`,
        `${block} ${join(base, '/24')}`,
      ]) {
        assert.equal(idIn(text), 'ipv4', text);
      }
    }
  });

  it('still finds a block address whose prefix goes on or stands apart', () => {
    const ten = ['10', '0', '0', '0'].join('.');
    for (const rest of [' /8', '/ 8', '/80', '/08', '/8.1', '/8/24', '/8x', '/8\u0663']) {
      assert.equal(idIn(join(ten, rest)), 'ipv4', rest);
    }
  });

  it('reports the first shape in list order, and reads past an allowed match', () => {
    assert.equal(idIn(join('dana', '@', 'acme.io on /', 'home/dana')), 'home-path');
    assert.equal(idIn(join('/', 'home/user/x then /', 'home/dana/y')), 'home-path');
  });

  it('finds an address with an over-long local part, and an internal host of many labels', () => {
    assert.equal(idIn(join('a'.repeat(200), '@', 'acme.io')), 'email');
    assert.equal(idIn(join('a.'.repeat(40), 'internal')), 'internal-host');
    assert.equal(idIn(join('a'.repeat(63), '.', 'internal')), 'internal-host');
    assert.equal(idIn(join('a'.repeat(64), '.', 'internal')), undefined, 'no host name has a label over 63 characters');
  });

  it('reads a long run that never becomes a match in linear time, for every shape', () => {
    for (const unit of ['a', 'a.', 'a-', '1.']) {
      for (const { id, pattern } of PRIVATE_SHAPES) {
        const read = (text: string): void => assert.equal([...text.matchAll(new RegExp(pattern))].length, 0);
        assertGrowsLinearly(`${id} on ${JSON.stringify(unit)}`, (count) => unit.repeat(count), read, { base: 250 });
      }
    }
  });

  it('gives each shape a global pattern and a distinct id', () => {
    assert.ok(PRIVATE_SHAPES.every(({ pattern }) => pattern.global));
    assert.equal(new Set(PRIVATE_SHAPES.map(({ id }) => id)).size, PRIVATE_SHAPES.length);
  });

  it('fails closed on a match without its captured part', () => {
    const bare = /x/.exec('x');
    assert.ok(bare !== null);
    for (const id of ['home-path', 'email']) {
      const isAllowed = PRIVATE_SHAPES.find((shape) => shape.id === id)?.isAllowed;
      assert.ok(isAllowed !== undefined, id);
      assert.equal(isAllowed(bare), false, id);
    }
  });
});
