import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../core/guards.ts';
import { SecretScanner } from '../core/secrets.ts';
import { formatTabNeed, type TabNeed } from '../tabs/need.ts';
import { CliHarness, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeWebhook } from '../testing/fake-webhook.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { runIdlePass } from './commands/hook-idle-pass.ts';
import { FULL_HOST_TOLD_AFTER_MS } from './full-host-told.ts';
import { openKit } from './kit.ts';
import { pagePromptHolds } from './prompt-hold-page.ts';
import { EXIT } from './runtime.ts';
import { loadTree } from './tree.ts';

const HOOK_FILE = '/chat/page-url';
const HOOK_URL = 'https://chat.example/x';
const TABS = join(TEAM_HOME, 'state', 'tabs');
const PAGED = { ...TEAM, alerts: { pageWebhookFile: HOOK_FILE } };
/** The harness's clock. */
const NOW = Date.parse('2030-01-08T10:00:00Z');
const HELD: TabNeed = { session: 'bravo', state: 'waiting', kind: 'permission', text: 'Bash: git push origin /srv/data', task: null, pid: null, since: '2030-01-08T09:45:00.000Z' };

async function harness(config: JsonRecord = PAGED, need: TabNeed = HELD): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(HOOK_FILE, `${HOOK_URL}\n`);
  await kit.files.write(join(TABS, `${need.session}.json`), formatTabNeed(need));
  return kit;
}

async function pageOnce(kit: CliHarness, webhook: FakeWebhook): Promise<string[]> {
  const runtime = kit.runtime({ webhook });
  return pagePromptHolds(runtime, await openKit(runtime, 'app'), new SecretScanner(), NOW);
}

describe('pagePromptHolds (T2927)', () => {
  it('pages the owner once for a tab held 15 min, naming the first plain words only', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    assert.deepEqual(await pageOnce(kit, webhook), []);
    assert.deepEqual(webhook.posts, [
      { url: HOOK_URL, content: 'app/bravo holds on a permission prompt since 09:45 UTC (15 min): Bash git; answer it in that tab' },
    ]);
    assert.deepEqual(await pageOnce(kit, webhook), []);
    assert.equal(webhook.posts.length, 1, 'the second pass pages the same hold no more');
  });

  it('pages nothing for a prompt 9 min old, or one answered', async () => {
    const webhook = new FakeWebhook();
    await pageOnce(await harness(PAGED, { ...HELD, since: '2030-01-08T09:51:00.000Z' }), webhook);
    await pageOnce(await harness(PAGED, { ...HELD, state: 'working', kind: null, text: null }), webhook);
    assert.deepEqual(webhook.posts, []);
  });

  it('returns why a page failed and tries it again at the next pass', async () => {
    const kit = await harness();
    const refused = new FakeWebhook('the webhook answered HTTP 404');
    assert.deepEqual(await pageOnce(kit, refused), [
      "the page of app/bravo's permission prompt hold failed (the webhook answered HTTP 404); the next idle pass tries again",
    ]);
    const webhook = new FakeWebhook();
    await pageOnce(kit, webhook);
    assert.equal(webhook.posts.length, 1);
  });

  it('pages nobody with no webhook up the tree, and check still names the hold to the lead', async () => {
    const kit = await harness(TEAM);
    const webhook = new FakeWebhook();
    assert.deepEqual(await pageOnce(kit, webhook), []);
    assert.deepEqual(webhook.posts, []);
    const result = await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(
      result.stdout.filter((line) => line.includes('PROMPT-HELD')).map((line) => line.trim()),
      ['from the prompt-hold check of the tab files: PROMPT-HELD app/bravo holds on a permission prompt since 09:45 UTC (15 min): Bash git; answer it in that tab'],
    );
  });
});

describe('a tabs folder that cannot be read (T8517)', () => {
  const LEFT_OUT = 'WARN the tab files could not be read, so PROMPT-HELD is left out: EACCES: simulated';
  const UNFINISHED = 'paging the tabs held on a permission prompt did not finish; the next idle pass tries again: EACCES: simulated';

  for (const command of ['check', 'start']) {
    it(`${command} prints what it prints with no tab held, and one line naming the failed read`, async () => {
      const env = { TEAMRIG_SESSION: 'lead' };
      const readable = await new CliHarness(TEAM).run([command], { env });
      const kit = await harness(TEAM);
      const result = await kit.run([command], { env, files: new FaultyFiles(kit.files).fail('list', TABS, systemError('EACCES')) });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.notEqual(readable.stdout.length, 0);
      assert.deepEqual(result.stdout, readable.stdout);
      assert.deepEqual(result.stderr.filter((line) => line.includes('PROMPT-HELD')), [LEFT_OUT]);
    });
  }

  it('pages nobody, and pages a hold paged before no second time once the folder reads again', async () => {
    const kit = await harness();
    const webhook = new FakeWebhook();
    await pageOnce(kit, webhook);
    const files = new FaultyFiles(kit.files).fail('list', TABS, systemError('EACCES'));
    const runtime = kit.runtime({ webhook, files });
    const app = await openKit(runtime, 'app');
    assert.deepEqual(await pagePromptHolds(runtime, app, new SecretScanner(), NOW), [UNFINISHED]);
    files.mend('list', TABS);
    assert.deepEqual(await pagePromptHolds(runtime, app, new SecretScanner(), NOW), []);
    assert.equal(webhook.posts.length, 1);
  });

  it('lets the idle pass run its later steps: work the CPU held for an hour is still told of', async () => {
    const kit = await harness({ ...PAGED, open: { idle: { mode: 'dry-run' } } });
    await kit.files.write(join(`${join(KIT, 'host.lock')}.held-wakes`, 'app.alpha.json'), JSON.stringify({ v: 1, id: 'h1', urgency: 0, since: NOW - FULL_HOST_TOLD_AFTER_MS }));
    const webhook = new FakeWebhook();
    const runtime = kit.runtime({ webhook, files: new FaultyFiles(kit.files).fail('list', TABS, systemError('EACCES')), cpu: new FakeHostCpu(0) });
    const app = (await loadTree(runtime)).teams.get('app');
    assert.ok(app !== undefined);
    assert.equal(await runIdlePass(runtime, app.kit, app.config, app.roster, async () => '/work/app'), true);
    assert.deepEqual(webhook.posts.map(({ content }) => content), [
      "app: 1 session wake waits for the host's CPU, the longest since 09:00 UTC (60 min); nothing new starts on a full host",
    ]);
  });
});
