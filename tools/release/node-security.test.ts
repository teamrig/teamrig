import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { NODE_SECURITY, type NodeSecurityRow } from '../../src/requirements/node-security.ts';
import { MIN_NODE } from '../../src/requirements/requirements.ts';
import { FakeClock } from '../../src/testing/fake-clock.ts';
import { FakeHttp } from '../../src/testing/fake-http.ts';
import { MemoryFiles } from '../../src/testing/memory-files.ts';
import { checkNodeSecurity, NODE_INDEX_URL, rowChanges, securityRowsOf, tableText } from './node-security.ts';

const TABLE = '/repo/node-security.ts';
const TODAY = '2030-02-02';
const ROW_22: NodeSecurityRow = { major: 22, version: '22.9.1', released: '2030-01-02' };
const ROW_24: NodeSecurityRow = { major: 24, version: '24.10.0', released: '2030-01-02' };

function release(version: string, security: boolean, date = '2030-01-02'): Record<string, unknown> {
  return { version, date, security };
}

const INDEX = [
  release('v27.0.0-alpha.0.5.0', true),
  release('v24.11.0', false, '2030-02-01'),
  release('v24.9.0', true, '2029-12-01'),
  release('v24.10.0', true),
  release('v22.9.1', true),
  release('v20.8.0', true),
];

describe('securityRowsOf', () => {
  it("takes each supported major's highest security release, compared as numbers, and skips prereleases", () => {
    assert.deepEqual(securityRowsOf(INDEX, 22, TODAY), [ROW_22, ROW_24]);
  });

  it("writes a row from the version's numbers, never from the index's own text", () => {
    assert.deepEqual(securityRowsOf([release('v024.010.00', true)], 22, TODAY), [ROW_24]);
  });

  it('refuses an index that is no list, and a security release with no plain date of the calendar', () => {
    assert.throws(() => securityRowsOf({}, 22, TODAY), /no list/u);
    for (const date of ["2030-01-02' }", '2030-02-30', '2030-13-01', '']) {
      assert.throws(() => securityRowsOf([release('v24.1.0', true, date)], 22, TODAY), /24\.1\.0 no date/u);
    }
  });

  it("refuses a date in the future, and takes today's", () => {
    assert.throws(() => securityRowsOf([release('v24.10.0', true, '2030-02-03')], 22, TODAY), /dates 24\.10\.0 2030-02-03, after today \(2030-02-02\)/u);
    assert.deepEqual(securityRowsOf([release('v24.10.0', true, TODAY)], 22, TODAY), [{ ...ROW_24, released: TODAY }]);
  });
});

describe('rowChanges', () => {
  it('names each new and each raised row, and nothing for an equal table', () => {
    assert.deepEqual(rowChanges([{ ...ROW_24, version: '24.9.0' }], [ROW_22, ROW_24], 22), ['Node.js 22: no row -> 22.9.1 (2030-01-02)', 'Node.js 24: 24.9.0 -> 24.10.0 (2030-01-02)']);
    assert.deepEqual(rowChanges([ROW_22, ROW_24], [ROW_22, ROW_24], 22), []);
  });

  it('refuses an index that lowers or drops a supported row, and lets an unsupported one go', () => {
    assert.throws(() => rowChanges([ROW_24], [{ ...ROW_24, version: '24.9.0' }], 22), /gives 24\.9\.0 for Node\.js 24, under the table's 24\.10\.0/u);
    assert.throws(() => rowChanges([ROW_22, ROW_24], [ROW_24], 22), /gives nothing for Node\.js 22/u);
    assert.deepEqual(rowChanges([ROW_22, ROW_24], [ROW_24], 24), []);
  });
});

describe('checkNodeSecurity', () => {
  interface Outcome {
    readonly code: number;
    readonly printed: readonly string[];
    readonly written: string | undefined;
  }

  async function check(http: FakeHttp, current: readonly NodeSecurityRow[], write: boolean): Promise<Outcome> {
    const files = new MemoryFiles();
    const printed: string[] = [];
    const code = await checkNodeSecurity({ http, clock: new FakeClock(`${TODAY}T12:00:00Z`), files, print: (line) => printed.push(line) }, { current, tablePath: TABLE, oldestMajor: 22, write });
    return { code, printed, written: await files.read(TABLE) };
  }

  const answering = (body: string, status = 200): FakeHttp => new FakeHttp().answers('GET', NODE_INDEX_URL, status, body);

  it('exits 1 on a table behind, writing nothing', async () => {
    const { code, printed, written } = await check(answering(JSON.stringify(INDEX)), [ROW_22], false);
    assert.equal(code, 1);
    assert.equal(printed[0], 'BEHIND Node.js 24: no row -> 24.10.0 (2030-01-02)');
    assert.equal(written, undefined);
  });

  it('with write rewrites the whole file and exits 0', async () => {
    const { code, printed, written } = await check(answering(JSON.stringify(INDEX)), [ROW_22], true);
    assert.equal(code, 0);
    assert.deepEqual(printed, ['WROTE Node.js 24: no row -> 24.10.0 (2030-01-02)']);
    assert.equal(written, tableText([ROW_22, ROW_24]));
  });

  it('writes nothing when the table is current', async () => {
    const { code, printed, written } = await check(answering(JSON.stringify(INDEX)), [ROW_22, ROW_24], true);
    assert.deepEqual([code, printed, written], [0, ['OK the Node.js security table is current'], undefined]);
  });

  it('fails when the index cannot be read, never as current', async () => {
    await assert.rejects(check(answering('', 503), [ROW_22], false), /status 503/u);
    await assert.rejects(check(new FakeHttp().failsOn('GET', NODE_INDEX_URL, 'timed out'), [ROW_22], false), /timed out/u);
    await assert.rejects(check(answering('<html>'), [ROW_22], true), SyntaxError);
  });

  it('fails on a redirect, asking no other host', async () => {
    const elsewhere = 'https://mirror.example/index.json';
    const http = new FakeHttp().answers('GET', NODE_INDEX_URL, 302, '', { location: elsewhere }).answers('GET', elsewhere, 200, JSON.stringify(INDEX));
    await assert.rejects(check(http, [ROW_22], true), /status 302/u);
    assert.deepEqual(http.requests.map(({ url }) => url), [NODE_INDEX_URL]);
  });
});

describe('the shipped table', () => {
  it('is the file the refresh writes, one row per major from the oldest supported one, in order', () => {
    assert.equal(readFileSync(new URL('../../src/requirements/node-security.ts', import.meta.url), 'utf8'), tableText(NODE_SECURITY));
    const majors = NODE_SECURITY.map(({ major }) => major);
    assert.equal(majors[0], MIN_NODE.major);
    assert.deepEqual(majors, [...new Set(majors)].sort((a, b) => a - b));
  });
});
