import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { HIDDEN_START_FORMAT, hiddenStartsDir } from '../open/hidden-starts.ts';
import { CliHarness, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { HIDDEN_START_LOST_MS } from './hidden-start-check.ts';
import { EXIT } from './runtime.ts';

const DIR = hiddenStartsDir(KIT);

/** Leaves the record of a start that began `agoMs` before now; when it began. */
async function leaveRecord(kit: CliHarness, agoMs: number): Promise<string> {
  const at = new Date(kit.clock.now() - agoMs).toISOString();
  await kit.files.write(join(DIR, 'one.json'), `${JSON.stringify({ v: HIDDEN_START_FORMAT, at, what: 'teamrig restart alpha' })}\n`);
  return at;
}

/** The lead's check rows from the hidden start records. */
async function startRows(kit: CliHarness): Promise<string[]> {
  const result = await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('the hidden start records'));
}

describe('check START-LOST (T7981)', () => {
  it('names a start whose record was left behind, when it was and what to do', async () => {
    const kit = new CliHarness(TEAM);
    const at = await leaveRecord(kit, HIDDEN_START_LOST_MS + 1);
    assert.deepEqual(await startRows(kit), [
      `from the hidden start records in ${DIR}: START-LOST teamrig restart alpha, to start with no window at ${at}, may not have run: ` +
        'what started it was ended first. Check that its work was done, run it again if not, then delete one.json there',
    ]);
  });

  it('says nothing of a start that may still be under way, or with no record', async () => {
    const kit = new CliHarness(TEAM);
    assert.deepEqual(await startRows(kit), []);
    await leaveRecord(kit, HIDDEN_START_LOST_MS);
    assert.deepEqual(await startRows(kit), []);
  });

  it("tells the lead once from any session's start, while the record stays", async () => {
    const kit = new CliHarness(TEAM);
    await leaveRecord(kit, HIDDEN_START_LOST_MS + 1);
    for (let run = 0; run < 2; run += 1) {
      assert.equal((await kit.run(['start'], { env: { TEAMRIG_SESSION: 'alpha' } })).code, EXIT.ok);
    }
    const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
    assert.equal(inbox.split('\n').filter((line) => line.includes('START-LOST teamrig restart alpha')).length, 1, inbox);
  });
});
