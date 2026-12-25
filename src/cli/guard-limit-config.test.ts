import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { GUARD_HOOKS, GUARD_SET_HOOK, SET_GUARDS } from './guard-runner.ts';
import { runCli } from './run.ts';

/** A team that gives a guard 20 s, with the question picker's guard on. */
const LIMITED: JsonRecord = { ...TEAM, guards: { answerSeconds: 20 }, pickerGuard: { enabled: true } };
const OUTSIDE = '/elsewhere';

/** A call that each guard judges by its team's config; the guards not named here judge a shell call. */
const CALLS: ReadonlyMap<string, JsonRecord> = new Map([
  ['cold-send', { tool_name: 'SendMessage', tool_input: { to: 'app-alpha', message: 'the ask' } }],
  ['helper-gate', { tool_name: 'Agent', tool_input: { prompt: 'look', description: 'look' } }],
  // It reads the config only for a call that touches a delivery record.
  ['pass-record-guard', { tool_name: 'Write', tool_input: { file_path: join(TEAM_HOME, 'state', 'deploys', 'ledger.jsonl'), content: '{}' } }],
  ['picker-guard', { tool_name: 'AskUserQuestion', tool_input: { questions: [] } }],
]);
const SHELL_CALL: JsonRecord = { tool_name: 'Bash', tool_input: { command: 'git push origin main; npm install left-pad' } };

/** The limits `hook <line>` told the guard runner on its call, run in `cwd`. */
async function limitsTold(kit: CliHarness, line: readonly string[], cwd = APP): Promise<number[]> {
  const told: number[] = [];
  const stdin = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: CLAUDE_SESSION, cwd, ...(CALLS.get(line[0] ?? '') ?? SHELL_CALL) });
  const out = { stdout: () => undefined, stderr: () => undefined };
  await runCli(['hook', ...line], { ...kit.runtime({ stdin, cwd, env: { TEAMRIG_SESSION: 'alpha' } }, out), guardLimit: (ms) => told.push(ms) });
  return told;
}

describe("a guard's answer limit from the team config (T7817)", () => {
  it('is told to the runner by every guard the entry runs, alone and in a set', async () => {
    const kit = new CliHarness(LIMITED);
    for (const line of [...[...GUARD_HOOKS].map((guard) => [guard]), [GUARD_SET_HOOK, ...SET_GUARDS]]) {
      const told = await limitsTold(kit, line);
      assert.deepEqual([...new Set(told)], [20_000], line.join(' '));
    }
  });

  it('is told by none on a config that does not load', async () => {
    const kit = new CliHarness(LIMITED);
    await kit.files.write(CONFIG_PATH, '{ not json');
    for (const guard of GUARD_HOOKS) {
      assert.deepEqual(await limitsTold(kit, [guard]), [], guard);
    }
  });

  it('is told by none outside a team', async () => {
    const kit = new CliHarness(LIMITED);
    for (const guard of GUARD_HOOKS) {
      assert.deepEqual(await limitsTold(kit, [guard], OUTSIDE), [], guard);
    }
  });
});
