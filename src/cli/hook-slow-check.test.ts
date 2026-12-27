import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { HOOK_UNFINISHED_AFTER_MS } from '../hooks/hook-carry.ts';
import { cliLauncherFolder } from '../restore/cli-launcher.ts';
import { CliHarness, findingLines, KIT, TEAM } from '../testing/cli-harness.ts';
import { FakeFolderPrivacy } from '../testing/fake-folder-privacy.ts';
import { FakeUserPath, quietRestore } from '../testing/fake-restore.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { HOOK_SLOW_RUNS, HOOK_TIMES_SPAN_MS, hookTimeFindings, hookTimeWarnings } from './hook-slow-check.ts';
import { EXIT } from './runtime.ts';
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

/** The harness's team with its machine set up, its hook record holding one stop run that never finished. */
async function teamWithCutHook(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  await kit.holdSetUpMachine();
  await kit.files.write(slowHookLogs(KIT).live, run('1', 'stop', kit.clock.now() - 60 * 60_000));
  return kit;
}

const CUT_STOP = 'hook runs of the last 24 h that never finished, cut at their time limit or ended with their tab: stop 1;';

describe('check and doctor name the hooks cut (T8047)', () => {
  it('check gives the lead HOOK-CUT with the hook and the record it read', async () => {
    const result = await (await teamWithCutHook()).run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const flags = result.stdout.filter((line) => line.includes('HOOK-CUT') || line.includes('HOOK-SLOW'));
    assert.equal(flags.length, 1, flags.join('\n'));
    assert.ok(flags[0]?.startsWith(`from the hook time record ${slowHookLogs(KIT).live}: HOOK-CUT ${CUT_STOP}`), flags[0]);
  });

  it('doctor names it as its one finding, with the way out', async () => {
    const restore = { ...quietRestore(), userPath: new FakeUserPath([cliLauncherFolder(KIT)]) };
    const { stdout } = await (await teamWithCutHook()).run(['doctor'], { restore, folderPrivacy: new FakeFolderPrivacy() });
    const [header, ...warned] = findingLines(stdout);
    assert.equal(header, 'DOCTOR 1 finding(s), team app');
    assert.equal(warned.length, 1, warned.join('\n'));
    assert.ok(warned[0]?.startsWith(`WARN hook-cut ${CUT_STOP}`), warned[0]);
    assert.match(warned[0] ?? '', /teamrig serve/);
  });
});
