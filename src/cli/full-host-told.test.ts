import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../core/guards.ts';
import type { WaitCause } from '../delivery/wait-cause.ts';
import { CliHarness, KIT, TEAM } from '../testing/cli-harness.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FakeWebhook } from '../testing/fake-webhook.ts';
import { FULL_HOST_TOLD_AFTER_MS, tellFullHost } from './full-host-told.ts';
import { openKit } from './kit.ts';

const HOOK_FILE = '/chat/page-url';
const PAGED: JsonRecord = { ...TEAM, alerts: { pageWebhookFile: HOOK_FILE } };
const WAITER = 4100;
const MINUTE = 60_000;
/** The harness's clock. */
const START = Date.parse('2030-01-08T10:00:00Z');

/** Puts a step in line that has waited on `reason` since `since`. */
async function waiting(kit: CliHarness, id: string, since: number, reason: WaitCause = 'cpu'): Promise<void> {
  const at = new Date(since).toISOString();
  const ticket = { token: id, pid: WAITER, session: 'alpha', purpose: 'heavy: build', arrivedAt: at, expiresAt: new Date(since + 24 * 60 * MINUTE).toISOString(), waitingOn: { reason, text: 'host CPU 98% busy', since: at } };
  await kit.files.write(join(`${join(KIT, 'host.lock')}.queue`, `${String(since).padStart(15, '0')}-${id}.json`), JSON.stringify(ticket));
}

async function harness(config: JsonRecord = PAGED): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(HOOK_FILE, 'https://chat.example/x\n');
  return kit;
}

async function tell(kit: CliHarness, webhook = new FakeWebhook()): Promise<readonly string[]> {
  const runtime = kit.runtime({ webhook, sessionProcesses: new FakeSessionProcesses(7000).add({ pid: WAITER, parentPid: 1, name: 'node.exe', commandLine: 'node' }) });
  const team = await openKit(runtime, 'app');
  assert.equal(team.load.status, 'loaded');
  return team.load.status === 'loaded' ? tellFullHost(runtime, team, team.load.config, kit.clock.now()) : [];
}

async function leadLines(kit: CliHarness): Promise<readonly string[]> {
  return (await kit.run(['inbox', 'read', '--session', 'lead'])).stdout.filter((line) => line.startsWith('- '));
}

describe('tellFullHost (T8427)', () => {
  it('tells the lead and pages the owner once queued work has waited an hour for the CPU, once per stretch', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    await waiting(kit, 'a', START - FULL_HOST_TOLD_AFTER_MS);
    await waiting(kit, 'b', START - MINUTE);
    assert.deepEqual(await tell(kit, webhook), []);
    assert.deepEqual(webhook.posts.map(({ content }) => content), ["app: 2 queued steps wait for the host's CPU, the longest since 09:00 UTC (60 min); nothing new starts on a full host"]);
    const [line, ...more] = await leadLines(kit);
    assert.match(line ?? '', /2 queued steps wait for the host's CPU, the longest since 09:00 UTC \(60 min\)\. Nothing new starts until the CPU has room/);
    assert.deepEqual(more, []);
    kit.clock.advance(70 * MINUTE);
    await tell(kit, webhook);
    assert.deepEqual([webhook.posts.length, await leadLines(kit)], [1, []], 'the same stretch is told once');
  });

  it('tells of a later stretch anew', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    await waiting(kit, 'a', START - FULL_HOST_TOLD_AFTER_MS);
    await tell(kit, webhook);
    await kit.files.remove(join(`${join(KIT, 'host.lock')}.queue`, `${String(START - FULL_HOST_TOLD_AFTER_MS).padStart(15, '0')}-a.json`));
    await waiting(kit, 'b', START + MINUTE);
    kit.clock.advance(FULL_HOST_TOLD_AFTER_MS + MINUTE);
    await tell(kit, webhook);
    assert.equal(webhook.posts.length, 2);
  });

  it('tells of held wakes with no step in line, and counts them beside the steps', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    const since = START - FULL_HOST_TOLD_AFTER_MS;
    await kit.files.write(join(`${join(KIT, 'host.lock')}.held-wakes`, 'app.alpha.json'), JSON.stringify({ v: 1, id: 'h1', urgency: 0, since }));
    await tell(kit, webhook);
    await kit.files.remove(`${join(KIT, 'host.lock')}.full-told`);
    await waiting(kit, 'a', START - MINUTE);
    await tell(kit, webhook);
    assert.deepEqual(webhook.posts.map(({ content }) => content), [
      "app: 1 session wake waits for the host's CPU, the longest since 09:00 UTC (60 min); nothing new starts on a full host",
      "app: 1 queued step and 1 session wake wait for the host's CPU, the longest since 09:00 UTC (60 min); nothing new starts on a full host",
    ]);
  });

  it('takes a last telling ahead of now as none', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    await waiting(kit, 'a', START - FULL_HOST_TOLD_AFTER_MS);
    await kit.files.write(`${join(KIT, 'host.lock')}.full-told`, JSON.stringify({ v: 1, at: START + 24 * 60 * MINUTE }));
    await tell(kit, webhook);
    kit.clock.advance(MINUTE);
    await tell(kit, webhook);
    assert.deepEqual([webhook.posts.length, (await leadLines(kit)).length], [1, 1], 'told once, and the time kept is now');
  });

  it('tells nothing under an hour, nor of a wait on anything but the CPU', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    await waiting(kit, 'a', START - FULL_HOST_TOLD_AFTER_MS + 1);
    await waiting(kit, 'b', START - 5 * FULL_HOST_TOLD_AFTER_MS, 'lock');
    await tell(kit, webhook);
    assert.deepEqual([webhook.posts, await leadLines(kit)], [[], []]);
  });

  it('says why a page failed, the line told all the same', async () => {
    const kit = await harness();
    await waiting(kit, 'a', START - FULL_HOST_TOLD_AFTER_MS);
    assert.deepEqual(await tell(kit, new FakeWebhook('the webhook answered HTTP 404')), ['the page on the full host failed (the webhook answered HTTP 404)']);
    assert.equal((await leadLines(kit)).length, 1);
  });
});
