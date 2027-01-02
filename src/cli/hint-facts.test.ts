import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../core/guards.ts';
import { homeCloseOf, sessionLogLine } from '../sessions/log.ts';
import { formatTabNeed, type TabNeed } from '../tabs/need.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { testConfig } from '../testing/config.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { closedSinceOf, hintDayOf, openTabsOf, readHintFacts, type HintFacts, type HintReads } from './hint-facts.ts';
import { EXIT } from './runtime.ts';

const PATHS = { tabs: '/team/state/tabs', tabAsks: '/team/state/tab-asks.stamp' };

function tab(session: string, pid: number | null): TabNeed {
  return { session, state: 'ready', kind: null, text: null, task: null, pid, since: '2030-01-07T09:00:00.000Z' };
}

describe('readHintFacts: a read that fails (T4584)', () => {
  const FACTS: HintFacts = { openTabs: [tab('alpha', 7100)], day: { allowancePct: 9, plannedPct: 14 }, namesWindows: true, closedSince: new Map([['alpha', 1]]) };
  const READS: HintReads = {
    openTabs: async () => FACTS.openTabs,
    day: async () => FACTS.day,
    namesWindows: async () => FACTS.namesWindows,
    closedSince: async () => FACTS.closedSince,
  };
  const fails = async (): Promise<never> => {
    throw systemError('EACCES');
  };
  const read = async (overrides: Partial<HintReads>): Promise<{ facts: HintFacts; lines: string[] }> => {
    const lines: string[] = [];
    const facts = await readHintFacts({ ...READS, ...overrides }, (line) => lines.push(line));
    return { facts, lines };
  };
  const leftOut = (what: string): string => `WARN ${what} could not be read, so the OFF-HELPS hints that need it are left out: EACCES: simulated`;

  it('gives every fact and says nothing while each read works', async () => {
    assert.deepEqual(await read({}), { facts: FACTS, lines: [] });
  });

  it('leaves out the one fact, keeps the others, and says so in one line', async () => {
    assert.deepEqual(await read({ openTabs: fails }), { facts: { ...FACTS, openTabs: undefined }, lines: [leftOut("the list of the team's open tabs")] });
    assert.deepEqual(await read({ day: fails }), { facts: { ...FACTS, day: undefined }, lines: [leftOut("the account's week")] });
    assert.deepEqual(await read({ namesWindows: fails }), { facts: { ...FACTS, namesWindows: false }, lines: [leftOut('what the terminal can do')] });
    assert.deepEqual(await read({ closedSince: fails }), { facts: { ...FACTS, closedSince: new Map() }, lines: [leftOut('the session log')] });
  });
});

describe('teamrig check and start with a hint read that fails (T4584)', () => {
  const LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
  const LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');

  for (const command of ['check', 'start']) {
    it(`${command} still reports, and names the read in one line`, async () => {
      const team: JsonRecord = { ...TEAM, wake: { enabled: true } };
      const kit = new CliHarness(team);
      const files = new FaultyFiles(kit.files).fail('read', LOG, systemError('EACCES'));
      const result = await kit.run([command], { ...LEAD, files });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.notEqual(result.stdout.length, 0);
      assert.deepEqual(
        result.stderr.filter((line) => line.includes('OFF-HELPS')),
        ['WARN the session log could not be read, so the OFF-HELPS hints that need it are left out: EACCES: simulated'],
      );
    });
  }
});

describe('openTabsOf (T4584)', () => {
  it('keeps the tabs whose process runs, and leaves out a killed tab and one with no process known', async () => {
    const files = new MemoryFiles();
    for (const need of [tab('alpha', 7100), tab('bravo', 7200), tab('charlie', null)]) {
      await files.write(`${PATHS.tabs}/${need.session}.json`, formatTabNeed(need));
    }
    const open = await openTabsOf({ files, sessionProcesses: { alive: (pid) => pid === 7100 } }, PATHS);
    assert.deepEqual(open, [tab('alpha', 7100)]);
  });
});

describe('hintDayOf (T4584)', () => {
  const on = testConfig({ budget: { enabled: true } });

  it("gives the account's day, and nothing while a reading lacks either part", async () => {
    assert.deepEqual(await hintDayOf(on, async () => ({ allowancePct: 9, plannedPct: 14 })), { allowancePct: 9, plannedPct: 14 });
    assert.equal(await hintDayOf(on, async () => ({ allowancePct: undefined, plannedPct: 14 })), undefined);
    assert.equal(await hintDayOf(on, async () => ({ allowancePct: 9, plannedPct: undefined })), undefined);
  });

  it('reads no week with the budget off or the pause on', async () => {
    const unread = async (): Promise<never> => assert.fail('the week was read');
    assert.equal(await hintDayOf(testConfig(), unread), undefined);
    assert.equal(await hintDayOf(testConfig({ budget: { enabled: true, pauseByPriority: true } }), unread), undefined);
  });
});

describe('closedSinceOf (T4584)', () => {
  const LOG = '/team/state/session-log.jsonl';
  const CLOSED_AT = '2030-01-07T08:00:00.000Z';

  it("gives the close of each of the team's closed sessions, and nothing for one never closed or off the team", async () => {
    const files = new MemoryFiles();
    await files.write(LOG, [homeCloseOf('alpha', 'lead', CLOSED_AT), homeCloseOf('gone', 'lead', CLOSED_AT)].map(sessionLogLine).join(''));
    assert.deepEqual([...(await closedSinceOf(files, LOG, testConfig()))], [['alpha', Date.parse(CLOSED_AT)]]);
  });

  it('reads no log with the reopen on or the wakes off', async () => {
    const unread = { read: async (): Promise<never> => assert.fail('the log was read'), append: async (): Promise<void> => undefined };
    assert.equal((await closedSinceOf(unread, LOG, testConfig({ open: { idle: { reopenForDueToday: true } } }))).size, 0);
    assert.equal((await closedSinceOf(unread, LOG, testConfig({ wake: { enabled: false } }))).size, 0);
  });
});
