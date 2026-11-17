import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostRepoName, RepoRenames } from '../issues/host.ts';
import { testConfig } from '../testing/config.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { testHostIssue as issue } from '../testing/host-issue.ts';
import { testTask } from '../testing/task.ts';
import { GITHUB_TRACKER, importRules, type ImportRules } from './map.ts';
import { formerNames, matchMoved, movedInto, movedLines, underNewNames } from './moved.ts';

const RULES: ImportRules = importRules(testConfig({ github: { repos: ['acme/web'], owners: { octocat: 'bravo' } } }));

/** A host whose rename read records each repository name it is asked for, and fails those a test named. */
class ReadingHost extends FakeIssueHost {
  readonly asked: string[] = [];
  private readonly failing = new Set<string>();
  /** The rename read, always there, so a test reads through it without narrowing the optional capability. */
  readonly reads: RepoRenames;

  constructor() {
    super();
    const own = this.renames;
    this.reads = {
      repoName: (via: string, repo: string): Promise<HostRepoName> => {
        this.asked.push(repo);
        if (this.failing.has(repo)) {
          return Promise.resolve({ kind: 'failed', reason: 'gh timed out' });
        }
        return own === undefined ? Promise.resolve({ kind: 'missing' }) : own.repoName(via, repo);
      },
    };
    this.renames = this.reads;
  }

  failsName(repo: string): this {
    this.failing.add(repo);
    return this;
  }
}

/** The task an earlier sync added for issue `number` of `repo`. */
function imported(id: string, repo: string, number: number) {
  return testTask({ id, title: `Issue ${number}`, owner: 'lead', source: 'github', ref: `gh:${repo}#${number}`, priority: 2 });
}

describe('formerNames', () => {
  it('names each repository outside the listed ones that holds a ref with a number the sync would add, once', () => {
    const tasks = [imported('T1', 'acme/old', 7), imported('T2', 'acme/old', 8), testTask({ id: 'T3', ref: 'gh:acme/web#7' }), testTask({ id: 'T4', ref: 'gh:acme/other#9' }), testTask({ id: 'T5', ref: 'https://example.test/7' })];
    assert.deepEqual(formerNames(tasks, ['acme/web'], new Set([7, 8])), ['acme/old']);
    assert.deepEqual(formerNames(tasks, ['acme/web'], new Set()), []);
  });
});

describe('underNewNames', () => {
  it('reads refs under a former name as the listed repository, and leaves every other task as it is', () => {
    const other = testTask({ id: 'T2', ref: 'gh:acme/other#7' });
    const [moved, kept] = underNewNames([imported('T1', 'acme/old', 7), other], new Map([['acme/old', 'acme/web']]));
    assert.equal(moved?.ref, 'gh:acme/web#7');
    assert.equal(kept, other);
  });
});

describe('movedInto', () => {
  it('keeps the former names the host now knows as the repository, reading each once a run', async () => {
    const host = new ReadingHost().moved('acme/old', 'Acme/Web').moved('acme/elsewhere', 'acme/api');
    const names = new Map<string, HostRepoName>();
    assert.deepEqual(await movedInto(host.reads, 'acme/web', ['acme/old', 'acme/elsewhere', 'acme/gone'], names), { kind: 'read', moved: new Map([['acme/old', 'acme/web']]) });
    assert.deepEqual(await movedInto(host.reads, 'acme/api', ['acme/elsewhere'], names), { kind: 'read', moved: new Map([['acme/elsewhere', 'acme/api']]) });
    assert.deepEqual(host.asked, ['acme/old', 'acme/elsewhere', 'acme/gone']);
  });

  it('fails when a read fails, so no issue it could not tell apart is added', async () => {
    const host = new ReadingHost().failsName('acme/old');
    assert.deepEqual(await movedInto(host.reads, 'acme/web', ['acme/old'], new Map()), { kind: 'failed', reason: 'reading whether acme/old is now acme/web: gh timed out' });
  });
});

describe('movedLines', () => {
  it('says how many tasks hold refs under each former name and how to move them', () => {
    const tasks = [imported('T1', 'acme/old', 7), imported('T2', 'acme/old', 8), imported('T3', 'acme/web', 9)];
    assert.deepEqual(movedLines('acme/web', new Map([['acme/old', 'acme/web']]), tasks), [
      'MOVED acme/old is now acme/web: its issues match the 2 task(s) holding refs under acme/old; teamrig refs apply points them at acme/web',
    ]);
  });
});

describe('matchMoved', () => {
  const READ = { repo: 'acme/web', listed: ['acme/web'] };

  it('matches the tasks holding an issue under the name its repository had before a move as under the repository now', async () => {
    const tasks = [imported('T1', 'acme/old', 7), testTask({ id: 'T2', ref: 'gh:acme/old#8' })];
    const host = new ReadingHost().moved('acme/old', 'acme/web');
    const matched = await matchMoved(host, { ...READ, issues: [issue(7, { title: 'Renamed' }), issue(8), issue(9)], tasks }, RULES, GITHUB_TRACKER, new Map());
    assert.ok(matched.kind === 'matched');
    assert.deepEqual(
      matched.tasks.map((task) => [task.id, task.ref]),
      [
        ['T1', 'gh:acme/web#7'],
        ['T2', 'gh:acme/web#8'],
      ],
    );
    assert.equal(matched.lines.length, 1);
    assert.deepEqual(host.asked, ['acme/old']);
  });

  it('keeps the tasks as they are when the other name is no former name of the repository', async () => {
    const tasks = [imported('T1', 'acme/old', 7)];
    const host = new ReadingHost().moved('acme/old', 'acme/api');
    assert.deepEqual(await matchMoved(host, { ...READ, issues: [issue(7)], tasks }, RULES, GITHUB_TRACKER, new Map()), { kind: 'matched', tasks, lines: [] });
  });

  it('reads no name when the plan adds nothing, and fails the repository when a read fails', async () => {
    const quiet = new ReadingHost();
    const matched = await matchMoved(quiet, { ...READ, issues: [issue(7)], tasks: [imported('T1', 'acme/web', 7), testTask({ id: 'T2', ref: 'gh:acme/old#7' })] }, RULES, GITHUB_TRACKER, new Map());
    assert.ok(matched.kind === 'matched' && matched.lines.length === 0);
    assert.deepEqual(quiet.asked, []);
    const failing = new ReadingHost().failsName('acme/old');
    assert.equal((await matchMoved(failing, { ...READ, issues: [issue(7)], tasks: [imported('T1', 'acme/old', 7)] }, RULES, GITHUB_TRACKER, new Map())).kind, 'failed');
  });

  it('takes each name as it stands on a tracker without the renames capability, reading nothing', async () => {
    const tasks = [imported('T1', 'acme/old', 7)];
    const host = new FakeIssueHost().moved('acme/old', 'acme/web').withoutRenames();
    assert.deepEqual(await matchMoved(host, { ...READ, issues: [issue(7)], tasks }, RULES, GITHUB_TRACKER, new Map()), { kind: 'matched', tasks, lines: [] });
  });
});
