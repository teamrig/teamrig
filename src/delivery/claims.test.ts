import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { CLAIM_FORMAT, claimPathOf, claimsDirOf, formatClaim, listClaims, parseClaim, writeClaim, type Claim } from './claims.ts';
import { PARKED_FORMAT, type ParkedStep } from './parked.ts';

const DETACHED = resolve('/', 'deploys', 'detached');
const DIR = claimsDirOf(DETACHED);
const STEP: ParkedStep = {
  v: PARKED_FORMAT,
  id: '20300108-100000-4242',
  team: 'app',
  session: 'alpha',
  what: 'build api',
  log: join(DETACHED, '20300108-100000-4242.log'),
  argv: ['queue', '--detached-run', '20300108-100000-4242', '--session', 'alpha', '--what', 'build api', '--', 'npm', 'run', 'build'],
  cwd: resolve('/', 'work', 'api'),
  env: { PATH: '/usr/bin' },
  parkedAt: '2030-01-08T10:00:00.000Z',
};
const CLAIM: Claim = { v: CLAIM_FORMAT, pid: 4100, version: '0.597.0', script: resolve('/', 'kit', 'dist', 'cli', 'main.js'), claimedAt: '2030-01-08T10:00:02.000Z', step: STEP };
const LATER: Claim = { ...CLAIM, pid: 4200, claimedAt: '2030-01-08T10:01:00.000Z', step: { ...STEP, id: '20300108-100500-4343' } };

describe('the claim', () => {
  it('reads back what it wrote, in the claims folder of the detached folder, named by step and pid', () => {
    assert.deepEqual(parseClaim(formatClaim(CLAIM)), CLAIM);
    assert.equal(claimPathOf(DIR, STEP.id, 4100), join(DETACHED, 'claims', '20300108-100000-4242.4100.claim.json'));
  });

  it('writes the fields of format 1: a field added is a new format (CONTRIBUTING, Stored files)', () => {
    const written: unknown = JSON.parse(formatClaim(CLAIM));
    assert.deepEqual(fieldPaths(written), [
      'claimedAt',
      'pid',
      'script',
      'step.argv[]',
      'step.cwd',
      'step.env.PATH',
      'step.id',
      'step.log',
      'step.parkedAt',
      'step.session',
      'step.team',
      'step.v',
      'step.what',
      'v',
      'version',
    ]);
  });

  it('reads no claim from a torn file, another format, a pid that is no whole number, a missing field or a step that is none', () => {
    assert.equal(parseClaim('{"v":1,'), undefined);
    assert.equal(parseClaim(JSON.stringify({ ...CLAIM, v: 2 })), undefined);
    assert.equal(parseClaim(JSON.stringify({ ...CLAIM, pid: 4.5 })), undefined);
    assert.equal(parseClaim(JSON.stringify({ ...CLAIM, version: undefined })), undefined);
    assert.equal(parseClaim(JSON.stringify({ ...CLAIM, script: undefined })), undefined);
    assert.equal(parseClaim(JSON.stringify({ ...CLAIM, claimedAt: undefined })), undefined);
    assert.equal(parseClaim(JSON.stringify({ ...CLAIM, step: { ...STEP, argv: 'npm' } })), undefined);
  });
});

describe('writing and listing claims', () => {
  it('lists every claim oldest first, with its file', async () => {
    const files = new MemoryFiles();
    const later = await writeClaim(files, DIR, LATER);
    const first = await writeClaim(files, DIR, CLAIM);
    assert.deepEqual(await listClaims(files, DIR), [
      { path: first, claim: CLAIM },
      { path: later, claim: LATER },
    ]);
  });

  it('lists none from a folder that does not exist', async () => {
    assert.deepEqual(await listClaims(new MemoryFiles(), DIR), []);
  });

  it('skips a file that is no claim, and a claim under a name that is not its own, so no adopter removes another pid\'s file', async () => {
    const files = new MemoryFiles();
    await files.write(join(DIR, 'torn.1.claim.json'), '{"v":1,');
    await files.write(claimPathOf(DIR, STEP.id, 9999), formatClaim(CLAIM));
    await files.write(join(DIR, 'notes.txt'), formatClaim(CLAIM));
    assert.deepEqual(await listClaims(files, DIR), []);
  });
});
