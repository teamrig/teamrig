import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import { TimeZone } from '../core/zone.ts';
import type { LockWait, LockWaiter } from '../delivery/host-lock.ts';
import { waitToastPath } from '../delivery/wait-toast.ts';
import { TEAM, type CliHarness } from '../testing/cli-harness.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { openKit } from './kit.ts';
import { waitNoticeOf, waitNoticeText } from './wait-notice.ts';

const LOCK = '/locks/host.lock';
const HOLDER: LockWait = { kind: 'unknown' };
const START = Date.parse('2030-01-08T10:00:00Z');

function waiter(session: string, purpose: string, arrivedAt: string): LockWaiter {
  return { id: session, pid: 1, session, purpose, arrivedAt, expiresAt: '2030-01-08T20:00:00Z' };
}

const ALPHA = waiter('alpha', 'T1 tests', '2030-01-08T10:00:00Z');
const BRAVO = waiter('bravo', 'T2 push', '2030-01-08T09:00:00Z');

function toastKeys(waitToast: JsonRecord): JsonRecord {
  return { delivery: { queue: { waitToast } } };
}

async function writeRoot(kit: CliHarness, keys: JsonRecord): Promise<void> {
  await kit.files.write(teamConfigOf('app'), formatConfig({ ...TEAM, team: { id: 'app' }, ...keys }));
}

/** A step of `team` waiting since the harness's start, and the notices its looks show. */
async function waiting(kit: CliHarness, team: string) {
  const processes = new FakeProcesses();
  const runtime = { ...kit.runtime(), processes, platform: 'linux' as const };
  const opened = await openKit(runtime, team);
  if (opened.load.status !== 'loaded') {
    throw new Error(`${team} did not load`);
  }
  const notice = waitNoticeOf(runtime, opened, opened.load.config, LOCK, TimeZone.UTC);
  return {
    /** Looks once, `minutes` after the last look; the notices shown so far. */
    async lookAfter(minutes: number, line: readonly LockWaiter[] = [ALPHA]): Promise<number> {
      kit.clock.advance(minutes * MS_PER_MINUTE);
      await notice.look({ holder: HOLDER, since: START, line: async () => [...line] });
      return processes.hidden.length;
    },
    processes,
  };
}

describe('waitNoticeText (T4594)', () => {
  it('names the step that waits longest, wherever it stands in the line, and the two commands', () => {
    assert.deepEqual(waitNoticeText([ALPHA, BRAVO], HOLDER, START + 5 * MS_PER_MINUTE, TimeZone.UTC), {
      title: 'teamrig: 2 steps wait for this machine',
      text: 'Longest: bravo (T2 push), 1h05m. See the line: teamrig pipeline. Take a step out: teamrig withdraw --session bravo --what "<text>". Waiting on a writer that has not finished writing',
    });
  });

  it('counts one step as one, and cuts a long purpose', () => {
    const notice = waitNoticeText([waiter('alpha', 'x'.repeat(200), ALPHA.arrivedAt)], HOLDER, START, TimeZone.UTC);
    assert.equal(notice?.title, 'teamrig: 1 step waits for this machine');
    assert.match(notice?.text ?? '', /^Longest: alpha \(x{57}\.\.\.\), 0m\. /);
  });

  it('says nothing of an empty line', () => {
    assert.equal(waitNoticeText([], HOLDER, START, TimeZone.UTC), undefined);
  });
});

describe('waitNoticeOf (T4594)', () => {
  it('shows a notice once the step has waited afterMinutes, then one each everyMinutes', async () => {
    const step = await waiting(await treeHarness(toastKeys({ afterMinutes: 10, everyMinutes: 15 })), 'app');
    assert.equal(await step.lookAfter(9), 0);
    assert.equal(await step.lookAfter(1), 1);
    assert.equal(await step.lookAfter(14), 1);
    assert.equal(await step.lookAfter(1), 2);
    assert.equal(step.processes.hidden[0]?.command, 'notify-send');
  });

  it('shows one notice for many waiting steps', async () => {
    const kit = await treeHarness(toastKeys({ afterMinutes: 10, everyMinutes: 15 }));
    const first = await waiting(kit, 'app');
    const second = await waiting(kit, 'web');
    assert.equal(await first.lookAfter(10), 1);
    assert.equal(await second.lookAfter(0), 0);
  });

  it('stops for a step already waiting once the toast is turned off, and keeps the last read while the config is mid-edit', async () => {
    const kit = await treeHarness(toastKeys({ afterMinutes: 10, everyMinutes: 15 }));
    const step = await waiting(kit, 'app');
    assert.equal(await step.lookAfter(10), 1);
    await kit.files.write(teamConfigOf('app'), '{ not json');
    assert.equal(await step.lookAfter(15), 2);
    await writeRoot(kit, toastKeys({ afterMinutes: 10, everyMinutes: 0 }));
    assert.equal(await step.lookAfter(15), 2);
  });

  it("goes by the root's keys for a sub-team's step, as both wait in the one line", async () => {
    const step = await waiting(await treeHarness(toastKeys({ afterMinutes: 10, everyMinutes: 0 })), 'web');
    assert.equal(await step.lookAfter(60), 0);
  });

  it('keeps the last toast beside the host lock', async () => {
    const kit = await treeHarness(toastKeys({ afterMinutes: 10, everyMinutes: 15 }));
    await (await waiting(kit, 'app')).lookAfter(10);
    assert.equal(kit.files.get(waitToastPath(LOCK)), `{"at":${START + 10 * MS_PER_MINUTE}}\n`);
  });
});
