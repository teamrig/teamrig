import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import type { OpenAdvisory } from '../issues/advisories.ts';
import { parseSecurityReadState } from '../sync/security-reports.ts';
import { CliHarness, OVERSEEN_TEAM, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeAdvisories } from '../testing/fake-advisories.ts';
import { FakeSecretAlerts } from '../testing/fake-secret-alerts.ts';
import { FakeWebhook } from '../testing/fake-webhook.ts';
import { securityRead } from './commands/issue-security-read.ts';
import { openTeamKit, requireConfig } from './kit.ts';

const MINUTE = 60_000;
const HOOK_FILE = '/chat/page-url';
const STATE = join(TEAM_HOME, 'state', 'connectors', 'github', 'security-reads.json');
const REPORT: OpenAdvisory = { id: 'GHSA-jmpq-rvwx-2345', summary: 'Hook: read every path', state: 'triage', collaborators: { users: [], teams: [] } };

/** The lines of a session's inbox the read posted, without their date. */
function githubLines(kit: CliHarness, id: string): string[] {
  const text = kit.files.get(join(TEAM_HOME, 'state', 'inbox', `${id}.md`)) ?? '';
  return text.split('\n').flatMap((line) => {
    const at = line.indexOf(' github: ');
    return at < 0 ? [] : [line.slice(at + ' github: '.length)];
  });
}

async function pagedKit(team: JsonRecord, github: JsonRecord = {}): Promise<CliHarness> {
  const kit = new CliHarness({ ...team, timeZone: 'UTC', alerts: { pageWebhookFile: HOOK_FILE }, github: { repos: ['acme/web'], ...github } });
  await kit.files.write(HOOK_FILE, 'https://chat.example/x\n');
  return kit;
}

interface Ports {
  readonly advisories: FakeAdvisories;
  readonly alerts: FakeSecretAlerts;
}

async function read(kit: CliHarness, ports: Ports, webhook: FakeWebhook = new FakeWebhook()): Promise<readonly string[]> {
  const runtime = kit.runtime({ webhook });
  const team = await openTeamKit(runtime);
  return securityRead(runtime, team, requireConfig(team, runtime, 'read'), ports);
}

describe('securityRead', () => {
  it('tells the security reviewer and pages the owner once for each new report, by id and number alone', async () => {
    const kit = await pagedKit(OVERSEEN_TEAM);
    const ports = { advisories: new FakeAdvisories().holds('acme/web', REPORT), alerts: new FakeSecretAlerts().holds('acme/web', [4]) };
    const webhook = new FakeWebhook();
    const first = await read(kit, ports, webhook);
    assert.ok(first.some((line) => line.startsWith('PAGED the owner for 2 new private security report(s)')), first.join('\n'));
    const told = githubLines(kit, 'alpha');
    assert.deepEqual(told, [
      '2 new private security report(s) on GitHub: GHSA-jmpq-rvwx-2345 of acme/web (triage), secret-scanning alert #4 of acme/web (https://github.com/acme/web/security/secret-scanning/4); read each on GitHub now and add a task for each real one',
    ]);
    assert.ok(!told.some((line) => line.includes('Hook: read every path')));
    assert.equal(webhook.posts.length, 1);
    kit.clock.advance(30 * MINUTE);
    ports.alerts.holds('acme/web', [5]);
    await read(kit, ports, webhook);
    assert.deepEqual(githubLines(kit, 'alpha').slice(1), ['1 new private security report(s) on GitHub: secret-scanning alert #5 of acme/web (https://github.com/acme/web/security/secret-scanning/5); read each on GitHub now and add a task for each real one']);
    assert.equal(webhook.posts.length, 2);
    assert.deepEqual(parseSecurityReadState(kit.files.get(STATE) ?? '')?.repos.get('acme/web')?.alerts, [4, 5]);
  });

  it('tells the lead when the team names no security reviewer', async () => {
    const kit = await pagedKit(TEAM);
    await read(kit, { advisories: new FakeAdvisories().holds('acme/web', REPORT), alerts: new FakeSecretAlerts() });
    assert.equal(githubLines(kit, 'lead').length, 1);
    assert.match(githubLines(kit, 'lead')[0] ?? '', /^1 new private security report\(s\) on GitHub: GHSA-jmpq-rvwx-2345/);
  });

  it('reads only every github.securityReadMinutes, and never at 0', async () => {
    const kit = await pagedKit(OVERSEEN_TEAM, { securityReadMinutes: 60 });
    const ports = { advisories: new FakeAdvisories(), alerts: new FakeSecretAlerts() };
    await read(kit, ports);
    kit.clock.advance(59 * MINUTE);
    assert.deepEqual(await read(kit, ports), []);
    assert.equal(ports.alerts.reads.length, 1);
    kit.clock.advance(MINUTE);
    await read(kit, ports);
    assert.equal(ports.alerts.reads.length, 2);
    const off = await pagedKit(OVERSEEN_TEAM, { securityReadMinutes: 0 });
    const unread = { advisories: new FakeAdvisories(), alerts: new FakeSecretAlerts() };
    assert.deepEqual(await read(off, unread), []);
    assert.deepEqual(unread.alerts.reads, []);
    assert.equal(off.files.get(STATE), undefined);
  });

  it('tells the lead once of alerts gone blind, and again only after they read in between', async () => {
    const kit = await pagedKit(OVERSEEN_TEAM);
    const blind = { advisories: new FakeAdvisories(), alerts: new FakeSecretAlerts().blind('the token may not read them') };
    await read(kit, blind);
    kit.clock.advance(30 * MINUTE);
    await read(kit, blind);
    assert.deepEqual(githubLines(kit, 'lead'), ['The secret-scanning alerts of acme/web are hidden from teamrig, so a new private report there is not told until they read again: the token may not read them']);
    kit.clock.advance(30 * MINUTE);
    await read(kit, { advisories: new FakeAdvisories(), alerts: new FakeSecretAlerts() });
    kit.clock.advance(30 * MINUTE);
    await read(kit, blind);
    assert.equal(githubLines(kit, 'lead').length, 2);
    assert.deepEqual(githubLines(kit, 'alpha'), []);
  });

  it('tells the lead when the owner could not be paged', async () => {
    const kit = new CliHarness({ ...OVERSEEN_TEAM, github: { repos: ['acme/web'] } });
    const lines = await read(kit, { advisories: new FakeAdvisories(), alerts: new FakeSecretAlerts().holds('acme/web', [9]) });
    assert.ok(lines.some((line) => line.startsWith('NO PAGE for 1 new private security report(s)')), lines.join('\n'));
    assert.match(githubLines(kit, 'lead')[0] ?? '', /^1 new private security report\(s\) went to alpha, but the owner was not paged: /);
    assert.equal(githubLines(kit, 'alpha').length, 1);
  });
});
