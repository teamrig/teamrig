import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { FakeCredentials, TEST_OWNERS } from '../../../testing/fake-credentials.ts';
import { FakeGh } from '../../../testing/fake-gh.ts';
import { isSecretAlertList, SECRET_ALERT_PAGE, secretAlertListArgs, type GhRunner } from './gh.ts';
import { alertsIn, GitHubSecretAlerts } from './secret-alerts.ts';
import { RepoTokens } from './tokens.ts';

const ENV = { HOME: '/u' };
const REPO = 'acme/web';

function alertsWith(gh: GhRunner): GitHubSecretAlerts {
  return new GitHubSecretAlerts(gh, new RepoTokens(new FakeCredentials().savesTokensFor(TEST_OWNERS), ENV), secretScanner(['tok_[a-z0-9]{8}']));
}

function refusedWith(stderr: string): FakeGh {
  return new FakeGh().answers(REPO, { end: { kind: 'exited', code: 1 }, stdout: '', stderr });
}

describe('GitHubSecretAlerts (T7083)', () => {
  it('reads the open alerts through the allowlisted read, lowest number first, each its number and page alone', async () => {
    const gh = new FakeGh().holdsSecretAlerts(REPO, [7, 3]);
    const read = await alertsWith(gh).openSecretAlerts(REPO);
    assert.deepEqual(read, {
      kind: 'read',
      alerts: [
        { number: 3, url: `https://github.com/${REPO}/security/secret-scanning/3` },
        { number: 7, url: `https://github.com/${REPO}/security/secret-scanning/7` },
      ],
    });
    assert.ok(!JSON.stringify(read).includes('fake-secret'), 'the secret GitHub printed never leaves the adapter');
    assert.ok(!JSON.stringify(read).includes('fake_token'), "the secret's type never leaves the adapter");
    assert.deepEqual(
      gh.ran.map((request) => request.args),
      [secretAlertListArgs(REPO)],
    );
    assert.ok(gh.ran.every((request) => isSecretAlertList(request.args) && request.input === undefined));
  });

  it('comes back blind with the fix when GitHub refuses the token (403) or the list is not there (404)', async () => {
    const noRight = await alertsWith(refusedWith('gh: Resource not accessible by personal access token (HTTP 403)\n')).openSecretAlerts(REPO);
    assert.ok(noRight.kind === 'blind' && noRight.reason.includes('set Secret scanning alerts to Read'), JSON.stringify(noRight));
    const off = await alertsWith(refusedWith('gh: Not Found (HTTP 404)\n')).openSecretAlerts(REPO);
    assert.ok(off.kind === 'blind' && off.reason.includes(`secret scanning is off for ${REPO}`), JSON.stringify(off));
  });

  it('fails on a refused login, on another exit, on a page it cannot read and on a full page', async () => {
    const login = await alertsWith(refusedWith('gh: Bad credentials (HTTP 401)\n')).openSecretAlerts(REPO);
    assert.ok(login.kind === 'failed' && login.reason.includes('expired or revoked'), JSON.stringify(login));
    const other = await alertsWith(refusedWith('gh: Server Error (HTTP 500) tok_abcdefgh\n')).openSecretAlerts(REPO);
    assert.ok(other.kind === 'failed' && !other.reason.includes('tok_abcdefgh'), JSON.stringify(other));
    const garbled = await alertsWith(new FakeGh().answers(REPO, { end: { kind: 'exited', code: 0 }, stdout: '{"message":"x"}', stderr: '' })).openSecretAlerts(REPO);
    assert.deepEqual(garbled, { kind: 'failed', reason: `gh printed no list of alerts for the open secret-scanning alerts of ${REPO}` });
    const numbers = Array.from({ length: SECRET_ALERT_PAGE }, (_, index) => index + 1);
    const full = await alertsWith(new FakeGh().holdsSecretAlerts(REPO, numbers)).openSecretAlerts(REPO);
    assert.ok(full.kind === 'failed' && full.reason.includes(`${String(SECRET_ALERT_PAGE)} or more open secret-scanning alerts`), JSON.stringify(full));
  });
});

describe('alertsIn', () => {
  it('reads nothing from a page it cannot trust whole: no list, a bad number, a page off https', () => {
    assert.equal(alertsIn('not json'), undefined);
    assert.equal(alertsIn('{}'), undefined);
    assert.equal(alertsIn(JSON.stringify([{ number: 0, html_url: 'https://github.com/a/b/security/secret-scanning/0' }])), undefined);
    assert.equal(alertsIn(JSON.stringify([{ number: 1.5, html_url: 'https://github.com/a/b/security/secret-scanning/1' }])), undefined);
    assert.equal(alertsIn(JSON.stringify([{ number: 1, html_url: 'javascript:alert(1)' }])), undefined);
    assert.deepEqual(alertsIn('[]'), []);
  });
});
