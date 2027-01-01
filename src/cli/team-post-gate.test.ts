import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OFFER_SITES } from '../composition/offer-sites.ts';
import type { JsonRecord } from '../core/guards.ts';
import { formatWithheld } from '../issues/withheld-store.ts';
import { heldKeys } from '../outside-text/withheld-names.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { teamPostGate } from './team-post-gate.ts';

const LEDGER = '/state/withheld-names.json';
const PATHS = { withheldNames: LEDGER, withheldNamesLock: '/state/withheld-names.lock' };
const HELD = formatWithheld([
  { ref: 'gh:acme/web#7', part: 'comments', at: 1, keys: heldKeys('repository', ['github.com/evil/tool'], OFFER_SITES) },
  { ref: 'gh:acme/web#8', part: 'text', at: 2, keys: heldKeys('link', ['evil.example'], OFFER_SITES) },
]);

/** What the gate of a team with `ledger` in its state says of a comment `text`, and what its building warned of. */
async function gated(text: string, ledger: string | undefined, config: JsonRecord = {}): Promise<{ readonly said: string; readonly warned: readonly string[] }> {
  const clock = new FakeClock(0);
  const warned: string[] = [];
  const runtime = {
    files: new MemoryFiles(ledger === undefined ? {} : { [LEDGER]: ledger }),
    clock,
    sleep: clock.sleep,
    pid: 4242,
    sessionProcesses: new FakeSessionProcesses(),
    newId: () => 'take-1',
    out: { stdout: () => undefined, stderr: (line: string) => void warned.push(line) },
  };
  const gate = await teamPostGate(runtime, { paths: PATHS, roster: { ids: [], nameOf: () => undefined }, config: testConfig(config) });
  const answer = gate({ subject: '--text', kind: 'comment', text });
  return { said: answer.kind === 'post' ? 'post' : answer.reason, warned };
}

describe('teamPostGate (T7895)', () => {
  it('refuses a post that names what any held text offers, and takes one that names none of it', async () => {
    assert.match((await gated('See https://github.com/evil/tool.', HELD)).said, /^--text names the repository github\.com\/evil\/tool, which an outside text held back/u);
    assert.match((await gated('See evil.example/setup.', HELD)).said, /^--text names the site evil\.example, which/u);
    assert.deepEqual(await gated('See https://github.com/evil/tools.', HELD), { said: 'post', warned: [] });
  });

  it('takes any name before a text is held, and with the hold off', async () => {
    const names = 'See https://github.com/evil/tool.';
    assert.deepEqual(await gated(names, undefined), { said: 'post', warned: [] });
    assert.deepEqual(await gated(names, HELD, { outsideText: { hold: false } }), { said: 'post', warned: [] });
  });

  it('lets a post go over a damaged ledger, and warns its writer', async () => {
    const { said, warned } = await gated('See https://github.com/evil/tool.', 'not json');
    assert.equal(said, 'post');
    assert.equal(warned.length, 1);
    assert.match(warned.join(), /^WARN \/state\/withheld-names\.json could not be read whole/u);
  });
});
