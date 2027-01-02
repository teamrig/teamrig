import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./doc-links-cli.ts', import.meta.url));

describe('doc-links cli', () => {
  let template: TempRepo;
  let repo: TempRepo;
  let mainSha: string;

  /** Commits every change in the work tree of `at`; returns the new commit's sha. */
  function commit(at: TempRepo, message: string): string {
    at.git('add', '-A');
    at.git('commit', '-q', '-m', message);
    return at.git('rev-parse', 'HEAD').trim();
  }

  /** Runs the check as GitHub Actions does, for the event `payload`. */
  function runOnGithub(name: string, payload: object): CliRun {
    const event = join(repo.outside, 'event.json');
    writeFileSync(event, JSON.stringify(payload));
    return repo.run(CLI, ['--github'], { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: event, GITHUB_SHA: repo.git('rev-parse', 'HEAD').trim() });
  }

  before(() => {
    template = new TempRepo('doc-links').init();
    template.write('src/queue.ts', 'one\n');
    template.write('docs/queue.md', '# Queue\n\n<!-- describes: src/queue.ts -->\n\nSteps wait.\n');
    mainSha = commit(template, 'first');
    template.git('branch', '-M', 'main');
    template.git('update-ref', 'refs/remotes/origin/main', mainSha);
    template.git('checkout', '-q', '-b', 'change');
  });
  after(() => template.remove());
  beforeEach(() => {
    repo = new TempRepo('doc-links').copyFrom(template);
  });
  afterEach(() => repo.remove());

  it('fails a change of described code that leaves its page, compared with origin/main by default', () => {
    repo.write('src/queue.ts', 'two\n');
    commit(repo, 'change the queue');
    const failed = repo.run(CLI);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stdout, /^doc-links: this change changes code .*docs\/queue\.md:3 "Queue" \(src\/queue\.ts\)\. .*"Docs-unchanged: <why>"; the doc links check holds a branch/);
  });

  it('passes once the page changes too, or a commit says why it still holds', () => {
    repo.write('src/queue.ts', 'two\n');
    commit(repo, 'change the queue\n\nDocs-unchanged: the page names no count');
    const excused = repo.run(CLI, ['--base', 'main']);
    assert.equal(excused.status, 0, excused.stdout);
    repo.write('docs/queue.md', '# Queue\n\n<!-- describes: src/queue.ts -->\n\nSteps wait in line.\n');
    repo.git('add', '-A');
    repo.git('commit', '-q', '--amend', '-m', 'change the queue');
    const updated = repo.run(CLI, ['--base', 'main']);
    assert.equal(updated.status, 0, updated.stdout);
    assert.equal(updated.stdout, 'doc-links: no page is left behind by the code changed in main..HEAD\n');
  });

  it("weighs a pull request's own commits with --github, not what main changed beside it in the merge commit", () => {
    repo.write('src/other.ts', 'one\n');
    const head = commit(repo, 'add other code');
    repo.git('checkout', '-q', 'main');
    repo.write('src/queue.ts', 'two\n');
    commit(repo, 'main changes the queue');
    repo.git('merge', '-q', '--no-edit', 'change');
    const result = runOnGithub('pull_request', { pull_request: { base: { sha: mainSha }, head: { sha: head } } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });

  it('has nothing to compare for a push that creates a branch', () => {
    const result = runOnGithub('push', { before: '0'.repeat(40), after: mainSha });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'doc-links: no base commit to compare with (a new branch), nothing to check\n');
  });

  it('exits 2 on an unknown option, and holds the change when git cannot find the base', () => {
    const unknown = repo.run(CLI, ['--bogus']);
    assert.equal(unknown.status, 2, unknown.stdout);
    assert.match(unknown.stderr, /^doc-links: Unknown option '--bogus'/);
    const missing = repo.run(CLI, ['--base', 'no-such-branch']);
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stdout, /^doc-links: could not read what this change changes against no-such-branch/);
  });
});
