import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { HOOK_SLOW_RUNS, HOOK_TIMES_SPAN_MS, HOOK_UNFINISHED_AFTER_MS, hookTimeFindings, hookTimeWarnings } from './hook-slow-check.ts';
import { SLOW_HOOK_VERSION, slowHookLogs } from './slow-hook.ts';

const HOME = join('/', 'kit');
const LOGS = slowHookLogs(HOME);
const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
const HOUR_AGO = NOW - 60 * 60_000;

/** A run's lines as slow-hook.ts writes them; with no `ms` it has no end. */
function run(id: string, hook: string, at: number, ms?: number, host?: string): string {
  const begun = { v: SLOW_HOOK_VERSION, id, hook, ...(host === undefined ? {} : { host }), at: new Date(at).toISOString() };
  const lines = ms === undefined ? [begun] : [begun, { v: SLOW_HOOK_VERSION, id, end: new Date(at + ms).toISOString(), ms }];
  return lines.map((line) => `${JSON.stringify(line)}\n`).join('');
}

function runs(count: number, hook: string, ms: number): string {
  return Array.from({ length: count }, (_, index) => run(`${hook}-${ms}-${index}`, hook, HOUR_AGO, ms)).join('');
}

/** Each finding as its kind and the hooks it names. */
async function named(live: string, old?: string): Promise<string[]> {
  const files = new MemoryFiles({ [LOGS.live]: live, ...(old === undefined ? {} : { [LOGS.old]: old }) });
  return (await hookTimeFindings(files, HOME, NOW)).map(({ kind, detail }) => `${kind}: ${/(?:tab|cut them): (.*?)(?:; the AI CLI|: free)/.exec(detail)?.[1] ?? detail}`);
}

describe('hookTimeFindings (T8047)', () => {
  it('says nothing with no record', async () => {
    assert.deepEqual(await hookTimeFindings(new MemoryFiles({}), HOME, NOW), []);
  });

  it('names each hook with a run that never finished, the most cut first and each AI CLI apart', async () => {
    const live = run('1', 'stop', HOUR_AGO) + run('2', 'inbox-reminder', HOUR_AGO, undefined, 'codex-cli') + run('3', 'inbox-reminder', HOUR_AGO, undefined, 'codex-cli');
    assert.deepEqual(await named(live), ['hook-cut: inbox-reminder (codex-cli) 2, stop 1']);
  });

  it('leaves a run that may still be going, and one older than the span', async () => {
    const young = run('1', 'stop', NOW - HOOK_UNFINISHED_AFTER_MS + 1);
    const past = run('2', 'stop', NOW - HOOK_TIMES_SPAN_MS - 1);
    assert.deepEqual(await named(young + past), []);
    assert.deepEqual(await named(run('1', 'stop', NOW - HOOK_UNFINISHED_AFTER_MS)), ['hook-cut: stop 1']);
  });

  it('names a hook whose finished runs are often slow, with their median and longest', async () => {
    const live = runs(HOOK_SLOW_RUNS, 'inbox-reminder', 6_000) + run('long', 'inbox-reminder', HOUR_AGO, 11_500);
    assert.deepEqual(await named(live), [`hook-slow: inbox-reminder ${HOOK_SLOW_RUNS + 1} (median 6.0 s, longest 11.5 s)`]);
    assert.deepEqual(await named(runs(HOOK_SLOW_RUNS - 1, 'inbox-reminder', 6_000)), []);
  });

  it("judges a run by its own hook's limit: 4 s is slow for tool-end and not for the prompt hook", async () => {
    const live = runs(HOOK_SLOW_RUNS, 'inbox-reminder', 4_000) + runs(HOOK_SLOW_RUNS, 'tool-end', 4_000);
    assert.deepEqual(await named(live), [`hook-slow: tool-end ${HOOK_SLOW_RUNS} (median 4.0 s, longest 4.0 s)`]);
  });

  it('leaves out the hook that waits by design and any name that is no hook of ours', async () => {
    assert.deepEqual(await named(run('1', 'refresh-wake', HOUR_AGO) + run('2', 'constructor', HOUR_AGO) + runs(HOOK_SLOW_RUNS, 'refresh-wake', 29_000)), []);
  });

  it('pairs a run with its end across the moved file, and skips torn, newer and orphan lines', async () => {
    const [begun = '', end = ''] = run('1', 'stop', HOUR_AGO, 6_000).split('\n');
    assert.deepEqual(await named(`${end}\n`, begun), []);
    const newer = JSON.stringify({ v: SLOW_HOOK_VERSION + 1, id: '9', hook: 'stop', at: new Date(HOUR_AGO).toISOString() });
    assert.deepEqual(await named(`{"v":1,"id"\n${newer}\n${end}\n`), []);
  });
});

describe('hookTimeWarnings (T8047)', () => {
  it('gives the lead one warning of each kind, keyed by the kind alone, with the record it came from', async () => {
    const files = new MemoryFiles({ [LOGS.live]: run('1', 'stop', HOUR_AGO) + runs(HOOK_SLOW_RUNS, 'after', 6_000) });
    const warnings = await hookTimeWarnings(files, HOME, NOW);
    assert.deepEqual(warnings.map(({ key, source, text }) => [key, source, text.split(' ')[0]]), [
      ['hook-cut', `the hook time record ${LOGS.live}`, 'HOOK-CUT'],
      ['hook-slow', `the hook time record ${LOGS.live}`, 'HOOK-SLOW'],
    ]);
  });
});
