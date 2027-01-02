import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Files } from '../core/files.ts';
import { FollowTold } from '../delivery/follow-told.ts';
import type { FollowWaiter } from '../delivery/follow-waits.ts';
import type { PendingFollow } from '../delivery/follows.ts';
import { deliveryPlaces } from '../delivery/places.ts';
import { JsonlEventLog } from '../register/store.ts';
import { CLI_PID, CliHarness, TEAM_HOME, TEAM_ID } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { WakeAsks } from '../wake/asks.ts';
import { followWaitsOf } from './delivery-ports.ts';
import { alertFollowWaits, forgetLandedFollows, type FollowAlertContext } from './follow-alert.ts';
import { openKit } from './kit.ts';

const LEAD_INBOX = join(TEAM_HOME, 'state', 'inbox', 'lead.md');
const MINUTE = 60_000;
/** The harness's clock. */
const START = Date.parse('2030-01-08T10:00:00Z');
const OWNED: PendingFollow = { id: 'T1', status: 'in-progress', owner: 'bravo' };
/** Its owner left the team, so no session lands it. */
const UNOWNED: PendingFollow = { ...OWNED, owner: 'gone' };

/** A `team` of null is an older teamrig's record, which names none. */
type Waiting = Partial<Pick<FollowWaiter, 'session' | 'follows'>> & { readonly team?: string | null; readonly minutes?: number };

let records = 0;

/** A team whose CLI process runs, so the waiting steps it records count as live. */
function harness(): CliHarness {
  const kit = new CliHarness();
  kit.sessionProcesses.add({ pid: CLI_PID, parentPid: 1, name: 'node.exe', commandLine: 'node' });
  return kit;
}

/** The alert's context for a step of `session`, and what its log says. */
async function contextOf(kit: CliHarness, session = 'alpha', files: Files = kit.files): Promise<{ readonly context: FollowAlertContext; readonly said: string[] }> {
  const runtime = kit.runtime({ files });
  const team = await openKit(runtime, TEAM_ID);
  assert.ok(team.load.status === 'loaded');
  const config = team.load.config;
  const places = deliveryPlaces(config.delivery, team.paths);
  const said: string[] = [];
  const context: FollowAlertContext = {
    runtime,
    kit: team,
    config,
    say: (text) => said.push(text),
    session,
    waits: followWaitsOf(runtime, places.hostLock),
    told: new FollowTold(files, places.followTold),
    register: new JsonlEventLog(files, team.paths.events),
  };
  return { context, said };
}

/** Records a step that has waited `minutes`, by default alpha's on T1 for two hours. */
async function waiting(kit: CliHarness, step: Waiting = {}): Promise<void> {
  const { minutes = 120, team = TEAM_ID, ...given } = step;
  const { context } = await contextOf(kit);
  const waits = followWaitsOf({ ...context.runtime, newId: () => `step-${++records}` }, deliveryPlaces(context.config.delivery, context.kit.paths).hostLock);
  await waits.join({ session: 'alpha', ...(team === null ? {} : { team }), follows: ['T1'], ...given, purpose: 'heavy: merge', arrivedAt: new Date(START - minutes * MINUTE).toISOString() });
}

function leadLines(kit: CliHarness): readonly string[] {
  return (kit.files.get(LEAD_INBOX) ?? '').split('\n').filter((line) => line.startsWith('- '));
}

async function wakesOfLead(kit: CliHarness): Promise<number> {
  const { context } = await contextOf(kit);
  return (await new WakeAsks(kit.files, context.kit.paths.wakeAsks).read('lead')).length;
}

describe('alertFollowWaits (T8255)', () => {
  it('tells the lead of a task once, with how many steps of which sessions wait on it, and wakes nobody while a session owns it', async () => {
    const kit = harness();
    await waiting(kit, { session: 'bravo', minutes: 125 });
    await waiting(kit);
    await waiting(kit);
    const steps = await Promise.all(['alpha', 'alpha', 'bravo'].map((session) => contextOf(kit, session)));
    await Promise.all(steps.map(({ context }) => alertFollowWaits(context, [OWNED])));
    const [line, ...more] = leadLines(kit);
    assert.match(line ?? '', /: 3 queued steps wait on T1 \(in-progress, owner bravo\), the longest for 2h05m: alpha 2, bravo 1; they wait on, holding no place in line; teamrig pipeline lists them$/);
    assert.deepEqual(more, []);
    assert.deepEqual(steps.flatMap(({ said }) => said), ['told lead: 3 queued steps wait on T1']);
    assert.equal(await wakesOfLead(kit), 0);
  });

  it('wakes the lead when no session on the team owns the task, even once told of it plainly', async () => {
    const kit = harness();
    await waiting(kit);
    const { context } = await contextOf(kit);
    await alertFollowWaits(context, [OWNED]);
    assert.equal(await wakesOfLead(kit), 0);
    await alertFollowWaits(context, [UNOWNED]);
    await alertFollowWaits(context, [UNOWNED]);
    const lines = leadLines(kit);
    assert.equal(lines.length, 2);
    assert.match(lines[1] ?? '', /: 1 queued step waits on T1 \(in-progress, owner gone\), the longest for 2h00m: alpha 1; it waits on, .*; no session on the team owns T1, so nobody lands it: teamrig update T1 --owner <session> gives it one$/);
    assert.equal(await wakesOfLead(kit), 1);
  });

  it("gives each task its own line, and counts only this team's steps, an older record by its session", async () => {
    const kit = harness();
    await waiting(kit, { follows: ['T1', 'T2'] });
    await waiting(kit, { team: 'other' });
    await waiting(kit, { team: null, session: 'bravo' });
    await waiting(kit, { team: null, session: 'stranger' });
    const { context } = await contextOf(kit);
    await alertFollowWaits(context, [OWNED, { ...OWNED, id: 'T2' }]);
    assert.deepEqual(
      leadLines(kit).map((line) => /(\d+) queued steps? waits? on (T\d+).*?: ([^;]+);/.exec(line)?.slice(1)),
      [['2', 'T1', 'alpha 1, bravo 1'], ['1', 'T2', 'alpha 1']],
    );
  });

  it('says nothing, and keeps the line for a later step, when every waiting step was withdrawn', async () => {
    const kit = harness();
    const { context, said } = await contextOf(kit);
    await alertFollowWaits(context, [OWNED]);
    assert.deepEqual([leadLines(kit), said], [[], []]);
    await waiting(kit);
    await alertFollowWaits(context, [OWNED]);
    assert.equal(leadLines(kit).length, 1);
  });

  it('says in the log that the line was not posted, and lets the next step post it', async () => {
    const kit = harness();
    await waiting(kit);
    const disk = new FaultyFiles(kit.files).fail('append', LEAD_INBOX, systemError('EACCES'));
    const { context, said } = await contextOf(kit, 'alpha', disk);
    await alertFollowWaits(context, [OWNED]);
    assert.deepEqual([leadLines(kit), said], [[], ["its alert was not posted to lead's inbox: EACCES: simulated"]]);
    disk.mend('append', LEAD_INBOX);
    await alertFollowWaits(context, [OWNED]);
    assert.equal(leadLines(kit).length, 1);
  });

  it('never ends the step: a claim or a list that throws is only said', async () => {
    const kit = harness();
    await waiting(kit);
    const { context, said } = await contextOf(kit);
    const broken: FollowAlertContext = { ...context, waits: { list: () => Promise.reject(systemError('EIO')) } };
    await alertFollowWaits(broken, [OWNED]);
    const places = deliveryPlaces(context.config.delivery, context.kit.paths);
    const disk = new FaultyFiles(kit.files).fail('createExclusive', join(places.followTold, 'T1.plain'), systemError('EACCES'));
    await alertFollowWaits({ ...context, told: new FollowTold(disk, places.followTold) }, [OWNED]);
    assert.deepEqual(said, ["its alert was not posted to lead's inbox: EIO: simulated", "its alert was not posted to lead's inbox: EACCES: simulated"]);
  });
});

describe('forgetLandedFollows (T8255)', () => {
  it('has the lead told anew of a task that landed and was set back to work', async () => {
    const kit = harness();
    await waiting(kit);
    const { context } = await contextOf(kit);
    await alertFollowWaits(context, [OWNED]);
    await forgetLandedFollows(context, ['T1']);
    await alertFollowWaits(context, [OWNED]);
    assert.equal(leadLines(kit).length, 2);
  });

  it('only says so when a mark cannot be removed', async () => {
    const kit = harness();
    const { context, said } = await contextOf(kit);
    const places = deliveryPlaces(context.config.delivery, context.kit.paths);
    const disk = new FaultyFiles(kit.files).fail('remove', join(places.followTold, 'T1.plain'), systemError('EACCES'));
    await forgetLandedFollows({ ...context, told: new FollowTold(disk, places.followTold) }, ['T1']);
    assert.deepEqual(said, ['the lead may not be told of a later wait on T1: EACCES: simulated']);
  });
});
