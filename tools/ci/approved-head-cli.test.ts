import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./approved-head-cli.ts', import.meta.url));
const GROUP_ENV = { GITHUB_REPOSITORY: 'acme/web', GITHUB_EVENT_NAME: 'merge_group', HEAD_REF: `gh-readonly-queue/main/pr-12-${'c'.repeat(40)}` };

describe('approved-head cli', () => {
  let repo: TempRepo;
  beforeEach(() => {
    repo = new TempRepo('approved-head');
  });
  afterEach(() => repo.remove());

  it('passes any event but a merge queue group, reading nothing', () => {
    const result = repo.run(CLI, [], { ...GROUP_ENV, GITHUB_EVENT_NAME: 'pull_request', PATH: repo.outside });
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trimEnd(), 'approved-head: a pull_request has no merge queue group to check');
  });

  it('exits 2 outside a GitHub Actions run', () => {
    const result = repo.run(CLI, [], { GITHUB_REPOSITORY: undefined });
    assert.equal(result.status, 2);
    assert.equal(result.stderr.trimEnd(), 'approved-head: needs GITHUB_REPOSITORY (owner/name)');
  });

  it('fails the group, never passes it, when the pull request cannot be read', () => {
    const result = repo.run(CLI, [], { ...GROUP_ENV, PATH: repo.outside });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^approved-head: .*\bgh\b.*ENOENT/m);
  });
});
