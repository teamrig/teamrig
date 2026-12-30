import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { withStampFooter } from '../core/stamp.ts';
import { foldEvents } from '../register/fold.ts';
import { readEvents } from '../register/snapshot.ts';
import { APP, CliHarness, EVENTS_PATH, TEAM } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeGh, sentOf } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web', 'acme/api'], issueAtAdd: 'acme/web' } };
const AS_LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
const BODY = join(APP, 'issue.md');
const WORDING = ['--title', 'Add a health check', '--body-file', 'issue.md'];
const OPEN = ['issue', 'open', 'T1', ...WORDING];

/** A team whose lead holds T1, a bug with the ref flags given, and the issue's public body in issue.md. */
async function kitWith(ref: readonly string[], config: JsonRecord = GITHUB_TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  const added = await kit.run(['add', '--title', 'Private health check', '--description', 'private what and why', '--priority', 'p2', '--type', 'bug', ...ref], AS_LEAD);
  assert.equal(added.code, EXIT.ok, shown(added));
  await kit.files.write(BODY, 'A probe the load balancer reads.');
  return kit;
}

function refIn(kit: CliHarness): string | null | undefined {
  return foldEvents(readEvents(kit.files.get(EVENTS_PATH) ?? '').events).tasks.get('T1')?.ref;
}

function withToken(): FakeCredentials {
  return new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token');
}

function shown(result: { readonly stdout: readonly string[]; readonly stderr: readonly string[] }): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

describe('teamrig issue open T<n> (T3444)', () => {
  it("opens a task's issue from its public wording, labelled by its type and priority, and points the task at it", async () => {
    const kit = await kitWith(['--issue-later', 'dev tooling']);
    const gh = new FakeGh().holds('acme/web', []);
    const result = await kit.run(OPEN, { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(result.code, EXIT.ok, shown(result));
    assert.equal(result.stdout.at(-1), 'OPENED T1 gh:acme/web#1 (its ref was issue later: dev tooling)');
    assert.deepEqual(gh.ran.map(sentOf), [
      {
        args: ['api', 'repos/acme/web/issues', '-X', 'POST', '--input', '-'],
        input: JSON.stringify({ title: 'Add a health check', body: withStampFooter('A probe the load balancer reads.', undefined, 'app'), labels: ['bug', 'p2'] }),
      },
    ]);
    assert.equal(refIn(kit), 'gh:acme/web#1');
    assert.match(kit.files.get(EVENTS_PATH) ?? '', /ref was: issue later: dev tooling/u);
  });

  it('opens in --repo when it names another of github.repos, and refuses one it does not list', async () => {
    const kit = await kitWith(['--issue-later', 'dev tooling']);
    const unlisted = await kit.run([...OPEN, '--repo', 'other/app'], { ...AS_LEAD, gh: new FakeGh() });
    assert.equal(unlisted.code, EXIT.refused);
    assert.match(shown(unlisted), /--repo other\/app is not one of github\.repos \(acme\/web, acme\/api\)/u);
    const result = await kit.run([...OPEN, '--repo', 'Acme/API'], { ...AS_LEAD, gh: new FakeGh().holds('acme/api', []), credentials: withToken() });
    assert.equal(result.code, EXIT.ok, shown(result));
    assert.equal(refIn(kit), 'gh:acme/api#1');
  });

  it('refuses a task that already names its issue unless --replace, so a second run opens no second one', async () => {
    const kit = await kitWith(['--ref', 'gh:acme/web#7']);
    const gh = new FakeGh().holds('acme/web', []);
    const again = await kit.run(OPEN, { ...AS_LEAD, gh });
    assert.equal(again.code, EXIT.refused);
    assert.match(shown(again), /T1 already names its issue \(gh:acme\/web#7\): give --replace/u);
    assert.deepEqual(gh.ran, []);
    const replaced = await kit.run([...OPEN, '--replace'], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(replaced.code, EXIT.ok, shown(replaced));
    assert.equal(replaced.stdout.at(-1), 'OPENED T1 gh:acme/web#1 (its ref was gh:acme/web#7)');
    assert.equal(refIn(kit), 'gh:acme/web#1');
    assert.match(kit.files.get(EVENTS_PATH) ?? '', /ref was: gh:acme\/web#7/u);
  });

  it('refuses before anything opens: wording naming a task id, --label, an unknown task, --replace with no task', async () => {
    const kit = await kitWith(['--issue-later', 'dev tooling']);
    const refusals: ReadonlyArray<readonly [readonly string[], RegExp]> = [
      [['issue', 'open', 'T1', '--title', 'Follow up on T12', '--body-file', 'issue.md'], /T1: the title or body names the task id T12/u],
      [[...OPEN, '--label', 'bug'], /--label is for an issue no task holds: the labels of T1's issue come from its type and priority/u],
      [['issue', 'open', 'T9', ...WORDING], /no task T9 in this team's register/u],
      [['issue', 'open', '--repo', 'acme/web', ...WORDING, '--replace'], /--replace gives a task a new issue in place of its own/u],
      [['issue', 'open', '--repo', 'acme/web', ...WORDING, '--lift-local'], /--lift-local lifts the local mark of one task/u],
    ];
    for (const [argv, error] of refusals) {
      const gh = new FakeGh();
      const refused = await kit.run([...argv], { ...AS_LEAD, gh });
      assert.equal(refused.code, EXIT.refused, `${argv.join(' ')}\n${shown(refused)}`);
      assert.match(shown(refused), error, argv.join(' '));
      assert.deepEqual(gh.ran, [], argv.join(' '));
    }
    assert.equal(refIn(kit), 'issue later: dev tooling');
  });

  it('refuses a task kept local, --replace or not, showing its reason and sending nothing, until --lift-local', async () => {
    const kit = await kitWith(['--local', 'names an unfixed weakness']);
    const gh = new FakeGh().holds('acme/web', []);
    for (const argv of [OPEN, [...OPEN, '--replace']]) {
      const refused = await kit.run(argv, { ...AS_LEAD, gh });
      assert.equal(refused.code, EXIT.refused, shown(refused));
      assert.match(shown(refused), /T1 is kept off the tracker on purpose \(local: names an unfixed weakness\).*--lift-local.*no issue was opened/u);
    }
    assert.deepEqual(gh.ran, []);
    assert.equal(refIn(kit), 'local: names an unfixed weakness');
    const lifted = await kit.run([...OPEN, '--lift-local'], { ...AS_LEAD, gh, credentials: withToken() });
    assert.equal(lifted.code, EXIT.ok, shown(lifted));
    assert.equal(refIn(kit), 'gh:acme/web#1');
  });

  it("refuses a peer lifting another session's local mark, before anything opens", async () => {
    const kit = await kitWith(['--local', 'names an unfixed weakness']);
    const gh = new FakeGh();
    const peer = await kit.run([...OPEN, '--lift-local'], { env: { TEAMRIG_SESSION: 'alpha' }, gh });
    assert.equal(peer.code, EXIT.refused);
    assert.match(shown(peer), /; no issue was opened$/mu);
    assert.deepEqual(gh.ran, []);
    assert.equal(refIn(kit), 'local: names an unfixed weakness');
  });

  it("refuses a title or body holding one of the owner's private words, never printing the word", async () => {
    const kit = await kitWith(['--issue-later', 'dev tooling'], { ...GITHUB_TEAM, publicText: { enabled: false, words: ['Bluefin Labs'], allow: [] } });
    const gh = new FakeGh();
    const title = await kit.run(['issue', 'open', 'T1', '--title', 'Seen at Bluefin Labs', '--body-file', 'issue.md'], { ...AS_LEAD, gh });
    await kit.files.write(BODY, 'As Bluefin Labs saw it.');
    const body = await kit.run(OPEN, { ...AS_LEAD, gh });
    for (const [flag, refused] of [['--title', title], ['--body-file', body]] as const) {
      assert.equal(refused.code, EXIT.refused, shown(refused));
      assert.ok(shown(refused).includes(`${flag} holds one of the owner's private words`), shown(refused));
      assert.doesNotMatch(shown(refused), /bluefin/iu);
    }
    assert.deepEqual(gh.ran, []);
    assert.equal(refIn(kit), 'issue later: dev tooling');
  });

  it('leaves the task as it was when GitHub cannot be reached or is off on the machine', async () => {
    const kit = await kitWith(['--issue-later', 'dev tooling']);
    const gh = new FakeGh();
    const locked = await kit.run(OPEN, { ...AS_LEAD, gh, credentials: new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked') });
    assert.equal(locked.code, EXIT.failed, shown(locked));
    assert.match(locked.stdout.at(-1) ?? '', /^FAILED T1's issue: .*the keyring is locked.*; T1 is unchanged$/u);
    const off = await kit.run(OPEN, { env: { TEAMRIG_SESSION: 'lead', TEAMRIG_GITHUB: 'off' }, gh });
    assert.equal(off.code, EXIT.ok, shown(off));
    assert.match(off.stdout.at(-1) ?? '', /^OFF TEAMRIG_GITHUB=off turns GitHub off on this machine; nothing was written$/u);
    assert.deepEqual(gh.ran, []);
    assert.equal(refIn(kit), 'issue later: dev tooling');
  });
});
