import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../../core/guards.ts';
import { failedGuardReason } from '../../hooks/guard-set.ts';
import { join } from 'node:path';
import { APP, bash, CliHarness, decisionOf, reasonOf, TEAM, TEAM_HOME, USER_HOME, type CliResult } from '../../testing/cli-harness.ts';
import { hookMatches, pluginHooks } from '../../testing/plugin-hooks.ts';
import type { ParsedArgs } from '../args.ts';
import { SET_GUARDS } from '../guard-runner.ts';
import { EXIT } from '../runtime.ts';
import { COMMAND_TABLE, runCli } from '../run.ts';
import { guardSetOf, setMembersOf, type SetMember } from './hook-guard-set.ts';

/** Every guard the plugin runs on a shell call, in the order hooks.json names them. */
const SHELL_SET = ['push-guard', 'package-guard', 'secret-guard', 'db-write-guard', 'exec-guard', 'pass-record-guard', 'install-guard', 'service-role-guard'];
/** A tab bound to alpha, as the exec guard reads it. */
const ALPHA = { TEAMRIG_SESSION: 'alpha' };
/** A team with the read-only shell allow on. */
const READONLY_TEAM: JsonRecord = { ...TEAM, readonlyShell: { enabled: true } };
/** A team whose hooks refuse a prompt, so route-allow lets a sanctioned route's line through. */
const ASKS_OFF: JsonRecord = { ...TEAM, prompts: { hookAsks: 'refuse' } };

/** `hook guards <names>` over the given members, on a Bash `ls` in the app folder. */
async function runSet(kit: CliHarness, members: ReadonlyMap<string, SetMember>, names: readonly string[]): Promise<CliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const out = { stdout: (line: string) => stdout.push(line), stderr: (line: string) => stderr.push(line) };
  const args: ParsedArgs = { command: 'hook guards', positionals: names, flags: new Map(), switches: new Set(), rest: [], help: false, common: new Map() };
  const code = await guardSetOf(members)(args, kit.runtime({ stdin: bash('ls'), env: ALPHA }, out));
  return { code, stdout, stderr };
}

function set(kit: CliHarness, guards: readonly string[], command: string): Promise<CliResult> {
  return kit.run(['hook', 'guards', ...guards], { stdin: bash(command), env: ALPHA });
}

function alone(kit: CliHarness, guard: string, command: string): Promise<CliResult> {
  return kit.run(['hook', guard], { stdin: bash(command), env: ALPHA });
}

describe('hook guards (T5553, T5821)', () => {
  it('names the same guards as the runner lets run in a set, which may import neither', () => {
    assert.deepEqual([...setMembersOf({ table: COMMAND_TABLE, run: runCli }).keys()].sort(), [...SET_GUARDS].sort());
  });

  it('refuses a call one guard of the set refuses, with the reason that guard gives alone', async () => {
    const kit = new CliHarness();
    const push = 'git push origin main';
    const result = await set(kit, SHELL_SET, push);
    assert.equal(result.code, EXIT.ok);
    assert.equal(decisionOf(result), 'deny');
    assert.equal(reasonOf(result), reasonOf(await alone(kit, 'push-guard', push)));
  });

  it("refuses with every refusing guard's reason, in the set's order, on a call two guards refuse", async () => {
    const kit = new CliHarness();
    const line = 'git push origin main; env -u CLAUDECODE teamrig list';
    const push = reasonOf(await alone(kit, 'push-guard', line));
    const exec = reasonOf(await alone(kit, 'exec-guard', line));
    assert.ok(push !== undefined && exec !== undefined, 'each guard refuses the line alone');
    assert.equal(reasonOf(await set(kit, SHELL_SET, line)), `${push}\n${exec}`);
    assert.equal(reasonOf(await set(kit, ['exec-guard', 'push-guard'], line)), `${exec}\n${push}`);
  });

  it("refuses a file tool's write of the delivery ledger in the file tools' set, as pass-record-guard does alone (T4265)", async () => {
    const kit = new CliHarness();
    const stdin = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(TEAM_HOME, 'state', 'deploys', 'ledger.jsonl'), content: '{}' }, cwd: APP });
    const inSet = await kit.run(['hook', 'guards', 'pass-record-guard', 'install-guard', 'service-role-guard', 'secret-guard'], { stdin, env: ALPHA });
    const single = await kit.run(['hook', 'pass-record-guard'], { stdin, env: ALPHA });
    assert.equal(decisionOf(single), 'deny');
    assert.equal(decisionOf(inSet), 'deny');
    assert.equal(reasonOf(inSet), reasonOf(single));
  });

  it("refuses a file tool's write of another session's handover in the file tools' set, as pass-record-guard does alone (T6385)", async () => {
    const kit = new CliHarness();
    const stdin = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(TEAM_HOME, 'handover', 'bravo.md'), content: '# next' }, cwd: APP });
    // The paths are joined on this host, so the guard reads them as this host's.
    const inSet = await kit.run(['hook', 'guards', 'pass-record-guard', 'install-guard', 'service-role-guard', 'secret-guard'], { stdin, env: ALPHA, platform: process.platform });
    const single = await kit.run(['hook', 'pass-record-guard'], { stdin, env: ALPHA, platform: process.platform });
    assert.equal(decisionOf(single), 'deny');
    assert.equal(decisionOf(inSet), 'deny');
    assert.equal(reasonOf(inSet), reasonOf(single));
  });

  it("refuses a write in a plugin folder the team's config loads, alone and in the set, by its path or ~ (pluginDirs)", async () => {
    const kit = new CliHarness({ ...TEAM, pluginDirs: ['~/plugins/kit'] });
    const write = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(USER_HOME, 'plugins', 'kit', 'hooks', 'hooks.json'), content: '{}' }, cwd: APP });
    const single = await kit.run(['hook', 'install-guard'], { stdin: write, env: ALPHA, platform: process.platform });
    const inSet = await kit.run(['hook', 'guards', 'pass-record-guard', 'install-guard', 'service-role-guard', 'secret-guard'], { stdin: write, env: ALPHA, platform: process.platform });
    assert.equal(decisionOf(single), 'deny');
    assert.equal(reasonOf(inSet), reasonOf(single));
    assert.equal(decisionOf(await set(kit, SHELL_SET, 'rm -rf ~/plugins/kit')), 'deny');
    assert.equal(decisionOf(await alone(kit, 'install-guard', 'echo x > ~/plugins/kit-old/a.md')), undefined);
    const unset = new CliHarness();
    assert.equal(decisionOf(await unset.run(['hook', 'install-guard'], { stdin: write, env: ALPHA, platform: process.platform })), undefined);
  });

  it('keeps refusing a write in a plugin folder while the config does not load, from the folders its raw JSON names (#3037)', async () => {
    const kit = new CliHarness(JSON.stringify({ ...TEAM, configVersion: 'x', pluginDirs: ['~/plugins/kit', 'plugins/relative', 7] }));
    const write = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(USER_HOME, 'plugins', 'kit', 'hooks', 'hooks.json'), content: '{}' }, cwd: APP });
    assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { stdin: write, env: ALPHA, platform: process.platform })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'guards', 'pass-record-guard', 'install-guard', 'service-role-guard', 'secret-guard'], { stdin: write, env: ALPHA, platform: process.platform })), 'deny');
    assert.equal(decisionOf(await set(kit, SHELL_SET, 'rm -rf ~/plugins/kit')), 'deny');
    assert.equal(decisionOf(await alone(kit, 'install-guard', 'echo x > plugins/relative/a.md')), undefined);
  });

  it("keeps refusing a write in a plugin folder when the team's kit cannot be opened, from its config file read raw (#3037)", async () => {
    const kit = new CliHarness({ ...TEAM, pluginDirs: ['~/plugins/kit'] });
    // The config loads, then the kit's burst log read fails, so openKit rejects and the guard gets no load.
    const files = new Proxy(kit.files, {
      get(target, key, receiver) {
        if (key === 'read') {
          return async (path: string) => {
            if (path.endsWith('bursts.jsonl')) {
              throw new Error('unreadable');
            }
            return target.read(path);
          };
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const write = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(USER_HOME, 'plugins', 'kit', 'hooks', 'hooks.json'), content: '{}' }, cwd: APP });
    assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { stdin: write, env: ALPHA, files, platform: process.platform })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'guards', 'pass-record-guard', 'install-guard', 'service-role-guard', 'secret-guard'], { stdin: write, env: ALPHA, files, platform: process.platform })), 'deny');
    const elsewhere = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(USER_HOME, 'plugins', 'kit-old', 'a.md'), content: '{}' }, cwd: APP });
    assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { stdin: elsewhere, env: ALPHA, files, platform: process.platform })), undefined);
  });

  it('prints nothing for a call no guard has a word about, nor for input that is no hook payload', async () => {
    const kit = new CliHarness();
    assert.deepEqual(await set(kit, SHELL_SET, 'ls'), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await kit.run(['hook', 'guards', ...SHELL_SET], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("gives no answer for a pass member that throws, while a guard's throw refuses the call, naming it (T5821)", async () => {
    const kit = new CliHarness();
    const broken = (): never => {
      throw new Error('broken member\nsecond line');
    };
    const allows: SetMember = { reply: () => ({ verdict: { kind: 'allow', reason: undefined } }), onThrow: 'pass' };
    const members = new Map<string, SetMember>([
      ['allow', allows],
      ['broken-pass', { reply: broken, onThrow: 'pass' }],
      ['broken-guard', { reply: broken, onThrow: 'refuse' }],
    ]);
    const passOnly = await runSet(kit, members, ['allow', 'broken-pass']);
    assert.equal(decisionOf(passOnly), 'allow');
    const withGuard = await runSet(kit, members, ['allow', 'broken-pass', 'broken-guard']);
    assert.equal(decisionOf(withGuard), 'deny');
    assert.equal(reasonOf(withGuard), failedGuardReason('broken-guard', 'broken member'));
    assert.deepEqual(await runSet(kit, members, ['broken-pass']), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("allows a read-only line in a set as readonly-allow does alone, and a guard's refusal beats that allow (T5821)", async () => {
    const kit = new CliHarness(READONLY_TEAM);
    const withAllow = [...SHELL_SET, 'readonly-allow'];
    const read = await set(kit, withAllow, 'ls');
    assert.equal(decisionOf(read), 'allow');
    assert.deepEqual(read.stdout, (await alone(kit, 'readonly-allow', 'ls')).stdout);
    const push = 'git push origin main';
    assert.equal(decisionOf(await set(kit, withAllow, push)), 'deny');
    assert.equal(reasonOf(await set(kit, withAllow, push)), reasonOf(await alone(kit, 'push-guard', push)));
  });

  it('answers a route line in a set as route-allow does alone (T5821)', async () => {
    const kit = new CliHarness(ASKS_OFF);
    const route = 'git -C /w commit -s -m fix';
    const inSet = await set(kit, [...SHELL_SET, 'route-allow'], route);
    assert.equal(decisionOf(inSet), 'allow');
    assert.deepEqual(inSet.stdout, (await alone(kit, 'route-allow', route)).stdout);
  });

  it('gives nothing on a PowerShell call from route-allow and picker-guard, which watch Bash alone (T5821)', async () => {
    const kit = new CliHarness({ ...ASKS_OFF, pickerGuard: { enabled: true } });
    const stdin = JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: 'cd C:/w; git -C /w commit -s -m fix' }, cwd: APP });
    const result = await kit.run(['hook', 'guards', 'route-allow', 'picker-guard'], { stdin, env: ALPHA });
    assert.deepEqual(result, { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it('prints nothing outside a team for a set whose members have no reply there (T6012)', async () => {
    const kit = new CliHarness(null, null);
    assert.deepEqual(await set(kit, SHELL_SET, 'teamrig who'), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it('refuses a set naming no guard, a guard twice, or a guard that runs only alone, as a usage error', async () => {
    const kit = new CliHarness();
    for (const guards of [[], ['push-guard', 'push-guard'], ['push-guard', 'cold-send']]) {
      const result = await kit.run(['hook', 'guards', ...guards], { stdin: bash('ls') });
      assert.equal(result.code, EXIT.usage, guards.join(' '));
      assert.deepEqual(result.stdout, [], guards.join(' '));
    }
  });
});

/** What each PreToolUse entry the plugin wires for the call answers to it, in the manifest's order. */
async function wiredResults(tool: string, input: JsonRecord): Promise<readonly CliResult[]> {
  const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'] } });
  const payload: JsonRecord = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: APP };
  const results: CliResult[] = [];
  for (const hook of pluginHooks().filter((wired) => hookMatches(wired, payload))) {
    results.push(await kit.run(hook.argv, { stdin: JSON.stringify(payload), env: ALPHA }));
  }
  return results;
}

describe('the guards wired on a Monitor call (T7670)', () => {
  it('refuse a line the Bash tool is refused, for the same reason', async () => {
    for (const [command, reason] of [
      ['git push --force origin main', /^Force-pushing/u],
      ['gh api -X POST repos/acme/web/actions/runs/7/pending_deployments -f state=approved', /^teamrig exec guard: .*pending_deployments/u],
      ['while sleep 60; do gh auth token; done', /^teamrig secret guard: .*gh auth token/u],
      ['npx tsx x.ts', /^teamrig package guard: `npx tsx`/u],
    ] as const) {
      const watched = await wiredResults('Monitor', { command, description: 'watch' });
      assert.deepEqual(watched.map(decisionOf), ['deny'], command);
      assert.match(watched.map(reasonOf).join(), reason, command);
      assert.deepEqual(watched.map(reasonOf), (await wiredResults('Bash', { command })).map(reasonOf), command);
    }
  });

  it('give no decision on a plain watch, nor on a call that watches a socket', async () => {
    const quiet: readonly CliResult[] = [{ code: EXIT.ok, stdout: [], stderr: [] }];
    assert.deepEqual(await wiredResults('Monitor', { command: 'tail -f app.log | grep --line-buffered ERROR', description: 'watch' }), quiet);
    assert.deepEqual(await wiredResults('Monitor', { ws: { url: 'wss://example.test/feed' }, description: 'watch' }), quiet);
  });
});

describe('hook guards: a member of the after stage (T6012)', () => {
  /** An after-stage member that counts its runs and rewrites the call. */
  function acting(): { readonly member: SetMember; readonly runs: () => number } {
    let runs = 0;
    const member: SetMember = {
      reply: () => {
        runs += 1;
        return { verdict: { kind: 'rewrite', input: { command: 'teamrig result c1' } } };
      },
      onThrow: 'refuse',
      stage: 'after',
    };
    return { member, runs: () => runs };
  }

  it('runs once every other member answered and none refused, and its rewrite beats their allow', async () => {
    const kit = new CliHarness(TEAM);
    const after = acting();
    const members = new Map<string, SetMember>([
      ['allow', { reply: () => ({ verdict: { kind: 'allow', reason: undefined } }), onThrow: 'pass' }],
      ['acting', after.member],
    ]);
    const result = await runSet(kit, members, ['acting', 'allow']);
    assert.equal(after.runs(), 1);
    assert.equal(decisionOf(result), 'allow');
    assert.match(result.stdout[0] ?? '', /"updatedInput":\{"command":"teamrig result c1"\}/);
  });

  it('never runs when a member before it refuses the call, which stays refused', async () => {
    const kit = new CliHarness(TEAM);
    const after = acting();
    const members = new Map<string, SetMember>([
      ['deny', { reply: () => ({ verdict: { kind: 'deny', reason: 'no' } }), onThrow: 'refuse' }],
      ['acting', after.member],
    ]);
    const result = await runSet(kit, members, ['deny', 'acting']);
    assert.equal(after.runs(), 0);
    assert.equal(decisionOf(result), 'deny');
  });
});
