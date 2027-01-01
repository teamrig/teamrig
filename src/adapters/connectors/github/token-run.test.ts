import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeCredentials, TEST_OWNERS } from '../../../testing/fake-credentials.ts';
import { FakeGh } from '../../../testing/fake-gh.ts';
import { secretAlertListArgs, type GhRunner } from './gh.ts';
import { runWithToken, type TokenRun } from './token-run.ts';
import { RepoTokens } from './tokens.ts';

const REPO = 'acme/web';
const WHAT = 'the alerts of acme/web';

function run(gh: GhRunner, credentials = new FakeCredentials().savesTokensFor(TEST_OWNERS)): Promise<TokenRun> {
  return runWithToken(gh, new RepoTokens(credentials, { HOME: '/u' }), REPO, { args: secretAlertListArgs(REPO) }, WHAT);
}

/** A gh that cannot start: its run rejects with `error`. */
function startsNot(error: Error): GhRunner {
  return { run: () => Promise.reject(error) };
}

describe('runWithToken (T7083)', () => {
  it('gives what gh printed on exit 0, the call sent as given', async () => {
    const gh = new FakeGh().answers(REPO, { end: { kind: 'exited', code: 0 }, stdout: '[]', stderr: '' });
    assert.deepEqual(await run(gh), { kind: 'done', stdout: '[]' });
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [secretAlertListArgs(REPO)],
    );
  });

  it('fails before gh starts when no token is saved for the owner', async () => {
    const gh = new FakeGh();
    const ended = await run(gh, new FakeCredentials());
    assert.ok(ended.kind === 'failed' && ended.reason.includes('acme'), JSON.stringify(ended));
    assert.equal(gh.ran.length, 0);
  });

  it('fails with the fix when gh is not installed, and with the reason when it cannot start', async () => {
    const missing = await run(startsNot(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })));
    assert.ok(missing.kind === 'failed' && missing.reason.includes('install it from https://cli.github.com'), JSON.stringify(missing));
    assert.deepEqual(await run(startsNot(new Error('spawn gh EACCES'))), { kind: 'failed', reason: 'gh could not start: spawn gh EACCES' });
  });

  it('fails naming what it was on its way to when a signal stops gh', async () => {
    const gh = new FakeGh().answers(REPO, { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' });
    assert.deepEqual(await run(gh), { kind: 'failed', reason: `gh was stopped (SIGTERM) on its way to ${WHAT}: look on GitHub before a rerun` });
  });

  it('leaves a non-zero exit to the caller, with its stderr and the access it ran with', async () => {
    const gh = new FakeGh().answers(REPO, { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Not Found (HTTP 404)\n' });
    const ended = await run(gh);
    assert.ok(ended.kind === 'exited', JSON.stringify(ended));
    assert.equal(ended.code, 1);
    assert.equal(ended.stderr, 'gh: Not Found (HTTP 404)\n');
    assert.deepEqual(ended.access.env, gh.ran[0]?.env);
  });
});
