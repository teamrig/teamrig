import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultBranchIn, latestRunIn } from './workflow-runs.ts';

const SHA = 'a'.repeat(40);
const RUN = { id: 48167767011, status: 'completed', conclusion: 'failure', html_url: 'https://github.com/acme/web/actions/runs/48167767011', head_sha: SHA, updated_at: '2030-01-08T09:12:44Z' };

function page(runs: readonly unknown[]): string {
  return JSON.stringify({ total_count: runs.length, workflow_runs: runs });
}

describe('defaultBranchIn', () => {
  it('reads the default branch of a repository', () => {
    assert.equal(defaultBranchIn(JSON.stringify({ full_name: 'acme/web', default_branch: 'main' })), 'main');
    assert.equal(defaultBranchIn(JSON.stringify({ default_branch: 'release/2.x' })), 'release/2.x');
  });

  it('reads none from anything else', () => {
    for (const wrong of ['', 'not json', '[]', JSON.stringify({}), JSON.stringify({ default_branch: 7 }), JSON.stringify({ default_branch: 'a b' }), JSON.stringify({ default_branch: 'main\n' })]) {
      assert.equal(defaultBranchIn(wrong), undefined, wrong);
    }
  });
});

describe('latestRunIn', () => {
  it('reads the newest run of the page', () => {
    assert.deepEqual(latestRunIn(page([RUN, { ...RUN, id: 1, conclusion: 'success' }])), {
      kind: 'run',
      id: 48167767011,
      conclusion: 'failure',
      url: 'https://github.com/acme/web/actions/runs/48167767011',
      sha: SHA,
      endedAt: '2030-01-08T09:12:44Z',
    });
  });

  it('reads none from an empty page', () => {
    assert.deepEqual(latestRunIn(page([])), { kind: 'none' });
  });

  it('reads nothing from a page or run of another shape, so the read fails rather than passes', () => {
    const wrong = [
      'not json',
      JSON.stringify({ total_count: 0 }),
      page(['run']),
      page([{ ...RUN, id: 0 }]),
      page([{ ...RUN, id: '7' }]),
      page([{ ...RUN, conclusion: null }]),
      page([{ ...RUN, conclusion: 'Failure!' }]),
      page([{ ...RUN, html_url: 'https://example.com/run' }]),
      page([{ ...RUN, html_url: 'https://github.com/acme/web/runs/1\nnext' }]),
      page([{ ...RUN, head_sha: 'abc' }]),
      page([{ ...RUN, updated_at: undefined }]),
      page([{ ...RUN, updated_at: '2030-01-08 09:12:44' }]),
      page([{ ...RUN, updated_at: '2030-13-45T09:12:44Z' }]),
    ];
    for (const stdout of wrong) {
      assert.equal(latestRunIn(stdout), undefined, stdout);
    }
  });
});
