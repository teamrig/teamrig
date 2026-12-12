import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatConfig } from '../config/load.ts';
import { TEAM } from '../testing/cli-harness.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { openKit, type Kit } from './kit.ts';
import { lineAdmissionOf, lineConfigOf } from './line-admission.ts';
import type { CliHarness } from '../testing/cli-harness.ts';
import type { KitConfig } from '../config/types.ts';

/** The tree with its root `app` capping the host's heavy steps at 10; no sub-team sets a cap of its own. */
function rootCappedAt10(): Promise<CliHarness> {
  return treeHarness({ delivery: { queue: { maxHeavyParallel: 10 } } });
}

async function opened(kit: CliHarness, team: string): Promise<{ kit: Kit; config: KitConfig }> {
  const found = await openKit(kit.runtime(), team);
  if (found.load.status !== 'loaded') {
    throw new Error(`${team} did not load`);
  }
  return { kit: found, config: found.load.config };
}

describe('lineConfigOf (T3046)', () => {
  it("gives a sub-team the root's admission keys, as both wait on the one host lock", async () => {
    const kit = await rootCappedAt10();
    const web = await opened(kit, 'web');
    assert.equal(web.config.delivery.queue.maxHeavyParallel, 2);
    assert.equal((await lineConfigOf(kit.runtime(), web.kit))?.delivery.queue.maxHeavyParallel, 10);
  });

  it("gives a team two levels down the root's keys over its parent's", async () => {
    const kit = await rootCappedAt10();
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], delivery: { queue: { maxHeavyParallel: 4 } } }));
    const ui = await opened(kit, 'ui');
    assert.equal((await lineConfigOf(kit.runtime(), ui.kit))?.delivery.queue.maxHeavyParallel, 10);
  });

  it('gives the root its own keys', async () => {
    const kit = await rootCappedAt10();
    const app = await opened(kit, 'app');
    assert.equal((await lineConfigOf(kit.runtime(), app.kit))?.delivery.queue.maxHeavyParallel, 10);
  });

  it('gives a sub-team with a host lock of its own its own keys, as the root does not wait on that lock', async () => {
    const kit = await rootCappedAt10();
    await kit.files.write(teamConfigOf('ops'), formatConfig({ ...SUB_TEAMS['ops'], delivery: { queue: { lockPath: 'state/own.lock', maxHeavyParallel: 3 } } }));
    const ops = await opened(kit, 'ops');
    assert.equal((await lineConfigOf(kit.runtime(), ops.kit))?.delivery.queue.maxHeavyParallel, 3);
  });

  it("is undefined while the root's config does not load, and while the team's own does not", async () => {
    const kit = await rootCappedAt10();
    const web = await opened(kit, 'web');
    await kit.files.write(teamConfigOf('app'), '{ not json');
    assert.equal(await lineConfigOf(kit.runtime(), web.kit), undefined);
    await kit.files.write(teamConfigOf('app'), formatConfig({ ...TEAM, team: { id: 'app' } }));
    await kit.files.write(teamConfigOf('web'), '{ not json');
    assert.equal(await lineConfigOf(kit.runtime(), web.kit), undefined);
  });
});

describe('lineAdmissionOf (T3046)', () => {
  it("orders a waiting sub-team step by the root's cap as each look reads it, keeping the last read while the root's config is mid-edit", async () => {
    const kit = await rootCappedAt10();
    const web = await opened(kit, 'web');
    const source = lineAdmissionOf(kit.runtime(), web.kit, web.config);
    assert.equal((await source.rules()).maxHeavyParallel, 10);
    await kit.files.write(teamConfigOf('app'), formatConfig({ ...TEAM, team: { id: 'app' }, delivery: { queue: { maxHeavyParallel: 6 } } }));
    assert.equal((await source.rules()).maxHeavyParallel, 6);
    await kit.files.write(teamConfigOf('app'), '{ not json');
    assert.equal((await source.rules()).maxHeavyParallel, 6);
  });
});
