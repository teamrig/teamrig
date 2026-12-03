import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Env } from './home.ts';
import type { PathKind, PathProbe } from './path-probe.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from './program-runner.ts';
import { isOpenableUrl, type OpenOutcome, urlOpenerOf } from './url-opener.ts';

/** Put after a URL's userinfo from here, so the repository's scrub does not read `user@host` as an e-mail address. */
const AUTH_HOST = 'auth.atlassian.com';
const URL_ = 'https://auth.atlassian.com/authorize?audience=api.atlassian.com&client_id=abc&state=s%26t&code_challenge=x-y_z';

/** Files that are there, by absolute path. */
class Present implements PathProbe {
  private readonly files: ReadonlySet<string>;

  constructor(files: readonly string[]) {
    this.files = new Set(files);
  }

  async kind(path: string): Promise<PathKind> {
    return this.files.has(path) ? 'file' : 'none';
  }
}

/** A runner that records each request and ends as told. */
class Runs {
  readonly asked: ProgramRequest[] = [];
  private readonly ending: ProgramResult | Error;

  constructor(ending: ProgramResult | Error = { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' }) {
    this.ending = ending;
  }

  run: ProgramRunner = async (request) => {
    this.asked.push(request);
    if (this.ending instanceof Error) {
      throw this.ending;
    }
    return this.ending;
  };
}

async function openOn(platform: NodeJS.Platform, env: Env, files: readonly string[], runs: Runs = new Runs()): Promise<{ readonly outcome: OpenOutcome; readonly runs: Runs }> {
  const outcome = await urlOpenerOf({ platform, env, probe: new Present(files), run: runs.run }).open(URL_);
  return { outcome, runs };
}

describe('isOpenableUrl', () => {
  it('takes a normalized https URL', () => {
    assert.equal(isOpenableUrl(URL_), true);
  });

  it('refuses another scheme, an unparsed or unnormalized URL, credentials, spaces, quotes and control characters', () => {
    for (const url of ['http://auth.atlassian.com/authorize', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', 'https://auth.atlassian.com', `https://u:p@${AUTH_HOST}/`, 'https://auth.atlassian.com/a b', 'https://auth.atlassian.com/a"b', 'https://auth.atlassian.com/a\nb', 'HTTPS://auth.atlassian.com/']) {
      assert.equal(isOpenableUrl(url), false, url);
    }
  });
});

describe('urlOpenerOf', () => {
  it('starts rundll32 from %SystemRoot% on Windows, the URL one argument', async () => {
    const program = 'C:\\Windows\\System32\\rundll32.exe';
    const { outcome, runs } = await openOn('win32', { SystemRoot: 'C:\\Windows' }, [program]);
    assert.deepEqual(outcome, { kind: 'opened' });
    assert.deepEqual(runs.asked, [{ program, args: ['url.dll,FileProtocolHandler', URL_] }]);
  });

  it('opens nothing on Windows without an absolute %SystemRoot% or its rundll32', async () => {
    assert.equal((await openOn('win32', {}, ['C:\\Windows\\System32\\rundll32.exe'])).outcome.kind, 'not-opened');
    assert.equal((await openOn('win32', { SystemRoot: 'Windows' }, ['Windows\\System32\\rundll32.exe'])).outcome.kind, 'not-opened');
    const { outcome, runs } = await openOn('win32', { SystemRoot: 'C:\\Windows' }, []);
    assert.equal(outcome.kind, 'not-opened');
    assert.deepEqual(runs.asked, []);
  });

  it('starts /usr/bin/open on macOS', async () => {
    const { runs } = await openOn('darwin', {}, ['/usr/bin/open']);
    assert.deepEqual(runs.asked, [{ program: '/usr/bin/open', args: [URL_] }]);
  });

  it('tries /usr/bin/xdg-open before PATH on Linux, and PATH after it', async () => {
    const first = await openOn('linux', { DISPLAY: ':0', PATH: '/opt/tools/bin:/usr/bin' }, ['/usr/bin/xdg-open', '/opt/tools/bin/xdg-open']);
    assert.deepEqual(first.runs.asked.map((one) => one.program), ['/usr/bin/xdg-open']);
    const second = await openOn('linux', { WAYLAND_DISPLAY: 'wayland-0', PATH: '/opt/x/bin' }, ['/opt/x/bin/xdg-open']);
    assert.deepEqual(second.runs.asked.map((one) => one.program), ['/opt/x/bin/xdg-open']);
  });

  it('opens nothing on a Linux machine with no display: the caller prints the URL', async () => {
    const { outcome, runs } = await openOn('linux', { PATH: '/usr/bin' }, ['/usr/bin/xdg-open']);
    assert.equal(outcome.kind, 'not-opened');
    assert.deepEqual(runs.asked, []);
  });

  it('reports an opener that fails or does not start as not opened, printing none of its output', async () => {
    const failed = await openOn('darwin', {}, ['/usr/bin/open'], new Runs({ end: { kind: 'exited', code: 1 }, stdout: URL_, stderr: URL_ }));
    assert.deepEqual(failed.outcome, { kind: 'not-opened', why: 'the browser opener failed' });
    const missing = await openOn('darwin', {}, ['/usr/bin/open'], new Runs(new Error('spawn ENOENT')));
    assert.deepEqual(missing.outcome, { kind: 'not-opened', why: 'the browser opener did not start' });
  });

  it('refuses a URL that is not plain https before starting anything', async () => {
    const runs = new Runs();
    const opener = urlOpenerOf({ platform: 'darwin', env: {}, probe: new Present(['/usr/bin/open']), run: runs.run });
    await assert.rejects(opener.open('file:///etc/passwd'), /only a plain https URL/);
    assert.deepEqual(runs.asked, []);
  });
});
