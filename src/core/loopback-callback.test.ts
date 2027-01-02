import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { judgeCallback, judgeRedirect } from './loopback-callback.ts';

const PORT = 8765;
const STATE = 'state-1234';
const HOST = `127.0.0.1:${PORT}`;

describe('judgeRedirect', () => {
  it('takes the code when the state matches', () => {
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE, code: 'c0de' }), STATE), { kind: 'code', code: 'c0de' });
  });

  it('refuses a missing or wrong state before reading anything else', () => {
    for (const query of [{ code: 'c0de' }, { state: 'state-1235', code: 'c0de' }, { state: 'state-123', code: 'c0de' }, { state: '', error: 'access_denied' }]) {
      assert.deepEqual(judgeRedirect(new URLSearchParams(query), STATE), { kind: 'refused', why: 'state' }, JSON.stringify(query));
    }
  });

  it('refuses a denied sign-in and one with no code', () => {
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE, error: 'access_denied', code: 'c0de' }), STATE), { kind: 'refused', why: 'denied' });
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE }), STATE), { kind: 'refused', why: 'no-code' });
    assert.deepEqual(judgeRedirect(new URLSearchParams({ state: STATE, code: '' }), STATE), { kind: 'refused', why: 'no-code' });
  });
});

describe('judgeCallback', () => {
  const callback = `/callback?state=${STATE}&code=c0de`;

  it('answers a GET of /callback on either loopback Host name', () => {
    for (const host of [HOST, `localhost:${PORT}`]) {
      assert.deepEqual(judgeCallback({ method: 'GET', url: callback, host }, PORT, STATE), { kind: 'answer', outcome: { kind: 'code', code: 'c0de' } });
    }
  });

  it('ignores another method, path, Host or port, so the wait goes on', () => {
    const ignored = [
      { method: 'POST', url: callback, host: HOST },
      { method: 'HEAD', url: callback, host: HOST },
      { method: 'GET', url: `/other?state=${STATE}&code=c0de`, host: HOST },
      { method: 'GET', url: `/callback/x?state=${STATE}`, host: HOST },
      { method: 'GET', url: callback, host: 'evil.example:8765' },
      { method: 'GET', url: callback, host: '127.0.0.1:9999' },
      { method: 'GET', url: callback, host: '127.0.0.1' },
      { method: 'GET', url: callback, host: undefined },
      { method: 'GET', url: `//evil.example/callback?state=${STATE}`, host: HOST },
      { method: 'GET', url: undefined, host: HOST },
    ];
    for (const one of ignored) {
      assert.deepEqual(judgeCallback(one, PORT, STATE), { kind: 'ignore' }, JSON.stringify(one));
    }
  });

  it('answers a wrong state on /callback as refused, which consumes the sign-in', () => {
    assert.deepEqual(judgeCallback({ method: 'GET', url: '/callback?state=nope&code=c0de', host: HOST }, PORT, STATE), { kind: 'answer', outcome: { kind: 'refused', why: 'state' } });
  });
});
