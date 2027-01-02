import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { homeCloseOf, sessionLogLine } from '../sessions/log.ts';
import { formatTabNeed, type TabNeed } from '../tabs/need.ts';
import { testConfig } from '../testing/config.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { closedSinceOf, hintDayOf, openTabsOf } from './hint-facts.ts';

const PATHS = { tabs: '/team/state/tabs', tabAsks: '/team/state/tab-asks.stamp' };

function tab(session: string, pid: number | null): TabNeed {
  return { session, state: 'ready', kind: null, text: null, task: null, pid, since: '2030-01-07T09:00:00.000Z' };
}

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
