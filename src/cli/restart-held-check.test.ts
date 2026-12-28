import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import type { RestartHold } from '../refresh/helper-hold.ts';
import { RefreshStore } from '../refresh/store.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

/** The harness's clock is 2030-01-08 10:00 UTC. */
const PATHS = { refresh: join(TEAM_HOME, 'state', 'refresh'), handover: join(TEAM_HOME, 'handover') };
const AT = '2030-01-08T07:55:00.000Z';
const ROLES = TEAM['roles'];
/** Who runs `check`: the holder of the team's lead role. */
const LEAD = isRecord(ROLES) ? stringField(ROLES, 'lead') : undefined;
/** The session whose restart its helpers hold. */
const HELD = 'bravo';
const HELPERS = { since: Date.parse('2030-01-08T08:00:00.000Z'), why: '1 agent of this session still live: Explore idle "Map the pages"' };
const HOLD: RestartHold = { at: AT, hostSession: 'c-bravo', aliveUntil: '2030-01-08T10:20:00.000Z', helpers: HELPERS, toldOf: HELPERS.since };
const LINE = `RESTART-HELD app/${HELD}'s refresh is held since 08:00 UTC, past refresh.helperHoldMaxMinutes (120 min): ${HELPERS.why}; stop them in its tab, or type /clear there, which ends them`;

/** A team whose `HELD` waits for its restart under `hold`; `refresh` is its config's. */
async function heldTeam(hold: RestartHold = HOLD, refresh: JsonRecord = {}): Promise<{ kit: CliHarness; store: RefreshStore }> {
  const kit = new CliHarness({ ...TEAM, refresh: { autoRestart: true, ...refresh } });
  const store = new RefreshStore(kit.files, PATHS);
  await store.setRestart(HELD, { phase: 'pending', at: AT, pid: 4242, hostSession: 'c-bravo', transcript: null, cwd: null, supervised: false, effort: null });
  await store.setHold(HELD, hold);
  kit.sessionProcesses.add({ pid: 4242, parentPid: 4000, name: 'claude.exe', commandLine: 'claude --resume c-bravo' });
  return { kit, store };
}

async function heldLines(kit: CliHarness, args: readonly string[] = ['--all']): Promise<string[]> {
  const result = await kit.run(['check', ...args], { env: { TEAMRIG_SESSION: LEAD } });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('RESTART-HELD')).map((line) => line.trim());
}

describe('RESTART-HELD (#2896)', () => {
  it('names a session its helpers hold past the cap, with since when and who, whichever way the team chose', async () => {
    assert.deepEqual(await heldLines((await heldTeam()).kit), [LINE]);
    assert.deepEqual(await heldLines((await heldTeam()).kit, []), [LINE], 'the short form');
    const [clears] = await heldLines((await heldTeam(HOLD, { helperHoldAction: 'clear' })).kit);
    assert.match(clears ?? '', /; its next ask runs \/clear, which ends them$/);
  });

  it('names none before the cap, with the cap off, or while something else holds the restart', async () => {
    assert.deepEqual(await heldLines((await heldTeam({ ...HOLD, helpers: { ...HELPERS, since: HELPERS.since + 1 } })).kit), []);
    assert.deepEqual(await heldLines((await heldTeam(HOLD, { helperHoldMaxMinutes: 0 })).kit), []);
    assert.deepEqual(await heldLines((await heldTeam({ ...HOLD, helpers: null })).kit), []);
  });

  it('names none once the hold no longer stands: the session ended, its restart died, or the request is gone or another', async () => {
    const ended = await heldTeam();
    ended.kit.sessionProcesses.exit(4242);
    assert.deepEqual(await heldLines(ended.kit), []);
    assert.deepEqual(await heldLines((await heldTeam({ ...HOLD, aliveUntil: '2030-01-08T10:00:00.000Z' })).kit), []);
    assert.deepEqual(await heldLines((await heldTeam({ ...HOLD, at: '2030-01-08T06:00:00.000Z' })).kit), []);
    const cancelled = await heldTeam();
    await cancelled.store.clearRestart(HELD);
    assert.deepEqual(await heldLines(cancelled.kit), []);
  });

  it('masks what looks like a secret in a description', async () => {
    const token = ['xoxb', '-', '1'.repeat(12), '-abc'].join('');
    const [line] = await heldLines((await heldTeam({ ...HOLD, helpers: { ...HELPERS, why: `Explore running "try ${token}"` } })).kit);
    assert.equal(line?.includes(token), false);
    assert.match(line ?? '', /Explore running/);
  });

  it("is in the guide's check flags", () => {
    const guide = readFileSync(new URL('../../plugins/teamrig/skills/teamrig-guide/tasks.md', import.meta.url), 'utf8').replaceAll(/\s+/g, ' ');
    for (const words of ['RESTART-HELD', 'refresh.helperHoldMaxMinutes', "on that session's `check` and its leader's"]) {
      assert.ok(guide.includes(words), words);
    }
  });
});
