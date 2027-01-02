import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSignIn } from './fake-sign-in.ts';

describe('FakeSignIn', () => {
  it('runs a held task at once with its own deadline signal, recording the name', async () => {
    const signIn = new FakeSignIn();
    const aborted = await signIn.lock.hold('jira-example', async (signal) => {
      signIn.deadline.abort();
      return signal.aborted;
    });
    assert.equal(aborted, true);
    assert.deepEqual(signIn.held, ['jira-example']);
  });

  it('answers listens with the scripted results in order, then a timeout', async () => {
    const signIn = new FakeSignIn().answers({ kind: 'code', code: 'abc' }, { kind: 'refused', why: 'denied' });
    const first = await signIn.listen.listen(8765, 'state-1', 1_000);
    const second = await signIn.listen.listen(8765, 'state-2');
    const third = await signIn.listen.listen(8765, 'state-3');
    assert.deepEqual(await first.result, { kind: 'code', code: 'abc' });
    assert.deepEqual(await second.result, { kind: 'refused', why: 'denied' });
    assert.deepEqual(await third.result, { kind: 'timeout' });
    assert.equal(first.port, 8765);
    assert.deepEqual(signIn.listens, [
      { port: 8765, state: 'state-1', waitMs: 1_000 },
      { port: 8765, state: 'state-2', waitMs: undefined },
      { port: 8765, state: 'state-3', waitMs: undefined },
    ]);
  });

  it('records each opened URL and answers opened, or what it was set to', async () => {
    const signIn = new FakeSignIn();
    assert.deepEqual(await signIn.open.open('https://example.com/a'), { kind: 'opened' });
    signIn.opens({ kind: 'not-opened', why: 'no display' });
    assert.deepEqual(await signIn.open.open('https://example.com/b'), { kind: 'not-opened', why: 'no display' });
    assert.deepEqual(signIn.opened, ['https://example.com/a', 'https://example.com/b']);
  });
});
