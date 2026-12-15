import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { browserCommandOf, browserOpenerOf } from './browser-opener.ts';
import type { ProgramRequest, ProgramResult } from './program-runner.ts';

const URL_WITH_QUERY = 'http://127.0.0.1:4100/open?c=abc&x=1';

describe('browserCommandOf', () => {
  it('runs each system\'s own opener with the URL as one argument', () => {
    assert.deepEqual(browserCommandOf('win32', URL_WITH_QUERY), { program: 'rundll32', args: ['url.dll,FileProtocolHandler', URL_WITH_QUERY] });
    assert.deepEqual(browserCommandOf('darwin', URL_WITH_QUERY), { program: 'open', args: [URL_WITH_QUERY] });
    assert.deepEqual(browserCommandOf('linux', URL_WITH_QUERY), { program: 'xdg-open', args: [URL_WITH_QUERY] });
    assert.deepEqual(browserCommandOf('freebsd', URL_WITH_QUERY), { program: 'xdg-open', args: [URL_WITH_QUERY] });
  });
});

describe('browserOpenerOf', () => {
  const exited = (code: number): ProgramResult => ({ end: { kind: 'exited', code }, stdout: '', stderr: '' });

  it('is true when the opener exits 0, and asks for the platform\'s opener', async () => {
    const asked: ProgramRequest[] = [];
    const open = browserOpenerOf((request) => {
      asked.push(request);
      return Promise.resolve(exited(0));
    }, 'darwin');
    assert.equal(await open(URL_WITH_QUERY), true);
    assert.deepEqual(asked, [{ program: 'open', args: [URL_WITH_QUERY] }]);
  });

  it('is false when the opener fails, is stopped or cannot start', async () => {
    assert.equal(await browserOpenerOf(() => Promise.resolve(exited(3)), 'linux')(URL_WITH_QUERY), false);
    assert.equal(await browserOpenerOf(() => Promise.resolve({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' }), 'linux')(URL_WITH_QUERY), false);
    assert.equal(await browserOpenerOf(() => Promise.reject(new Error('xdg-open is not installed')), 'linux')(URL_WITH_QUERY), false);
  });
});
