import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import { foldEvents, type Task } from '../register/fold.ts';
import { readEvents } from '../register/snapshot.ts';
import { CliHarness, EVENTS_PATH, OVERSEEN_ROLES, TEAM, teamStamped } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeGh, sentBody, sentOf } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

/** Field push off, so a spec about opening sees only the open; one spec below types with it on (T3349). */
const NO_FIELDS = { push: false };
const AT_ADD_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web', 'acme/api'], issueAtAdd: 'acme/web', fields: NO_FIELDS } };
const OPEN_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web', 'acme/api'], fields: NO_FIELDS } };
const AS_LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
const TASK = ['add', '--title', 'Private health check', '--description', 'private what and why', '--priority', 'p2'];
const ISSUE = ['--issue', 'Add a health check', '--issue-body', 'A probe the load balancer reads.'];

function tasksOf(kit: CliHarness): ReadonlyMap<string, Task> {
  return foldEvents(readEvents(kit.files.get(EVENTS_PATH) ?? '').events).tasks;
}

function withToken(): FakeCredentials {
  return new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token');
}

describe('teamrig add with its issue', () => {
  it('opens the issue with the public wording only and points the new task at it', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh().holds('acme/web', []);
    const result = await kit.run([...TASK, '--type', 'bug', ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(result.stdout.at(-1), 'OPENED T1 gh:acme/web#1');
    assert.deepEqual(
      gh.ran.map(sentOf),
      [
        {
          args: ['api', 'repos/acme/web/issues', '-X', 'POST', '--input', '-'],
          input: JSON.stringify({ title: 'Add a health check', body: teamStamped('A probe the load balancer reads.'), labels: ['bug', 'p2'] }),
        },
      ],
    );
    assert.deepEqual(gh.ran.map((request) => request.env['GH_TOKEN']), ['acme-issues-token']);
    const task = tasksOf(kit).get('T1');
    assert.deepEqual([task?.title, task?.ref], ['Private health check', 'gh:acme/web#1']);
  });

  it('opens the issue with its body as given, with no footer, for a team that turned github.stamp off', async () => {
    const kit = new CliHarness({ ...AT_ADD_TEAM, github: { repos: ['acme/web', 'acme/api'], issueAtAdd: 'acme/web', stamp: false, fields: NO_FIELDS } });
    const gh = new FakeGh().holds('acme/web', []);
    const result = await kit.run([...TASK, ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(gh.ran.map(sentBody), ['A probe the load balancer reads.']);
  });

  it('types the issue just opened through the shipped call with github.fields.push on, its default (T3349)', async () => {
    const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'], issueAtAdd: 'acme/web' } });
    const gh = new FakeGh().holds('acme/web', []).holdsFields('acme/web', { fields: [], types: [{ name: 'Bug', isEnabled: true }], issues: [] });
    const result = await kit.run([...TASK, '--type', 'bug', ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.ok(result.stdout.includes('TYPED T1 gh:acme/web#1 as Bug'), result.stdout.join('\n'));
    assert.deepEqual(gh.ran.at(-1)?.args, ['api', 'repos/acme/web/issues/1', '-X', 'PATCH', '-f', 'type=Bug']);
  });

  it('opens in --issue-repo when it names another of github.repos', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh().holds('acme/api', []);
    const result = await kit.run([...TASK, ...ISSUE, '--issue-repo', 'Acme/API'], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(tasksOf(kit).get('T1')?.ref, 'gh:acme/api#1');
  });

  it('keeps a task local with its reason as its ref, opening nothing', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh();
    const result = await kit.run([...TASK, '--local', 'names an unfixed weakness'], { ...AS_LEAD, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(gh.ran, []);
    assert.equal(tasksOf(kit).get('T1')?.ref, 'local: names an unfixed weakness');
  });

  it("leaves the task's issue for later with its reason as its ref, opening nothing (T5457)", async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh();
    const result = await kit.run([...TASK, '--issue-later', 'the github role opens it'], { ...AS_LEAD, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(gh.ran, []);
    assert.equal(tasksOf(kit).get('T1')?.ref, 'issue later: the github role opens it');
  });

  it('refuses an add with neither, while github.issueAtAdd is set, and writes no task', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const result = await kit.run(TASK, { ...AS_LEAD, gh: new FakeGh() });
    assert.equal(result.code, EXIT.refused);
    assert.match([...result.stdout, ...result.stderr].join('\n'), /github\.issueAtAdd is acme\/web: give the task's public issue with --issue/u);
    assert.equal(tasksOf(kit).size, 0);
  });

  it('refuses wording naming a task id before writing anything', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh();
    const result = await kit.run([...TASK, '--issue', 'Follow up on T12', '--issue-body', 'More.'], { ...AS_LEAD, gh });
    assert.equal(result.code, EXIT.refused);
    assert.match([...result.stdout, ...result.stderr].join('\n'), /the new task's title names the task id T12/u);
    assert.deepEqual(gh.ran, []);
    assert.equal(tasksOf(kit).size, 0);
  });

  it("says a role named in the issue's wording, in a dry run and in the add", async () => {
    for (const run of [['--dry-run'], []]) {
      const kit = new CliHarness(AT_ADD_TEAM);
      const gh = new FakeGh().holds('acme/web', []);
      const result = await kit.run([...TASK, '--issue', 'Show who the lead is', '--issue-body', 'More.', ...run], { ...AS_LEAD, gh, credentials: withToken() });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      assert.match(result.stderr.join('\n'), /^NOTE the new task's title names "the lead": keep it only where it describes the product/mu);
    }
  });

  it("refuses an issue for the security reviewer's task or a critical bug, opening nothing and writing no task (T3349)", async () => {
    const cases: readonly (readonly [readonly string[], RegExp])[] = [
      [['--owner', 'alpha'], /the new task gets no public issue: the security reviewer \(alpha\) owns it; add it with --local <reason>/u],
      [['--type', 'bug', '--critical'], /the new task gets no public issue: it is critical, and its issue could tell a security hole; add it with --local <reason>/u],
    ];
    for (const [flags, refusal] of cases) {
      const kit = new CliHarness({ ...AT_ADD_TEAM, roles: OVERSEEN_ROLES });
      const gh = new FakeGh().holds('acme/web', []);
      const result = await kit.run([...TASK, ...flags, ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
      assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
      assert.match([...result.stdout, ...result.stderr].join('\n'), refusal);
      assert.deepEqual(gh.ran, []);
      assert.equal(tasksOf(kit).size, 0);
    }
  });

  it('adds as before with issueAtAdd unset and no issue flag', async () => {
    const kit = new CliHarness(OPEN_TEAM);
    const gh = new FakeGh();
    const result = await kit.run(TASK, { ...AS_LEAD, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(gh.ran, []);
    assert.equal(tasksOf(kit).get('T1')?.ref, null);
  });

  it('writes no task when GitHub fails, so nothing is left without its issue', async () => {
    const kit = new CliHarness(OPEN_TEAM);
    const gh = new FakeGh();
    const credentials = new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked');
    const result = await kit.run([...TASK, ...ISSUE, '--issue-repo', 'acme/web'], { ...AS_LEAD, gh, credentials });
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout.at(-1) ?? '', /^FAILED the new task's issue: .*the keyring is locked.*; nothing is written$/u);
    assert.deepEqual(gh.ran, []);
    assert.equal(tasksOf(kit).size, 0);
  });

  it('writes no task when opening the issue fails', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh().failsCreate('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Server Error (HTTP 502)\n' });
    const result = await kit.run([...TASK, ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(result.code, EXIT.failed, [...result.stdout, ...result.stderr].join('\n'));
    assert.match(result.stdout.at(-1) ?? '', /^FAILED the new task's issue: .*; nothing is written$/u);
    assert.equal(tasksOf(kit).size, 0);
  });

  it('refuses with GitHub off on the machine, opening nothing and writing no task', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh();
    const result = await kit.run([...TASK, ...ISSUE], { env: { TEAMRIG_SESSION: 'lead', TEAMRIG_GITHUB: 'off' }, gh });
    assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
    assert.match([...result.stdout, ...result.stderr].join('\n'), /TEAMRIG_GITHUB=off turns GitHub off on this machine, so the new task's issue cannot open and nothing is written/u);
    assert.deepEqual(gh.ran, []);
    assert.equal(tasksOf(kit).size, 0);
  });

  it('refuses a task tracked already before its issue opens', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const gh = new FakeGh().holds('acme/web', []);
    const first = await kit.run([...TASK, ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(first.code, EXIT.ok, [...first.stdout, ...first.stderr].join('\n'));
    const again = await kit.run([...TASK, ...ISSUE], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(again.code, EXIT.refused, [...again.stdout, ...again.stderr].join('\n'));
    assert.match([...again.stdout, ...again.stderr].join('\n'), /T1 already tracks this/u);
    assert.equal(gh.ran.filter((request) => request.args.includes('POST')).length, 1);
    assert.equal(tasksOf(kit).size, 1);
  });

  it('refuses the issue flags on an add to another team', async () => {
    const kit = new CliHarness(AT_ADD_TEAM);
    const result = await kit.run([...TASK, '--team', 'other', '--local', 'why'], AS_LEAD);
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--local works on an add to your own team: on team other the task's owner gives it its issue/u);
  });
});
