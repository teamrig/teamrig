import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isUnsupported, type ProgramRunner } from '../plugin-api/index.ts';
import { hostAsksNothing } from '../ports/host/index.ts';
import { HOST_ADAPTERS } from './adapters.ts';
import { loadShippedHosts } from './host-ports.ts';

const run: ProgramRunner = () => Promise.reject(new Error('no program runs here'));

interface HostRow {
  /** The part of the host's own hook input that says a tool call is about to run. */
  readonly call: Readonly<Record<string, string>>;
  /** Whether the host asks nothing, by the `permission_mode` word its input carries. */
  readonly words: Readonly<Record<string, boolean>>;
}

/** The words two hosts share, and `bypass`, which is teamrig's own name for a mode and no host's word. */
const SHARED_WORDS = { default: false, acceptEdits: false, plan: false, dontAsk: true, bypassPermissions: true, bypass: false };

/** The other two report no mode, so a word that would mean one elsewhere is not read as one there. */
const NO_MODE = { dontAsk: false, bypassPermissions: false };

const ROWS: Readonly<Record<string, HostRow>> = {
  'claude-code': { call: { hook_event_name: 'PreToolUse' }, words: { ...SHARED_WORDS, auto: false } },
  'codex-cli': { call: { hook_event_name: 'PreToolUse' }, words: SHARED_WORDS },
  'antigravity-cli': { call: { hookEventName: 'PreToolUse' }, words: NO_MODE },
  opencode: { call: { __teamrig_host: 'tool.execute.before' }, words: NO_MODE },
};

describe('hostAsksNothing on each host teamrig ships', () => {
  it('has a row for every one of them', () => {
    assert.deepEqual(Object.keys(ROWS).sort(), Object.keys(HOST_ADAPTERS).sort());
  });

  for (const [id, { call, words }] of Object.entries(ROWS)) {
    it(`reads the hook input of ${id}, and takes one with no mode as a host that may ask`, async () => {
      const hooks = (await loadShippedHosts(run))[id]?.ports({ env: {}, platform: 'linux' }).hooks;
      assert.ok(hooks !== undefined && !isUnsupported(hooks));
      const asksNothing = (mode: Readonly<Record<string, string>>): boolean => {
        const event = hooks.parse(JSON.stringify({ ...call, ...mode }));
        assert.ok(event !== undefined);
        assert.equal(event.name, 'tool-start');
        return hostAsksNothing(event);
      };
      const read = Object.keys(words).map((word) => [word, asksNothing({ permission_mode: word })]);
      assert.deepEqual(Object.fromEntries(read), words);
      assert.equal(asksNothing({}), false);
    });
  }
});
