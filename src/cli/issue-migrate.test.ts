import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { isIssueCreate, isIssueQuery, issueAssignArgs } from '../adapters/connectors/github/gh.ts';
import { foldEvents, type Task } from '../register/fold.ts';
import { readEvents } from '../register/snapshot.ts';
import { APP, CliHarness, EVENTS_PATH, TEAM, teamStamped } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeGh, sentOf } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

/** Field push off, so a spec about opening sees only the opens; one spec types with it on (T3349). */
const NO_FIELDS = { push: false };
const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web', 'acme/api'], fields: NO_FIELDS } };
const AS_LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
const ROWS = join(APP, 'rows.jsonl');
const PREVIEW = join(APP, 'preview.md');
const NO_TOKEN = 'ACCESS acme: opens issues with the token saved as teamrig-gh-acme';
/** Why a task whose ref keeps it local is skipped, whoever runs the migration (T3349). */
const KEPT_LOCAL = 'it gets no public issue: its ref keeps it local; clear that ref first (update --ref none) once it may be public';

function issueRow(id: string, repo: string, title: string, overrides: JsonRecord = {}): string {
  return JSON.stringify({ id, decision: 'issue', repo, type: 'task', priority: 'p2', title, body: `Why ${title}.`, ...overrides });
}

/** A team with three open tasks, T1 to T3, and rows opening T1 in acme/web, T2 in acme/api as a p1 bug, keeping T3 local. */
async function migratingTeam(config: JsonRecord = GITHUB_TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  for (const title of ['Private health check', 'Private login bug', 'Private host move']) {
    const added = await kit.run(['add', '--title', title, '--description', 'private what and why', '--priority', 'p2', '--owner', 'alpha'], AS_LEAD);
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
  }
  await kit.files.write(
    ROWS,
    [issueRow('T1', 'acme/web', 'Add a health check'), issueRow('T2', 'Acme/API', 'Login fails on retry', { type: 'bug', priority: 'p1' }), JSON.stringify({ id: 'T3', decision: 'local', reason: 'Names a host.' }), ''].join('\n'),
  );
  return kit;
}

function tasksOf(kit: CliHarness): ReadonlyMap<string, Task> {
  return foldEvents(readEvents(kit.files.get(EVENTS_PATH) ?? '').events).tasks;
}

async function expectRun(kit: CliHarness, argv: readonly string[], gh: FakeGh, code: number, options: { readonly credentials?: FakeCredentials } = {}): Promise<string[]> {
  const result = await kit.run(argv, { ...AS_LEAD, gh, ...options });
  assert.equal(result.code, code, [...result.stdout, ...result.stderr].join('\n'));
  return [...result.stdout];
}

describe('teamrig issue migrate', () => {
  it('previews the move and writes nothing but the preview file', async () => {
    const kit = await migratingTeam();
    const log = kit.files.get(EVENTS_PATH);
    const gh = new FakeGh();
    assert.deepEqual(await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--out', 'preview.md'], gh, EXIT.ok), [
      `PREVIEW FILE ${PREVIEW}`,
      '2 issue(s) to open, 1 kept local, 0 skipped, 0 live task(s) with no row',
      "PREVIEW nothing was written; teamrig issue migrate <file> --yes opens the issues and sets each task's ref",
    ]);
    assert.deepEqual(gh.ran, []);
    assert.equal(kit.files.get(EVENTS_PATH), log);
    const preview = kit.files.get(PREVIEW) ?? '';
    assert.match(preview, /### T1 → acme\/web \[enhancement, p2\]\n\n\*\*Add a health check\*\*\n\nWhy Add a health check\./u);
    assert.match(preview, /### T2 → acme\/api \[bug, p1\]/u);
    assert.match(preview, /- T3: Names a host\./u);
    assert.doesNotMatch(preview, /Private/u);
  });

  it('previews one task\'s issue with no row file, naming no other task (T3349)', async () => {
    const kit = await migratingTeam();
    const log = kit.files.get(EVENTS_PATH);
    const gh = new FakeGh();
    assert.deepEqual(await expectRun(kit, ['issue', 'migrate', '--task', 'T2', '--issue', 'Login fails on retry', '--issue-body', 'Retries stop at three.', '--issue-repo', 'acme/api'], gh, EXIT.ok), [
      '1 issue(s) to open, 0 kept local, 0 skipped, 0 live task(s) with no row',
      "PREVIEW nothing was written; the same command with --yes opens the issue and sets T2's ref",
    ]);
    assert.deepEqual(gh.ran, []);
    assert.equal(kit.files.get(EVENTS_PATH), log);
  });

  it('opens one task\'s issue with its own kind of work and priority, in github.issueAtAdd, and sets its ref (T3349)', async () => {
    const kit = new CliHarness({ ...GITHUB_TEAM, github: { repos: ['acme/web', 'acme/api'], issueAtAdd: 'acme/api', fields: NO_FIELDS } });
    const added = await kit.run(['add', '--title', 'Private retry fix', '--description', 'private what and why', '--priority', 'p0', '--owner', 'alpha', '--type', 'bug', '--issue-later', 'its wording is written next'], AS_LEAD);
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    const gh = new FakeGh();
    const lines = await expectRun(kit, ['issue', 'migrate', '--task', 'T1', '--issue', 'Login fails on retry', '--issue-body', 'Retries stop at three.', '--yes'], gh, EXIT.ok);
    assert.ok(lines.includes('OPENED T1 gh:acme/api#1'), lines.join('\n'));
    assert.equal(lines.at(-1), "DONE opened 1 issue(s) and set each task's ref");
    assert.deepEqual(gh.ran.map(sentOf).find((sent) => sent.args[1] === 'repos/acme/api/issues'), {
      args: ['api', 'repos/acme/api/issues', '-X', 'POST', '--input', '-'],
      input: JSON.stringify({ title: 'Login fails on retry', body: withStampFooter('Retries stop at three.'), labels: ['bug', 'p1'] }),
    });
    assert.equal(tasksOf(kit).get('T1')?.ref, 'gh:acme/api#1');
  });

  it('refuses a one-task run without its wording, with a file, or for no such task, opening nothing (T3349)', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh();
    const refusal = async (argv: readonly string[], code: number): Promise<string> => {
      const result = await kit.run(argv, { ...AS_LEAD, gh });
      assert.equal(result.code, code, [...result.stdout, ...result.stderr].join('\n'));
      return [...result.stdout, ...result.stderr].join('\n');
    };
    const asked = ['issue', 'migrate', '--task', 'T2', '--issue', 'Login fails on retry'];
    assert.match(await refusal([...asked, '--yes'], EXIT.usage), /--task takes --issue <title> and --issue-body <text>/u);
    assert.match(await refusal([...asked, '--issue-body', 'Retries stop at three.', '--issue-repo', 'acme/api', 'rows.jsonl'], EXIT.usage), /rows\.jsonl/u);
    assert.match(await refusal(['issue', 'migrate', 'rows.jsonl', '--issue', 'Login fails on retry'], EXIT.usage), /go with --task <id>/u);
    assert.match(await refusal(['issue', 'migrate', '--task', 'T9', '--issue', 'Gone', '--issue-body', 'Why.'], EXIT.refused), /no task T9 in the working set/u);
    assert.match(await refusal(['issue', 'migrate', '--task', 'T2', '--issue', 'Gone', '--issue-body', 'Why.'], EXIT.refused), /--issue-repo names the repository/u);
    assert.match(await refusal(['issue', 'migrate', '--task', 'T2', '--issue', 'Gone', '--issue-body', 'Follows T1.', '--issue-repo', 'acme/api'], EXIT.refused), /T1/u);
    assert.deepEqual(gh.ran, []);
  });

  it('names the live tasks no row covers and the rows it skips', async () => {
    const kit = await migratingTeam();
    await kit.files.write(ROWS, [issueRow('T1', 'acme/other', 'Add a health check'), issueRow('T9', 'acme/web', 'Gone')].join('\n'));
    assert.deepEqual(await expectRun(kit, ['issue', 'migrate', ROWS], new FakeGh(), EXIT.ok), [
      'SKIPPED T1: acme/other is not one of github.repos (acme/web, acme/api)',
      'SKIPPED T9: no such task in the working set',
      'NO ROW 2 live task(s) no row names: T2 T3',
      '0 issue(s) to open, 0 kept local, 2 skipped, 2 live task(s) with no row',
      "PREVIEW nothing was written; teamrig issue migrate <file> --yes opens the issues and sets each task's ref",
    ]);
  });

  it('opens each issue, points its task at it, and a rerun and a sync add nothing', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh().holds('acme/web', []).holds('acme/api', []);
    assert.deepEqual(await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.ok), [
      '2 issue(s) to open, 1 kept local, 0 skipped, 0 live task(s) with no row',
      NO_TOKEN,
      'OPENED T1 gh:acme/web#1',
      'OPENED T2 gh:acme/api#1',
      "DONE opened 2 issue(s) and set each task's ref",
    ]);
    assert.deepEqual(
      gh.ran.map(sentOf),
      [
        {
          args: ['api', 'repos/acme/web/issues', '-X', 'POST', '--input', '-'],
          input: JSON.stringify({ title: 'Add a health check', body: teamStamped('Why Add a health check.'), labels: ['enhancement', 'p2'] }),
        },
        {
          args: ['api', 'repos/acme/api/issues', '-X', 'POST', '--input', '-'],
          input: JSON.stringify({ title: 'Login fails on retry', body: teamStamped('Why Login fails on retry.'), labels: ['bug', 'p1'] }),
        },
      ],
    );
    const tasks = tasksOf(kit);
    assert.deepEqual([...tasks.values()].map((task) => [task.id, task.ref, task.title, task.status]), [
      ['T1', 'gh:acme/web#1', 'Private health check', 'open'],
      ['T2', 'gh:acme/api#1', 'Private login bug', 'open'],
      ['T3', null, 'Private host move', 'open'],
    ]);

    const rerun = new FakeGh();
    assert.deepEqual(await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], rerun, EXIT.ok), [
      'SKIPPED T1: the task has its issue already: gh:acme/web#1',
      'SKIPPED T2: the task has its issue already: gh:acme/api#1',
      '0 issue(s) to open, 1 kept local, 2 skipped, 0 live task(s) with no row',
      "DONE opened 0 issue(s) and set each task's ref",
    ]);
    assert.deepEqual(rerun.ran, []);

    const synced = await kit.run(['issue', 'sync', '--yes'], { ...AS_LEAD, gh });
    assert.equal(synced.code, EXIT.ok, synced.stdout.join('\n'));
    assert.ok(gh.ran.slice(2).every((request) => isIssueQuery(request.args)));
    assert.equal(tasksOf(kit).size, 3, synced.stdout.join('\n'));
  });

  it("replaces a task's note ref with its issue, naming the old ref in the preview and the task's history", async () => {
    const kit = await migratingTeam();
    const noted = await kit.run(['update', 'T1', '--ref', 'notes/plan.md'], { env: { TEAMRIG_SESSION: 'alpha' } });
    assert.equal(noted.code, EXIT.ok, noted.stdout.join('\n'));
    const replaces = 'REPLACES T1: its ref notes/plan.md gives way to its issue';
    assert.equal((await expectRun(kit, ['issue', 'migrate', 'rows.jsonl'], new FakeGh(), EXIT.ok))[0], replaces);
    const lines = await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], new FakeGh(), EXIT.ok);
    assert.deepEqual(lines.slice(0, 2), [replaces, '2 issue(s) to open, 1 kept local, 0 skipped, 0 live task(s) with no row']);
    assert.equal(tasksOf(kit).get('T1')?.ref, 'gh:acme/web#1');
    assert.ok((kit.files.get(EVENTS_PATH) ?? '').includes('ref was: notes/plan.md'));
  });

  it("lets the migrate role's holder open another session's task, and skips one kept local (T4606)", async () => {
    const kit = await migratingTeam({ ...GITHUB_TEAM, serviceRoles: { github: { holders: ['bravo'], commands: ['issue migrate'] } } });
    const kept = await kit.run(['update', 'T1', '--ref', 'local: security hole, private'], { env: { TEAMRIG_SESSION: 'alpha' } });
    assert.equal(kept.code, EXIT.ok, kept.stdout.join('\n'));
    const result = await kit.run(['issue', 'migrate', 'rows.jsonl', '--yes'], { env: { TEAMRIG_SESSION: 'bravo' }, gh: new FakeGh() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout.slice(0, 2), [`SKIPPED T1: ${KEPT_LOCAL}`, '1 issue(s) to open, 1 kept local, 1 skipped, 0 live task(s) with no row']);
    assert.equal(tasksOf(kit).get('T1')?.ref, 'local: security hole, private');
    assert.equal(tasksOf(kit).get('T2')?.ref, 'gh:acme/api#1');
  });

  it("lets the migrate role's holder link a task the lead added with --issue-later, never one added --local (T5457)", async () => {
    const kit = new CliHarness({ ...GITHUB_TEAM, github: { repos: ['acme/web', 'acme/api'], issueAtAdd: 'acme/web' }, serviceRoles: { github: { holders: ['bravo'], commands: ['issue migrate'] } } });
    const task = (title: string): string[] => ['add', '--title', title, '--description', 'private what and why', '--priority', 'p2', '--owner', 'alpha'];
    for (const argv of [[...task('Private health check'), '--issue-later', 'the lead opens no issues; bravo opens it'], [...task('Private login bug'), '--local', 'security hole, private']]) {
      const added = await kit.run(argv, AS_LEAD);
      assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    }
    await kit.files.write(ROWS, [issueRow('T1', 'acme/web', 'Add a health check'), issueRow('T2', 'acme/web', 'Login fails on retry'), ''].join('\n'));
    const result = await kit.run(['issue', 'migrate', 'rows.jsonl', '--yes'], { env: { TEAMRIG_SESSION: 'bravo' }, gh: new FakeGh() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout.slice(0, 3), [
      'REPLACES T1: its ref issue later: the lead opens no issues; bravo opens it gives way to its issue',
      `SKIPPED T2: ${KEPT_LOCAL}`,
      '1 issue(s) to open, 0 kept local, 1 skipped, 0 live task(s) with no row',
    ]);
    assert.equal(tasksOf(kit).get('T1')?.ref, 'gh:acme/web#1');
    assert.equal(tasksOf(kit).get('T2')?.ref, 'local: security hole, private');
  });

  it('stops, opening nothing through the gh login, when the store holds the key but cannot read it', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh();
    const credentials = new FakeCredentials().failsOn('teamrig-gh-acme', 'the keyring is locked');
    const lines = await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.failed, { credentials });
    assert.deepEqual(lines.slice(1), [
      'FAILED T1: could not read teamrig-gh-acme from the test store: the keyring is locked; unlock the store and rerun, or save the key again with: save teamrig-gh-acme',
      'STOPPED at T1 after opening 0 issue(s); fix the cause and rerun: tasks holding their issue are skipped',
    ]);
    assert.deepEqual(gh.ran, []);
    assert.ok([...tasksOf(kit).values()].every((task) => task.ref === null));
  });

  it('opens with the token saved for the owner', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh();
    const credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token');
    const lines = await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.ok, { credentials });
    assert.equal(lines[1], 'ACCESS acme: opens issues with the token saved as teamrig-gh-acme');
    assert.deepEqual(
      gh.ran.map((request) => request.env['GH_TOKEN']),
      ['acme-issues-token', 'acme-issues-token'],
    );
    assert.ok(!lines.join('\n').includes('acme-issues-token'));
  });

  it('stops at the first issue gh fails to open, and a rerun opens the rest', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh().failsCreate('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Resource not accessible by integration (HTTP 403)\n' });
    assert.deepEqual((await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.failed)).slice(2), [
      'FAILED T1: gh api for an issue of acme/web exited with code 1: gh: Resource not accessible by integration (HTTP 403)',
      'STOPPED at T1 after opening 0 issue(s); fix the cause and rerun: tasks holding their issue are skipped',
    ]);
    assert.equal(gh.ran.length, 1);
    assert.ok([...tasksOf(kit).values()].every((task) => task.ref === null));

    const fixed = new FakeGh();
    assert.deepEqual((await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], fixed, EXIT.ok)).slice(2), ['OPENED T1 gh:acme/web#1', 'OPENED T2 gh:acme/api#1', "DONE opened 2 issue(s) and set each task's ref"]);
  });

  it('says to look on GitHub when gh printed no issue number', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh().failsCreate('acme/web', { end: { kind: 'exited', code: 0 }, stdout: 'created', stderr: '' });
    const lines = await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.failed);
    assert.equal(lines[2], "FAILED T1: gh printed no issue number: look for it on acme/web before a rerun, and set the task's ref if it is there");
  });

  it('opens a design row labelled design and assigns it to the design assignees that may be assigned', async () => {
    const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'], designAssignees: ['MonaLisa', 'outsider'], fields: NO_FIELDS } });
    const added = await kit.run(['add', '--title', 'Private question', '--description', 'private what and why', '--priority', 'p2', '--owner', 'alpha'], AS_LEAD);
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    await kit.files.write(ROWS, issueRow('T1', 'acme/web', 'How should retries work', { type: 'design', priority: 'p3' }));
    const gh = new FakeGh().cannotAssign('acme/web', ['outsider']).spells('MonaLisa');
    assert.deepEqual((await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.ok)).slice(2), [
      'OPENED T1 gh:acme/web#1',
      'UNASSIGNED acme/web: outsider may not be assigned there (not a person with access to it); its 1 issue(s) go without it, at no write: name a login that may under github.designAssignees',
      'ASSIGNED T1 gh:acme/web#1 to MonaLisa',
      "DONE opened 1 issue(s) and set each task's ref",
    ]);
    const writes = gh.ran.filter((request) => request.args.includes('POST')).map(sentOf);
    assert.deepEqual(writes, [
      {
        args: ['api', 'repos/acme/web/issues', '-X', 'POST', '--input', '-'],
        input: JSON.stringify({ title: 'How should retries work', body: teamStamped('Why How should retries work.'), labels: ['design', 'p3'] }),
      },
      { args: issueAssignArgs({ repo: 'acme/web', number: 1 }, ['MonaLisa']) },
    ]);
  });

  it('opens a design row unassigned when no design assignee is named', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const added = await kit.run(['add', '--title', 'Private question', '--description', 'private what and why', '--priority', 'p2', '--owner', 'alpha'], AS_LEAD);
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    await kit.files.write(ROWS, issueRow('T1', 'acme/web', 'How should retries work', { type: 'design' }));
    const gh = new FakeGh();
    assert.deepEqual((await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.ok)).slice(2), ['OPENED T1 gh:acme/web#1', "DONE opened 1 issue(s) and set each task's ref"]);
    assert.ok(gh.ran.every(isIssueCreate));
  });

  it('runs gh for issue creates only', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh();
    await expectRun(kit, ['issue', 'migrate', 'rows.jsonl', '--yes'], gh, EXIT.ok);
    assert.ok(gh.ran.length > 0 && gh.ran.every(isIssueCreate));
  });

  it('opens nothing while GitHub is off on the machine', async () => {
    const kit = await migratingTeam();
    const gh = new FakeGh();
    const result = await kit.run(['issue', 'migrate', 'rows.jsonl', '--yes'], { gh, env: { TEAMRIG_SESSION: 'lead', TEAMRIG_GITHUB: 'off' } });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout.join('\n'), /^OFF /u);
    assert.deepEqual(gh.ran, []);
  });

  it('says a role named in the wording of an issue that opens, in the preview and in the run, and none of a skipped row', async () => {
    for (const run of [[], ['--yes']]) {
      const kit = await migratingTeam();
      await kit.files.write(ROWS, [issueRow('T1', 'acme/web', 'Show who the lead is'), issueRow('T2', 'acme/other', 'Ask the lead')].join('\n'));
      const gh = new FakeGh().holds('acme/web', []);
      const result = await kit.run(['issue', 'migrate', 'rows.jsonl', ...run], { ...AS_LEAD, gh, credentials: new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token') });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      const notes = result.stderr.filter((line) => line.startsWith('NOTE '));
      assert.equal(notes.length, 2, notes.join('\n'));
      assert.match(notes[0] ?? '', /^NOTE T1's title names "the lead": keep it only where it describes the product/u);
      assert.match(notes[1] ?? '', /^NOTE T1's body names "the lead"/u);
    }
  });

  it('refuses a bad row file, naming the line, and a missing one', async () => {
    const kit = await migratingTeam();
    await kit.files.write(ROWS, `\n${issueRow('T1', 'acme/web', 'x', { status: 'open' })}`);
    const bad = await kit.run(['issue', 'migrate', 'rows.jsonl'], { ...AS_LEAD, gh: new FakeGh() });
    assert.equal(bad.code, EXIT.refused);
    assert.match(bad.stdout.join('\n'), /^REFUSED .*rows\.jsonl: line 2: T1: unknown key status$/u);
    const missing = await kit.run(['issue', 'migrate', 'none.jsonl'], { ...AS_LEAD, gh: new FakeGh() });
    assert.equal(missing.code, EXIT.refused);
    assert.match(missing.stdout.join('\n'), /^REFUSED no row file .*none\.jsonl$/u);
  });
});
