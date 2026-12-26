import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toJsonlLine } from '../core/jsonl.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { HEADLESS_IDLE_WARN_MS, headlessIdleWarnings } from './headless-idle-check.ts';

const PATHS = {
  headlessLock: '/team/state/headless/runner.lock',
  headlessKey: '/team/state/headless/runner.key',
  headlessSessions: '/team/state/headless/sessions.json',
};
const PID = 4242;
const NO_SESSION = toJsonlLine({ v: 1, sessions: [] });

interface Case {
  /** The session list's text; undefined for none. */
  readonly list?: string | undefined;
  readonly lock?: string;
  readonly running?: boolean;
  /** How long ago the runner started and its list last changed. */
  readonly idleMs?: number;
}

async function warned({ list = NO_SESSION, lock = JSON.stringify({ pid: PID, at: 0, id: 'a' }), running = true, idleMs = HEADLESS_IDLE_WARN_MS }: Case = {}): Promise<string[]> {
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const files = new MemoryFiles({ [PATHS.headlessLock]: lock, [PATHS.headlessKey]: 'secret', [PATHS.headlessSessions]: list }, clock);
  // The check needs the key file's time alone, so opening it fails the case.
  files.denyRead(PATHS.headlessKey);
  clock.advance(idleMs);
  const warnings = await headlessIdleWarnings({ files, alive: (pid) => running && pid === PID, now: clock.now() }, PATHS);
  return warnings.map(({ text }) => text);
}

describe('headlessIdleWarnings (T7985)', () => {
  it('names a runner that still runs long after it owned its last session, without reading its key', async () => {
    const [text = '', ...more] = await warned();
    assert.deepEqual(more, []);
    assert.match(text, /^HEADLESS-IDLE process 4242 .* has owned none for 5 minutes, though it ends by itself after 1:/);
  });

  it('leaves alone one that may still end by itself, and one that is gone', async () => {
    assert.deepEqual(await warned({ idleMs: HEADLESS_IDLE_WARN_MS - 1 }), []);
    assert.deepEqual(await warned({ running: false }), []);
    assert.deepEqual(await warned({ lock: 'torn' }), []);
  });

  it('says nothing while the list may name a session: a damaged entry, a damaged list, a newer format', async () => {
    assert.deepEqual(await warned({ list: toJsonlLine({ v: 1, sessions: [{ id: 'dev' }] }) }), []);
    assert.deepEqual(await warned({ list: toJsonlLine({ v: 1 }) }), []);
    assert.deepEqual(await warned({ list: toJsonlLine({ v: 99, sessions: [] }) }), []);
  });

  it('counts from the start of a runner that never had a list, and says nothing on a team with no runner', async () => {
    const clock = new FakeClock('2030-01-08T10:00:00Z');
    const files = new MemoryFiles({ [PATHS.headlessLock]: JSON.stringify({ pid: PID, at: 0, id: 'a' }), [PATHS.headlessKey]: 'secret' }, clock);
    const look = (over: MemoryFiles): Promise<unknown[]> => headlessIdleWarnings({ files: over, alive: () => true, now: clock.now() }, PATHS);
    assert.equal((await look(files)).length, 0);
    clock.advance(HEADLESS_IDLE_WARN_MS);
    assert.equal((await look(files)).length, 1);
    assert.equal((await look(new MemoryFiles())).length, 0);
  });
});
