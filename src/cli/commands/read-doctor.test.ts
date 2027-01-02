import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { DOCTOR_VALID_MS, INTERFACE_VERSION } from '../../interface/index.ts';
import { CliHarness, SET_UP_TEAM, TEAM, type RunOptions } from '../../testing/cli-harness.ts';
import { probeOf } from '../../testing/fake-checkout.ts';
import { rowsOf, served } from '../../testing/read-answers.ts';

/** The quiet host runs the CLI from /opt/teamrig/dist/cli/main.js, so its shim is /opt/teamrig/bin/teamrig. */
const SHIM = '/opt/teamrig/bin/teamrig';
const INSTALLED: RunOptions = { env: { PATH: '/usr/bin:/opt/teamrig/bin' }, probe: probeOf(SHIM) };
const READ_DOCTOR = ['read', 'doctor', '--json'] as const;

/** Each served check as its id and its state's kind, in the served order. */
function checksOf(answer: JsonRecord, key: 'install' | 'setup'): unknown[][] {
  return rowsOf(answer, key).map((check) => [check['id'], isRecord(check['state']) ? check['state']['kind'] : undefined]);
}

/** The finding count the `DOCTOR` line of `teamrig doctor` prints for the same team. */
async function printedFindings(kit: CliHarness, options: RunOptions): Promise<number> {
  const line = (await kit.run(['doctor'], options)).stdout.find((text) => text.startsWith('DOCTOR '));
  const count = /^DOCTOR (\d+) finding/.exec(line ?? '')?.[1];
  return count === undefined ? 0 : Number(count);
}

describe('teamrig read doctor (T6425)', () => {
  it('answers one JSON line with the envelope, the install and setup checks and the findings doctor prints', async () => {
    const kit = new CliHarness(SET_UP_TEAM);
    await kit.openedOnce(['lead', 'alpha', 'bravo']);
    const answer = served(await kit.run(READ_DOCTOR, INSTALLED));
    assert.deepEqual([answer['interface'], answer['document'], answer['problems'], answer['cuts'], answer['team']], [INTERFACE_VERSION, 'doctor', [], [], 'app']);
    assert.deepEqual(checksOf(answer, 'install'), [
      ['node', 'ok'],
      ['git', 'ok'],
      ['cli', 'ok'],
      ['team', 'ok'],
    ]);
    assert.equal(rowsOf(answer, 'setup').length, 4);
    assert.equal(rowsOf(answer, 'findings').length, await printedFindings(kit, INSTALLED));
    const at = Date.parse(String(answer['at']));
    assert.deepEqual([at, Date.parse(String(answer['validUntil'])) - at], [kit.clock.now(), DOCTOR_VALID_MS]);
  });

  it('serves a missing check with its fix', async () => {
    const answer = served(await new CliHarness(TEAM).run(READ_DOCTOR, { env: { PATH: '/usr/bin' } }));
    const cli = rowsOf(answer, 'install').find((check) => check['id'] === 'cli');
    assert.deepEqual(cli?.['state'], {
      kind: 'missing',
      detail: 'no teamrig on PATH',
      fix: "start a new session of a host with the teamrig plugin enabled; a session start adds only the default kit home's folder to your PATH, so for a terminal of your own follow teamrig doctor's cli-path finding",
    });
  });

  it('shows the user home as ~ in a check that names a place under it', async () => {
    const answer = served(await new CliHarness(TEAM).run(READ_DOCTOR, { ...INSTALLED, userHome: '/opt/teamrig' }));
    const cli = rowsOf(answer, 'install').find((check) => check['id'] === 'cli');
    assert.deepEqual(cli?.['state'], { kind: 'ok', detail: '~/bin/teamrig' });
  });

  it('with no team found, answers the install checks alone, team null', async () => {
    const answer = served(await new CliHarness(TEAM, null).run(READ_DOCTOR, INSTALLED));
    assert.deepEqual([answer['team'], answer['setup'], answer['findings'], answer['problems']], [null, [], [], []]);
    assert.deepEqual(checksOf(answer, 'install'), [
      ['node', 'ok'],
      ['git', 'ok'],
      ['cli', 'ok'],
      ['team', 'missing'],
    ]);
  });

  it('answers unchanged to the revision it handed out while nothing it probes moved', async () => {
    const kit = new CliHarness(TEAM);
    const first = served(await kit.run(READ_DOCTOR, INSTALLED));
    const again = served(await kit.run([...READ_DOCTOR, '--unless', `doctor=${String(first['revision'])}`], INSTALLED));
    assert.deepEqual(again, { interface: INTERFACE_VERSION, document: 'doctor', revision: first['revision'], unchanged: true });
  });

  it('answers changed once a probe finds otherwise', async () => {
    const kit = new CliHarness(TEAM);
    const first = served(await kit.run(READ_DOCTOR, INSTALLED));
    const again = served(await kit.run([...READ_DOCTOR, '--unless', `doctor=${String(first['revision'])}`], { env: { PATH: '/usr/bin' } }));
    assert.notEqual(again['revision'], first['revision']);
    assert.equal(again['unchanged'], undefined);
  });
});
