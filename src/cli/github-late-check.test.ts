import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatClocks, type Clock } from '../sync/clock.ts';
import { MS_PER_HOUR } from '../core/time.ts';
import { CliHarness, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const AS_ALPHA: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' } };
const AS_LEAD: RunOptions = { env: { TEAMRIG_SESSION: 'lead' } };
const CLOCKS = join(TEAM_HOME, 'state', 'replies.json');

function clocks(...list: readonly Clock[]): string {
  return formatClocks(new Map(list.map((clock) => [clock.ref, clock])));
}

async function lateRows(kit: CliHarness): Promise<string[]> {
  const result = await kit.run(['check', '--all'], AS_LEAD);
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => line.includes('the response clock'));
}

describe('check GH-LATE (T3028)', () => {
  /** `web` is no session of TEAM: the lead is told at the target. */
  const bug = (since: number, owner = 'web'): Clock => ({
    tracker: 'github',
    repo: 'acme/web',
    ref: 'gh:acme/web#9',
    kind: 'bug',
    owner,
    title: 'Crash',
    author: 'ada',
    contributor: false,
    assignedTo: '',
    since,
    remindedAt: undefined,
    toldAt: undefined,
    leadAtTarget: false,
  });

  it('flags a thread past its target for the lead, not one inside it, nor with no clocks file', async () => {
    const kit = new CliHarness(TEAM);
    assert.deepEqual(await lateRows(kit), []);
    const now = kit.clock.now();
    await kit.files.write(CLOCKS, clocks(bug(now - 24 * MS_PER_HOUR + 1), { ...bug(now - 4 * MS_PER_HOUR), ref: 'gh:acme/web#2', kind: 'security', owner: 'lead' }));
    const rows = await lateRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /GH-LATE gh:acme\/web#2 \(security, lead\) has waited 4 h for an answer of ours since .+, past its 4 h target: have lead answer it in its thread/);
  });

  it("leaves a session owner's thread to its owner a second window, as long as the target and at most 24 h (#1507)", async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    const security = { ...bug(now - 8 * MS_PER_HOUR + 1, 'alpha'), ref: 'gh:acme/web#2', kind: 'security' as const, toldAt: now - 4 * MS_PER_HOUR + 1 };
    const feature = { ...bug(now - 96 * MS_PER_HOUR, 'bravo'), ref: 'gh:acme/web#3', kind: 'feature' as const, toldAt: now - 24 * MS_PER_HOUR };
    await kit.files.write(CLOCKS, clocks(bug(now - 47 * MS_PER_HOUR, 'alpha'), security, feature));
    const rows = await lateRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /GH-LATE gh:acme\/web#3 \(feature, bravo\) has waited 96 h for an answer of ours since .+, past its 72 h target; bravo was told at .+: have bravo answer it in its thread/);
  });

  it('leaves a wait assigned to a session to that session a second window, its routed owner off the team (#1507)', async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    await kit.files.write(CLOCKS, clocks({ ...bug(now - 47 * MS_PER_HOUR), assignedTo: 'alpha', toldAt: now - 23 * MS_PER_HOUR }));
    assert.deepEqual(await lateRows(kit), [], "the assigned session's window first");
    kit.clock.advance(MS_PER_HOUR);
    const rows = await lateRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /GH-LATE gh:acme\/web#9 \(bug, alpha\) has waited 48 h for an answer of ours since .+, past its 24 h target; alpha was told at .+: have alpha answer it in its thread/);
  });

  it('times each thread by the team\'s [replies.targetHours], not a fixed 24 h for a bug (T5796)', async () => {
    const kit = new CliHarness({ ...TEAM, replies: { targetHours: { bug: 48 } } });
    const now = kit.clock.now();
    await kit.files.write(CLOCKS, clocks(bug(now - 25 * MS_PER_HOUR)));
    assert.deepEqual(await lateRows(kit), []);
    await kit.files.write(CLOCKS, clocks(bug(now - 48 * MS_PER_HOUR)));
    const rows = await lateRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /past its 48 h target/);
  });

  it("reads the clocks file an older teamrig kept in GitHub's folder while no replies file is written (T5796)", async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    const older = join(TEAM_HOME, 'state', 'connectors', 'github', 'clocks.json');
    await kit.files.write(older, JSON.stringify({ v: 1, clocks: [{ repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'alpha', since: now - 25 * MS_PER_HOUR }] }));
    assert.equal((await lateRows(kit)).length, 1);
    await kit.files.write(CLOCKS, clocks());
    assert.deepEqual(await lateRows(kit), [], 'once the replies file exists, the older one is not read');
  });

  it('tells the lead once a wait, and again for a fresh wait', async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    const told = async (): Promise<number> => {
      assert.equal((await kit.run(['start'], AS_ALPHA)).code, EXIT.ok);
      const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
      return inbox.split('\n').filter((line) => line.includes('GH-LATE gh:acme/web#9')).length;
    };
    await kit.files.write(CLOCKS, clocks(bug(now - 25 * MS_PER_HOUR)));
    assert.equal(await told(), 1);
    assert.equal(await told(), 1);
    await kit.files.write(CLOCKS, clocks(bug(now - 24 * MS_PER_HOUR)));
    assert.equal(await told(), 2);
  });

  it('flags 50 late threads as one GH-LATE with their count, told again only when a newer wait goes late (#1475)', async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    const late = (n: number, hours: number): Clock => ({ ...bug(now - hours * MS_PER_HOUR), ref: `gh:acme/web#${n}` });
    const fifty = Array.from({ length: 50 }, (_, index) => late(index + 1, 80 - index));
    await kit.files.write(CLOCKS, clocks(...fifty));
    const rows = await lateRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /GH-LATE 50 threads waited past their answer target for an answer of ours, oldest first: gh:acme\/web#1 \(bug, web, 80 h\), gh:acme\/web#2 \(bug, web, 79 h\), gh:acme\/web#3 \(bug, web, 78 h\) and 47 more: have their owners answer them in their threads/);
    const told = async (): Promise<number> => {
      assert.equal((await kit.run(['start'], AS_ALPHA)).code, EXIT.ok);
      const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
      return inbox.split('\n').filter((line) => line.includes('GH-LATE ')).length;
    };
    assert.equal(await told(), 1);
    assert.equal(await told(), 1);
    await kit.files.write(CLOCKS, clocks(...fifty.slice(1)));
    assert.equal(await told(), 1, 'an older one answered: no new line');
    await kit.files.write(CLOCKS, clocks(...fifty.slice(1, 49)));
    assert.equal(await told(), 1, 'the newest one answered: no new line');
    await kit.files.write(CLOCKS, clocks(...fifty.slice(1, 48)));
    assert.equal(await told(), 1, 'the next newest answered too: still no new line');
    await kit.files.write(CLOCKS, clocks(...fifty.slice(1, 48), late(51, 25)));
    assert.equal(await told(), 2, 'a newer wait went late: told again');
    await kit.files.write(CLOCKS, clocks(...fifty.slice(1, 48)));
    assert.equal(await told(), 2, 'that newer one answered: no new line');
  });

  it("tells the lead again when a session owner's thread comes to it after a newer target already did (#1507)", async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    const told = async (): Promise<number> => {
      assert.equal((await kit.run(['start'], AS_ALPHA)).code, EXIT.ok);
      const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
      return inbox.split('\n').filter((line) => line.includes('GH-LATE ')).length;
    };
    // alpha's bug passed its target 20 h ago and alpha was told then; the lead's own bug passed its target 10 h ago.
    const alphas = { ...bug(now - 44 * MS_PER_HOUR, 'alpha'), ref: 'gh:acme/web#7', toldAt: now - 20 * MS_PER_HOUR };
    const leads = { ...bug(now - 34 * MS_PER_HOUR, 'lead'), ref: 'gh:acme/web#8' };
    await kit.files.write(CLOCKS, clocks(alphas, leads));
    assert.equal(await told(), 1);
    kit.clock.advance(4 * MS_PER_HOUR);
    assert.equal(await told(), 2, "alpha's window ended after the lead's thread went late: told again");
  });

  it('tells a late thread again once every earlier late thread was answered hours before (#1475)', async () => {
    const kit = new CliHarness(TEAM);
    const now = kit.clock.now();
    const told = async (): Promise<number> => {
      assert.equal((await kit.run(['start'], AS_ALPHA)).code, EXIT.ok);
      const inbox = (await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'lead.md'))) ?? '';
      return inbox.split('\n').filter((line) => line.includes('GH-LATE ')).length;
    };
    await kit.files.write(CLOCKS, clocks({ ...bug(now - 30 * MS_PER_HOUR), ref: 'gh:acme/web#5' }));
    assert.equal(await told(), 1);
    await kit.files.write(CLOCKS, clocks());
    assert.equal(await told(), 1);
    kit.clock.advance(3 * MS_PER_HOUR);
    await kit.files.write(CLOCKS, clocks({ ...bug(now - 40 * MS_PER_HOUR), ref: 'gh:acme/web#6' }));
    assert.equal(await told(), 2, 'an older wait late in a newly watched repo, nothing late before it for hours: told');
  });
});
