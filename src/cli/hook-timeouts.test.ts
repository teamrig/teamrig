import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, isStringArray } from '../core/guards.ts';
import { GUARD_LIMIT_MS, guardLimitMs } from './guard-runner.ts';
import { WAKE_WAIT_MS } from './commands/hook-refresh-wake.ts';
import { HOOK_OUTPUT_MARGIN_MS, HOOK_TIMEOUT_MS, hookLockDeadline, SESSION_START_LIMIT_MS } from './hook-timeouts.ts';
import { COMMAND_FLAGS } from './run.ts';
import { CLEAR_TIMEOUT_MS } from '../mod/clear-hand.ts';
import { HAND_TRACE_TIMEOUT_MS } from '../mod/hand-watch.ts';
import { MEETING_PANEL_TIMEOUT_MS } from '../mod/meeting-panel-hand.ts';
import { MEETING_TIMEOUT_MS } from '../mod/meeting-hand.ts';
import { NEEDS_YOU_TIMEOUT_MS } from '../mod/needs-you-hand.ts';
import { REFRESH_TIMEOUT_MS } from '../mod/refresh-hand.ts';
import { TIMEOUT_MS as SLASH_TIMEOUT_MS } from '../mod/slash-hand.ts';
import { UPDATE_APPLY_TIMEOUT_MS, UPDATE_CHECK_TIMEOUT_MS } from '../mod/update-hand.ts';
import { WAKE_TIMEOUT_MS } from '../mod/wake-hand.ts';
import { CLEAR_TAKEN_WAIT_MS } from '../refresh/restart.ts';
import { PUT_BACK_GRACE_MS, PUT_BACK_MIN_MS } from '../wake/asks.ts';

interface ManifestHook {
  readonly args?: readonly string[];
  readonly timeout?: number;
}

/** One hooks.json entry: its args and timeout where they have their types, left out where not. */
function manifestHook(entry: unknown): ManifestHook {
  assert.ok(isRecord(entry), `a hooks.json entry is an object: ${JSON.stringify(entry)}`);
  const { args, timeout } = entry;
  return { ...(isStringArray(args) ? { args } : {}), ...(typeof timeout === 'number' ? { timeout } : {}) };
}

/** Every entry of hooks.json, each event's groups in order. */
function manifestHooks(manifest: unknown): ManifestHook[] {
  const events = isRecord(manifest) ? manifest['hooks'] : undefined;
  assert.ok(isRecord(events), 'hooks.json holds its hooks by event');
  const hooks: ManifestHook[] = [];
  for (const groups of Object.values(events)) {
    const list: unknown = groups;
    assert.ok(Array.isArray(list), 'each event holds a list of groups');
    for (const group of list) {
      const entries: unknown = isRecord(group) ? group['hooks'] : undefined;
      assert.ok(Array.isArray(entries), 'each group holds a list of hooks');
      hooks.push(...entries.map(manifestHook));
    }
  }
  return hooks;
}

/** Every entry of the plugin's own hooks.json. */
async function shippedHooks(): Promise<ManifestHook[]> {
  const manifest: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8'));
  return manifestHooks(manifest);
}

/** Each hook name hooks.json runs, with the shortest limit its runs get: the guard runner's for a guard-main.js run. */
async function manifestLimits(): Promise<Map<string, number>> {
  const limits = new Map<string, number>();
  for (const hook of await shippedHooks()) {
    const [script = '', ...line] = hook.args ?? [];
    const [word, name] = line;
    assert.equal(word, 'hook', `a hooks.json entry runs a hook: ${JSON.stringify(hook.args)}`);
    assert.ok(name !== undefined && hook.timeout !== undefined, `hook ${String(name)} names its timeout`);
    const limit = script.endsWith('/guard-main.js') ? Math.min(guardLimitMs(line), hook.timeout * 1000) : hook.timeout * 1000;
    limits.set(name, Math.min(limit, limits.get(name) ?? limit));
  }
  return limits;
}

describe('HOOK_TIMEOUT_MS (#737)', () => {
  it("never holds more than hooks.json gives a hook it runs, a guard's being the runner's (T7817)", async () => {
    const limits = await manifestLimits();
    // Named hooks, not a count: sets (`hook guards`, `hook after`) fold many hooks into one entry (T5821).
    assert.ok(limits.has('session-start') && limits.has('guards') && limits.has('after'), 'hooks.json was read');
    for (const [name, limit] of limits) {
      const held = HOOK_TIMEOUT_MS[name];
      assert.ok(held !== undefined && held <= limit, `hook ${name}: ${String(held)} ms held, ${limit} ms given`);
    }
  });

  it('knows when hooks.json has cut a start, in its own hook or at a prompt (T8093)', async () => {
    const limits = await manifestLimits();
    assert.equal(limits.get('session-start'), SESSION_START_LIMIT_MS);
    const prompt = limits.get('inbox-reminder');
    assert.ok(prompt !== undefined && prompt <= SESSION_START_LIMIT_MS, `the prompt hook has ${String(prompt)} ms`);
  });

  it("holds the limit the plugin's mod gives the hooks its hands run", () => {
    const hands: Readonly<Record<string, number>> = {
      'wake-check': WAKE_TIMEOUT_MS,
      'wake-dropped': WAKE_TIMEOUT_MS,
      'meeting-due': MEETING_TIMEOUT_MS,
      'meeting-panel': MEETING_PANEL_TIMEOUT_MS,
      'needs-you': NEEDS_YOU_TIMEOUT_MS,
      'needs-you-focus': NEEDS_YOU_TIMEOUT_MS,
      'refresh-mid': REFRESH_TIMEOUT_MS,
      'compact-check': REFRESH_TIMEOUT_MS,
      'update-check': UPDATE_CHECK_TIMEOUT_MS,
      'update-dismiss': UPDATE_CHECK_TIMEOUT_MS,
      'update-apply': UPDATE_APPLY_TIMEOUT_MS,
      'slash-command': SLASH_TIMEOUT_MS,
      'clear-dir': CLEAR_TIMEOUT_MS,
      'clear-claim': CLEAR_TIMEOUT_MS,
      'hand-trace': HAND_TRACE_TIMEOUT_MS,
    };
    for (const [name, limit] of Object.entries(hands)) {
      assert.equal(HOOK_TIMEOUT_MS[name], limit, `hook ${name}`);
    }
  });

  it("gives the prompt hook the time a dropped wake's put-back asks allow it to mark their lines as shown, over before one is judged", async () => {
    const given = (await shippedHooks()).filter(({ args }) => args?.includes('inbox-reminder') === true).map(({ timeout }) => timeout);
    assert.deepEqual(given, [PUT_BACK_GRACE_MS / 1000]);
    assert.ok(PUT_BACK_GRACE_MS <= PUT_BACK_MIN_MS, 'the prompt hook may still run when the ask is judged');
  });

  it('gives a tool end, failed or not, the time of the other hooks, so a loaded host cuts none short (#4003)', async () => {
    const given = (await shippedHooks()).filter(({ args }) => args?.includes('tool-end') === true).map(({ timeout }) => timeout);
    assert.deepEqual(given, [60, 60]);
  });

  it("starts both late takes of a refresh only once the SessionStart hook's own limit in hooks.json is over (#2999)", async () => {
    // hooks.json's limits, not HOOK_TIMEOUT_MS: that holds the shortest limit any setup gives, and the hook may run longer.
    const limits = await manifestLimits();
    const start = limits.get('session-start') ?? Infinity;
    const wake = limits.get('refresh-wake') ?? 0;
    assert.ok(WAKE_WAIT_MS > start, `the wake takes at ${WAKE_WAIT_MS} ms, session-start may run ${start} ms`);
    assert.ok(WAKE_WAIT_MS < wake, `the wake takes at ${WAKE_WAIT_MS} ms, inside its own ${wake} ms`);
    assert.ok((hookLockDeadline('hook refresh-wake', 0) ?? 0) > WAKE_WAIT_MS, 'and may still wait for a lock then');
    // The runner counts from the claim, and the hand that runs the /clear has its own time after that.
    const over = CLEAR_TIMEOUT_MS + start;
    assert.ok(CLEAR_TAKEN_WAIT_MS > over, `the runner takes ${CLEAR_TAKEN_WAIT_MS} ms after the claim, session-start may end ${over} ms after it`);
  });

  it('has an entry for every hook command, and none for a command that is gone', () => {
    const hooks = Object.keys(COMMAND_FLAGS)
      .filter((command) => command.startsWith('hook '))
      .map((command) => command.slice('hook '.length))
      .sort();
    assert.deepEqual(Object.keys(HOOK_TIMEOUT_MS).sort(), hooks);
  });
});

describe('hookLockDeadline (#737)', () => {
  it("ends a hook's lock waits its output margin before its limit", () => {
    assert.equal(hookLockDeadline('hook stop', 1_000), 1_000 + 15_000 - HOOK_OUTPUT_MARGIN_MS);
    assert.equal(hookLockDeadline('hook push-guard', 1_000), 1_000 + GUARD_LIMIT_MS - HOOK_OUTPUT_MARGIN_MS);
    assert.equal(hookLockDeadline('hook tool-end', 0), 5_000 - HOOK_OUTPUT_MARGIN_MS);
    assert.equal(hookLockDeadline('hook clear-dir', 1_000), 1_000 + CLEAR_TIMEOUT_MS - HOOK_OUTPUT_MARGIN_MS);
  });

  it('sets none for an unknown hook or any other command', () => {
    assert.equal(hookLockDeadline('hook constructor', 1_000), undefined);
    assert.equal(hookLockDeadline('list', 1_000), undefined);
    assert.equal(hookLockDeadline('hookstop', 1_000), undefined);
  });
});
