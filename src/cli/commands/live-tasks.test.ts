import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ResetStock } from '../../config/types.ts';
import { CliHarness } from '../../testing/cli-harness.ts';
import { openKit } from '../kit.ts';
import { blockStartOf } from './live-tasks.ts';

describe('blockStartOf', () => {
  it("leaves out the lead's resets line when reading the grants throws, and still gives the start (teamrig/teamrig#931)", async () => {
    const harness = new CliHarness();
    const runtime = harness.runtime();
    const kit = await openKit(runtime, 'app');
    if (kit.load.status !== 'loaded') {
      throw new Error('the team config did not load');
    }
    const unreadable: ResetStock = {
      kind: 'fable',
      count: 3,
      expiresUtc: '2030-03-01 08:00',
      get usedUtc(): readonly string[] {
        throw new Error('simulated');
      },
    };
    const config = { ...kit.load.config, budget: { ...kit.load.config.budget, resets: [unreadable] } };

    const start = await blockStartOf(runtime, kit, config, 'lead');

    assert.equal(start.resets, undefined);
    assert.equal(start.at, 'Tue 01-08 10:00 UTC');
  });

  it('gives the REPLIES OWED line of a session owing a reply, none for one owing none, and none for an unreadable file (T5797)', async () => {
    const harness = new CliHarness();
    const runtime = harness.runtime();
    const kit = await openKit(runtime, 'app');
    if (kit.load.status !== 'loaded') {
      throw new Error('the team config did not load');
    }
    const config = kit.load.config;
    const clock = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'alpha', title: 'Thread 9', author: 'stranger', assignedTo: '', since: harness.clock.now() };
    await harness.files.write(kit.paths.replies, JSON.stringify({ v: 2, clocks: [clock] }));

    assert.match((await blockStartOf(runtime, kit, config, 'alpha')).replies ?? '', /^REPLIES OWED 1 \(first due [^)]+\): gh:acme\/web#9;/);
    assert.equal((await blockStartOf(runtime, kit, config, 'bravo')).replies, undefined);

    await harness.files.write(kit.paths.replies, '{ not json');
    const unread = await blockStartOf(runtime, kit, config, 'alpha');
    assert.equal(unread.replies, undefined);
    assert.equal(unread.at, 'Tue 01-08 10:00 UTC', 'the start still comes');
  });
});
